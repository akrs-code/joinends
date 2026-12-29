import { basename, dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { appContext, planContext } from '../../core/context.js';
import type { FrameworkAdapter } from '../../core/contracts/adapter.js';
import {
  type App,
  AppSchema,
  JS_MANAGERS,
  type Manifest,
  ManifestSchema,
  managerFor,
  type PackageManager,
} from '../../core/contracts/manifest.js';
import type { OperationGroup } from '../../core/contracts/operations.js';
import { Slug } from '../../core/contracts/primitives.js';
import { UsageError, UserError } from '../../core/errors.js';
import { commandLine } from '../../core/executor/executor.js';
import { isEmptyOrMissing, pathType } from '../../core/executor/files.js';
import { Journal } from '../../core/executor/journal.js';
import { probe } from '../../core/executor/process.js';
import { manifestOperation, refreshed, selectApp } from '../../core/manifest/store.js';
import { checkRequirements } from '../../core/preflight/check.js';
import { hasWorkspace } from '../../core/workspace.js';
import { connectGroups, defaultConnection } from '../../layouts/connect.js';
import { devScriptOperation, workspaceFiles, workspaceInstall } from '../../layouts/monorepo.js';
import { rootFiles } from '../../layouts/root-files.js';
import { servers } from '../../recipes/db/local.js';
import { planRecipe } from '../../recipes/plan.js';
import { databaseHolder, describePreset, loadPreset, type Preset, presetNames } from '../presets.js';
import { registry } from '../registry.js';
import { runPlan, undoUnfinished } from '../run.js';
import type { Ui } from '../ui.js';

export interface InitOptions {
  frontend?: string;
  backend?: string;
  app?: string[];
  pm?: string;
  db?: string;
  layout?: string;
  orchestrator?: string;
  compose?: boolean;
  ci?: boolean;
  preset?: string;
  structure?: string;
  install: boolean;
  git: boolean;
  connect: boolean;
  skipChecks?: boolean;
}

/** Everything init needs to know, saved so `joinends resume` can carry on. */
const RequestSchema = z.strictObject({
  manifest: ManifestSchema,
  db: z.strictObject({ appId: z.string(), recipe: z.string() }).nullable(),
  add: z.array(z.strictObject({ appId: z.string(), recipe: z.string() })).default([]),
  connect: z.boolean().default(true),
  install: z.boolean(),
  git: z.boolean(),
});
type InitRequest = z.infer<typeof RequestSchema>;

function oneOf<T extends string>(value: string, allowed: readonly T[], flag: string): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new UsageError(`${flag} does not accept "${value}".`, `Options: ${allowed.join(', ')}`);
}

async function pickFramework(
  ui: Ui,
  side: 'frontend' | 'backend',
  given: string | undefined,
): Promise<FrameworkAdapter | null> {
  const list = registry.forSide(side);
  const value =
    given ??
    (await ui.choose({
      message: side === 'frontend' ? 'Frontend framework' : 'Backend framework',
      flag: `--${side}`,
      options: [...list.map((a) => ({ value: a.id, label: a.displayName })), { value: 'none', label: 'None' }],
    }));
  if (value === 'none') return null;
  return registry.adapter(
    oneOf(
      value,
      list.map((a) => a.id),
      `--${side}`,
    ),
  );
}

interface Draft {
  id: string;
  side: 'frontend' | 'backend';
  adapter: FrameworkAdapter;
  pm?: PackageManager;
}

function parseAppFlag(value: string): Draft {
  const [id = '', framework = '', pm, ...rest] = value.split(':');
  if (!Slug.safeParse(id).success || !framework || rest.length > 0) {
    throw new UsageError(
      `--app "${value}" is not valid.`,
      'Use <id>:<framework> or <id>:<framework>:<package manager>, e.g. admin:nextjs:pnpm',
    );
  }
  const adapter = registry.adapter(framework);
  if (pm && adapter.ecosystem !== 'js')
    throw new UsageError(`${adapter.displayName} always uses its own package manager, so "${pm}" does not apply.`);
  return {
    id,
    adapter,
    side: adapter.sides.includes('frontend') ? 'frontend' : 'backend',
    ...(pm ? { pm: oneOf(pm, JS_MANAGERS, '--app') } : {}),
  };
}

async function collectDrafts(ui: Ui, opts: InitOptions): Promise<Draft[]> {
  const extra = (opts.app ?? []).map(parseAppFlag);
  const askSides = extra.length === 0;
  for (;;) {
    const frontend = askSides || opts.frontend ? await pickFramework(ui, 'frontend', opts.frontend) : null;
    const backend = askSides || opts.backend ? await pickFramework(ui, 'backend', opts.backend) : null;
    const drafts: Draft[] = [
      ...(frontend ? [{ id: 'frontend', side: 'frontend' as const, adapter: frontend }] : []),
      ...(backend ? [{ id: 'backend', side: 'backend' as const, adapter: backend }] : []),
      ...extra,
    ];
    if (drafts.length > 0) return drafts;
    if (!ui.interactive || (opts.frontend && opts.backend))
      throw new UsageError('Choose a frontend, a backend, or both.');
    ui.line('Choose at least one framework.');
  }
}

async function buildRequest(ui: Ui, name: string, opts: InitOptions): Promise<InitRequest> {
  const drafts = await collectDrafts(ui, opts);

  const modularAlias = opts.layout === 'modular';
  const natural = drafts.length > 1 ? 'separate' : 'single';
  const layout =
    opts.layout && !modularAlias
      ? oneOf(opts.layout, ['single', 'separate', 'monorepo'], '--layout')
      : natural === 'single'
        ? natural
        : await ui.choose({
            message: 'Project layout',
            flag: '--layout',
            fallback: 'separate' as 'separate' | 'monorepo',
            options: [
              { value: 'separate', label: 'Separate folders, each app on its own' },
              { value: 'monorepo', label: 'Monorepo: apps/ folder with shared commands' },
            ],
          });
  if (layout === 'single' && drafts.length > 1)
    throw new UsageError('A single layout holds one app.', 'Use --layout separate or monorepo.');

  const canBeModular = drafts.filter((d) => d.adapter.supportsModular);
  const structure =
    canBeModular.length === 0
      ? 'default'
      : oneOf(
          modularAlias
            ? 'modular'
            : (opts.structure ??
                (await ui.choose({
                  message: 'Backend structure',
                  flag: '--structure',
                  fallback: 'default' as 'default' | 'modular',
                  options: [
                    { value: 'default', label: "The framework's own layout" },
                    { value: 'modular', label: 'One folder per feature' },
                  ],
                }))),
          ['default', 'modular'],
          '--structure',
        );
  if (opts.structure === 'modular' && canBeModular.length === 0)
    throw new UsageError('None of the chosen frameworks supports --structure modular yet.');

  let pm: PackageManager | undefined;
  if (drafts.some((d) => d.adapter.ecosystem === 'js' && !d.pm)) {
    pm = oneOf(
      opts.pm ??
        (await ui.choose({
          message: 'Package manager',
          flag: '--pm',
          fallback: (await probe('pnpm', ['--version'])) ? ('pnpm' as (typeof JS_MANAGERS)[number]) : 'npm',
          options: JS_MANAGERS.map((value) => ({ value, label: value })),
        })),
      JS_MANAGERS,
      '--pm',
    );
  }

  if (layout === 'monorepo') {
    const managers = new Set(drafts.filter((d) => d.adapter.ecosystem === 'js').map((d) => d.pm ?? pm));
    if (managers.size > 1)
      throw new UsageError(
        `JS apps in a monorepo share one package manager, but these use ${[...managers].join(' and ')}.`,
        'Use one of them, or --layout separate.',
      );
  }
  const orchestrator = await pickOrchestrator(ui, opts, layout, drafts);

  const databaseApp = databaseHolder(drafts.map((d) => ({ ...d, clientOnly: d.adapter.clientOnly === true })));
  if (!databaseApp && opts.db && opts.db !== 'none') {
    throw new UsageError(
      `${drafts[0]?.adapter.displayName} runs on the user's device, so a database password in it would be public.`,
      'Choose a backend for the database.',
    );
  }
  const databases = [...registry.recipes.values()].filter(
    (r) =>
      r.kind === 'database' &&
      databaseApp &&
      r.implementations.some((i) => i.target.frameworks?.includes(databaseApp.adapter.id)),
  );
  const db = await (async () => {
    if (!databaseApp) return null;
    const ids = databases.map((r) => r.id.slice(3));
    const picked =
      opts.db ??
      (await ui.choose({
        message: `Database for ${databaseApp.adapter.displayName}`,
        flag: '--db',
        fallback: 'none',
        options: [
          { value: 'none', label: 'None for now' },
          ...databases.map((r) => ({ value: r.id.slice(3), label: r.title })),
        ],
      }));
    return oneOf(picked, [...ids, 'none'], '--db') === 'none'
      ? null
      : { appId: databaseApp.id, recipe: `db:${picked}` };
  })();

  const canCompose = db !== null && servers[db.recipe] !== undefined;
  if (opts.compose && !canCompose)
    throw new UsageError('--compose needs a database that runs as a server: postgres, mysql or mongodb.');
  const compose =
    canCompose &&
    (opts.compose ??
      (await ui.choose({
        message: 'Database server on this computer',
        flag: '--compose',
        fallback: 'own' as 'own' | 'docker',
        options: [
          { value: 'own', label: 'I have one, or will set it up' },
          { value: 'docker', label: 'Run it with Docker' },
        ],
      })) === 'docker');

  const hasSeparateFrontend = drafts.some((d) => d.side === 'frontend');
  const ports = new Set<number>();
  const apps = drafts.map((d): App => {
    let port = d.adapter.defaultPort;
    while (ports.has(port)) port++;
    ports.add(port);
    const modular = structure === 'modular' && d.adapter.supportsModular;
    return AppSchema.parse({
      id: d.id,
      path: layout === 'single' ? '.' : layout === 'monorepo' ? `apps/${d.id}` : d.id,
      ecosystem: d.adapter.ecosystem,
      framework: d.adapter.id,
      role: d.adapter.roleFor({ side: d.side, hasSeparateFrontend }),
      packageManager: managerFor(d.adapter.ecosystem, d.pm ?? pm),
      structure: modular ? 'modular' : 'default',
      ...(modular && d.adapter.modulesDir ? { modulesDir: d.adapter.modulesDir } : {}),
      port,
    });
  });

  const manifest = ManifestSchema.safeParse({
    manifestVersion: 1,
    name,
    layout: { repo: layout, orchestrator, compose, ...(opts.ci ? { ci: true } : {}) },
    apps,
  });
  if (!manifest.success) throw new UsageError(manifest.error.issues.map((i) => i.message).join('; '));
  return { manifest: manifest.data, db, add: [], connect: opts.connect, install: opts.install, git: opts.git };
}

/** Asks for a saved preset, but only when no flag has started to describe the project. */
async function pickPreset(ui: Ui, opts: InitOptions): Promise<string | undefined> {
  if (opts.preset !== undefined || !ui.interactive || opts.frontend || opts.backend || opts.app) return opts.preset;
  const saved: { value: string; label: string }[] = [];
  for (const name of await presetNames()) {
    const preset = await loadPreset(name, '.').catch(() => null);
    if (preset) saved.push({ value: name, label: `${name}: ${describePreset(preset, registry)}` });
  }
  if (saved.length === 0) return undefined;
  const picked = await ui.choose({
    message: 'Use a saved preset?',
    flag: '--preset',
    options: [{ value: '', label: 'No, choose everything' }, ...saved],
  });
  return picked || undefined;
}

/** Flags win over the preset. */
export function withPreset(opts: InitOptions, preset: Preset): InitOptions {
  const { presetVersion: _version, add: _add, app, connect, compose, ...values } = preset;
  const named = new Set([
    ...(opts.app ?? []).map((a) => a.split(':')[0]),
    ...(opts.frontend ? ['frontend'] : []),
    ...(opts.backend ? ['backend'] : []),
  ]);
  const given = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined));
  const apps = [...app.filter((a) => !named.has(a.split(':')[0])), ...(opts.app ?? [])];
  const merged: InitOptions = {
    ...values,
    ...given,
    connect: opts.connect && connect !== false,
    install: opts.install,
    git: opts.git,
  } as InitOptions;
  if (apps.length > 0) merged.app = apps;
  else delete merged.app;
  for (const side of ['frontend', 'backend'] as const)
    if (!opts[side] && (opts.app ?? []).some((a) => a.startsWith(`${side}:`))) delete merged[side];
  // Another database may not need a server.
  if (
    opts.compose === undefined &&
    compose !== undefined &&
    (!compose || opts.db === undefined || servers[`db:${opts.db}`])
  )
    merged.compose = compose;
  return merged;
}

async function requestFromPreset(
  ui: Ui,
  name: string,
  opts: InitOptions,
  cwd: string,
  given: string,
): Promise<InitRequest> {
  const preset = await loadPreset(given, cwd);
  const request = await buildRequest(ui, name, withPreset(opts, preset)).catch((error: unknown) => {
    if (!(error instanceof UsageError)) throw error;
    throw new UsageError(
      error.message,
      `${error.hint ? `${error.hint}\n` : ''}Some of these choices come from the preset "${given}". Any flag you pass wins over it; see them with "joinends preset show ${given}".`,
    );
  });
  for (const [appId, recipes] of Object.entries(preset.add)) {
    const app = request.manifest.apps.find((a) => a.id === appId);
    for (const id of recipes) {
      const recipe = registry.recipe(id);
      const fits =
        app &&
        recipe.implementations.some(
          (i) => i.target.ecosystem === app.ecosystem && (i.target.frameworks?.includes(app.framework) ?? true),
        );
      if (fits) request.add.push({ appId, recipe: id });
      else
        ui.line(
          `Skipped ${recipe.title} from the preset: ${app ? `it is not available for ${registry.adapter(app.framework).displayName}` : `there is no app called "${appId}"`}.`,
        );
    }
  }
  return request;
}

async function pickOrchestrator(
  ui: Ui,
  opts: InitOptions,
  layout: string,
  drafts: Draft[],
): Promise<Manifest['layout']['orchestrator']> {
  if (layout !== 'monorepo') {
    if (opts.orchestrator && opts.orchestrator !== 'none')
      throw new UsageError('--orchestrator only applies to --layout monorepo.');
    return 'none';
  }
  const allJs = drafts.every((d) => d.adapter.ecosystem === 'js');
  if (allJs) return oneOf(opts.orchestrator ?? 'turbo', ['turbo', 'just', 'make', 'none'], '--orchestrator');
  if (opts.orchestrator === 'turbo')
    throw new UsageError(
      'Turborepo only runs JS/TS apps, and this project mixes languages.',
      'Use --orchestrator just or make.',
    );
  const picked =
    opts.orchestrator ??
    (await ui.choose({
      message: 'Shared commands for all apps',
      flag: '--orchestrator',
      fallback:
        process.platform !== 'win32' && (await probe('just', ['--version'])) === null
          ? ('make' as 'just' | 'make' | 'none')
          : 'just',
      options: [
        { value: 'just', label: 'just (works the same on Windows, macOS and Linux)' },
        { value: 'make', label: 'make' },
        { value: 'none', label: 'None, only "joinends dev"' },
      ],
    }));
  return oneOf(picked, ['just', 'make', 'none'], '--orchestrator');
}

function initGroups(root: string, request: InitRequest): OperationGroup[] {
  const { manifest } = request;
  const { apps: _apps, ...base } = manifest;
  const ctx = planContext(root, manifest);
  const groups: OperationGroup[] = manifest.apps.flatMap((app): OperationGroup[] => {
    const adapter = registry.adapter(app.framework);
    const at = appContext(ctx, app);
    const title = `${app.id} (${adapter.displayName}, ${app.path === '.' ? 'project root' : `${app.path}/`})`;
    return [
      { id: `scaffold:${app.id}`, title: `Create ${title}`, plan: () => adapter.scaffold(at, request) },
      {
        id: `setup:${app.id}`,
        title: `Set up ${title}`,
        plan: async () => [
          ...(await adapter.normalize(at, request)),
          ...devScriptOperation(ctx, registry, app),
          manifestOperation(
            root,
            `add ${app.id}`,
            (m) => void (m.apps.some((a) => a.id === app.id) || m.apps.push(app)),
            base,
          ),
        ],
      },
    ];
  });

  if (hasWorkspace(manifest)) {
    const manager = manifest.apps.find((a) => a.ecosystem === 'js')?.packageManager ?? 'npm';
    groups.unshift({
      id: 'workspace',
      title: 'Shared workspace',
      plan: async () =>
        workspaceFiles(ctx, /\d+\.\d+\.\d+\S*/.exec((await probe(manager, ['--version'])) ?? '')?.[0] ?? null),
    });
    groups.push({ id: 'install', title: 'Install packages', plan: async () => workspaceInstall(ctx) });
  }

  const { db } = request;
  const dbApp = manifest.apps.find((a) => a.id === db?.appId);
  if (db && dbApp) {
    const recipe = registry.recipe(db.recipe);
    groups.push({
      id: db.recipe,
      title: `Add ${recipe.title} to ${dbApp.id}`,
      // The app was created a moment ago, so its example keys are framework defaults, not the user's.
      plan: () =>
        planRecipe(
          recipe,
          registry.implementation(recipe, dbApp),
          registry.adapter(dbApp.framework),
          appContext(ctx, dbApp),
          { replaceEnv: true },
        ),
    });
  }
  const pair = request.connect ? defaultConnection(manifest, registry) : null;
  if (pair) groups.push(...connectGroups(ctx, registry, pair));
  for (const { appId, recipe: id } of request.add) {
    const recipe = registry.recipe(id);
    groups.push({
      id: `${id}:${appId}`,
      title: `Add ${recipe.title} to ${appId}`,
      plan: async () => {
        const now = await refreshed(ctx);
        const app = selectApp(now.manifest.apps.some((a) => a.id === appId) ? now.manifest : manifest, appId);
        return planRecipe(
          recipe,
          registry.implementation(recipe, app),
          registry.adapter(app.framework),
          appContext(now, app),
          { replaceEnv: true },
        );
      },
    });
  }
  groups.push({
    id: 'root',
    title: 'Project files',
    plan: async () => {
      const inRepo = await insideGit(root);
      const git = request.git && !inRepo && (await probe('git', ['--version'])) !== null;
      return rootFiles(ctx, registry, { git });
    },
  });
  return groups;
}

async function insideGit(dir: string): Promise<boolean> {
  for (let at = dir; ; at = dirname(at)) {
    if ((await pathType(join(at, '.git'))) !== 'missing') return true;
    if (dirname(at) === at) return false;
  }
}

function summary(ui: Ui, root: string, request: InitRequest): () => void {
  return () => {
    ui.line(`\n${request.manifest.name} is ready in ${root}`);
    const ctx = planContext(root, request.manifest);
    for (const app of request.manifest.apps) {
      const dev = commandLine(registry.adapter(app.framework).dev(appContext(ctx, app)));
      const folder = relative(process.cwd(), join(root, app.path)) || '.';
      ui.line(`  ${app.id}: in ${folder}, run "${dev}"  ->  http://localhost:${app.port}`);
    }
    if (request.manifest.apps.length > 1)
      ui.line(`  All at once: in ${relative(process.cwd(), root) || '.'}, run "joinends dev"`);
    if (request.connect && request.install && defaultConnection(request.manifest, registry))
      ui.line('  To check that they work together: "joinends verify"');
  };
}

export async function init(ui: Ui, nameArg: string | undefined, opts: InitOptions): Promise<void> {
  const cwd = resolve(ui.options.cwd ?? process.cwd());
  const checkName = (v: string): string | undefined =>
    Slug.safeParse(v).success ? undefined : 'Use lower-case letters, digits and dashes, starting with a letter';
  const given =
    nameArg ??
    (await ui.ask({ message: 'Project name', flag: 'a name, e.g. "joinends init shop"', validate: checkName }));
  const root = resolve(cwd, given);
  const name = basename(root);
  const problem = checkName(name);
  if (problem) throw new UsageError(`"${name}" cannot be used as a project name. ${problem}.`);

  const old = await Journal.open(root);
  const empty = await isEmptyOrMissing(root);
  if (old && empty)
    await Journal.forget(root); // The folder was deleted by hand, so there is nothing left to undo.
  else if (old && old.data.status !== 'done' && old.data.entries.length > 0) {
    throw new UserError(
      `An earlier "joinends init" in ${root} did not finish.`,
      `Run "joinends resume --cwd ${given}" or "joinends rollback --cwd ${given}".`,
    );
  }
  if (!empty) throw new UserError(`${root} is not empty.`, 'Choose another name, or empty the folder first.');

  const preset = await pickPreset(ui, opts);
  const request =
    preset === undefined ? await buildRequest(ui, name, opts) : await requestFromPreset(ui, name, opts, cwd, preset);

  if (!opts.skipChecks) {
    const recipes = [...(request.db ? [request.db] : []), ...request.add];
    const requirements = request.manifest.apps.flatMap((app) => {
      const base = registry.adapter(app.framework).requirements(app.packageManager);
      const extensions = recipes
        .filter((r) => r.appId === app.id)
        .flatMap((r) => registry.implementation(registry.recipe(r.recipe), app).requires);
      return base.map((r) =>
        r.modules && extensions.length > 0
          ? { ...r, modules: { ...r.modules, required: [...r.modules.required, ...extensions] } }
          : r,
      );
    });
    ui.line('\nChecking tools');
    const results = await checkRequirements(requirements, probe, process.platform);
    ui.checks(results);
    if (results.some((r) => !r.ok) && !ui.options.dryRun) {
      throw new UserError(
        'Install the tools marked ✗ first. Nothing was created.',
        'Use --skip-checks to continue anyway.',
      );
    }
  }

  await runPlan(ui, {
    root,
    command: `init ${name}`,
    groups: initGroups(root, request),
    request,
    install: request.install,
    done: summary(ui, root, request),
  });
}

export async function resume(ui: Ui): Promise<void> {
  const root = resolve(ui.options.cwd ?? process.cwd());
  const journal = await Journal.open(root);
  if (!journal || journal.data.status === 'done' || journal.data.request === undefined) {
    throw new UserError(
      'There is no unfinished "joinends init" in this folder.',
      'Pass the project folder with --cwd if you are somewhere else.',
    );
  }
  const request = RequestSchema.parse(journal.data.request);
  const groups = initGroups(root, request);
  if (ui.options.dryRun) {
    const left = groups.filter((g) => !journal.data.completedGroups.includes(g.id));
    return runPlan(ui, { root, command: journal.data.command, groups: left, install: request.install });
  }
  await undoUnfinished(ui, { groups }, journal);
  await runPlan(ui, {
    root,
    command: journal.data.command,
    groups,
    request,
    journal,
    install: request.install,
    done: summary(ui, root, request),
  });
}
