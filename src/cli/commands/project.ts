import { join, relative, resolve } from 'node:path';
import { appContext, planContext } from '../../core/context.js';
import type { AppContext } from '../../core/contracts/adapter.js';
import { parseFields } from '../../core/contracts/field.js';
import { GenerateRequestSchema, GeneratorKind, resolveStrategies } from '../../core/contracts/generator.js';
import type { App, Manifest } from '../../core/contracts/manifest.js';
import type { Operation } from '../../core/contracts/operations.js';
import { SkillTarget } from '../../core/contracts/skills.js';
import { UsageError, UserError } from '../../core/errors.js';
import { Journal } from '../../core/executor/journal.js';
import { probe } from '../../core/executor/process.js';
import { loadManifest, manifestOperation, selectApp } from '../../core/manifest/store.js';
import { checkRequirements } from '../../core/preflight/check.js';
import { ciOperations } from '../../layouts/ci.js';
import { connectGroups } from '../../layouts/connect.js';
import { dockerLogin } from '../../layouts/docker.js';
import { composeOperation, taskFile } from '../../layouts/monorepo.js';
import { agentsOperation } from '../../layouts/root-files.js';
import { ignoreEnv } from '../../recipes/ignore-env.js';
import { planRecipe } from '../../recipes/plan.js';
import { bundledSkills, loadSkill, parseSource } from '../../skills/load.js';
import { planNativeSkill, planSkillAdd, planSkillUpdate } from '../../skills/plan.js';
import { registry } from '../registry.js';
import { printUndo, runPlan } from '../run.js';
import type { Ui } from '../ui.js';

const cwdOf = (ui: Ui): string => resolve(ui.options.cwd ?? process.cwd());

async function chooseApp(
  ui: Ui,
  manifest: Manifest,
  id: string | undefined,
  accepts: (app: App) => boolean,
): Promise<App> {
  const matching = manifest.apps.filter(accepts);
  if (id === undefined && ui.interactive && matching.length > 1) {
    id = await ui.choose({
      message: 'Which app?',
      flag: '--app',
      options: matching.map((a) => ({ value: a.id, label: `${a.id} (${registry.adapter(a.framework).displayName})` })),
    });
  }
  return selectApp(manifest, id, accepts);
}

export async function generate(
  ui: Ui,
  kindArg: string,
  name: string,
  given: string[],
  opts: { app?: string; feature?: string; tests: boolean },
): Promise<void> {
  const { root, manifest } = await loadManifest(cwdOf(ui));
  const kind = GeneratorKind.safeParse(kindArg === 'entity' ? 'model' : kindArg);
  if (!kind.success)
    throw new UsageError(`Cannot generate "${kindArg}".`, `Options: ${GeneratorKind.options.join(', ')}`);
  const fields = parseFields(given);
  if (fields.length > 0 && kind.data !== 'model' && kind.data !== 'resource')
    throw new UsageError(`A ${kind.data} has no fields.`, 'Fields work with "generate resource" and "generate model".');
  const parsed = GenerateRequestSchema.safeParse({
    kind: kind.data,
    name,
    fields,
    tests: opts.tests,
    ...(opts.feature ? { feature: opts.feature } : {}),
  });
  if (!parsed.success) throw new UsageError(`"${name}" cannot be used here: ${parsed.error.issues[0]?.message}.`);

  const generates = (a: App): boolean => registry.adapter(a.framework).generators.length > 0;
  if (opts.app === undefined && !manifest.apps.some(generates)) {
    const names = [...new Set(manifest.apps.map((a) => registry.adapter(a.framework).displayName))].join(' and ');
    throw new UsageError(`There are no generators for ${names} yet.`);
  }
  const app = await chooseApp(ui, manifest, opts.app, generates);
  const adapter = registry.adapter(app.framework);
  if (adapter.generators.length === 0) throw new UsageError(`There are no generators for ${adapter.displayName} yet.`);
  const ctx = appContext(planContext(root, manifest), app);
  const { chain, uncovered } = await resolveStrategies(adapter.generators, parsed.data, ctx);
  if (uncovered.includes('files')) throw new UsageError(`${adapter.displayName} cannot generate a ${kind.data}.`);

  await runPlan(ui, {
    root,
    command: [
      ...['generate', kind.data, name, ...given, '--app', app.id],
      ...(opts.feature ? ['--feature', opts.feature] : []),
    ].join(' '),
    groups: chain.map((strategy) => ({
      id: strategy.id,
      title:
        strategy === chain[0] ? `Generate ${kind.data} "${name}" in ${app.id} (${adapter.displayName})` : 'Register it',
      plan: async () => [
        ...(await withKeptNote(await strategy.plan(parsed.data, ctx), ctx, fields.length > 0)),
        ...(kind.data === 'resource' ? [OPEN_ROUTES] : []),
      ],
    })),
  });
}

const OPEN_ROUTES: Operation = {
  kind: 'note',
  level: 'warn',
  text: 'The new routes have no login: anyone who can reach them can read, add, change and delete. Protect them before you put this online.',
};

/** With fields, a kept file is worth a warning: it does not have them. */
async function withKeptNote(operations: Operation[], ctx: AppContext, fields: boolean): Promise<Operation[]> {
  if (!fields) return operations;
  const kept: string[] = [];
  for (const o of operations) {
    const shared = o.kind !== 'write' || o.content === '' || /[\\/](date\.go|data-source\.ts)$/.test(o.path);
    if (!shared && o.ifExists === 'skip' && (await ctx.exists(o.path)))
      kept.push(relative(ctx.root, o.path).replaceAll('\\', '/'));
  }
  if (kept.length === 0) return operations;
  return [
    ...operations,
    {
      kind: 'note',
      level: 'warn',
      text: `These files were there before, so they were kept and do not have the new fields:\n${kept.join('\n')}\nAdd the fields by hand, or remove the files and run the command again.`,
    },
  ];
}

export async function add(
  ui: Ui,
  id: string,
  opts: { app?: string; replaceEnv?: boolean; install: boolean },
): Promise<void> {
  const { root, manifest } = await loadManifest(cwdOf(ui));
  if (id === 'docker' || id === 'ci') return addTool(ui, id, root, manifest, opts);
  const recipe = registry.recipe(id);
  const supported = (a: App): boolean => {
    try {
      registry.implementation(recipe, a);
      return true;
    } catch {
      return false;
    }
  };
  const named =
    manifest.apps.find((a) => a.id === opts.app) ?? (manifest.apps.length === 1 ? manifest.apps[0] : undefined);
  if (recipe.kind === 'database' && named && registry.adapter(named.framework).clientOnly) {
    const other = manifest.apps.find(supported);
    throw new UsageError(
      `${named.id} runs on the user's device, so a database password in it would be public.`,
      other
        ? `Add the database to the backend instead: joinends add ${id} --app ${other.id}`
        : 'Add a backend for the database, and call it from this app.',
    );
  }
  const app = await chooseApp(ui, manifest, opts.app, supported);
  const impl = registry.implementation(recipe, app);
  const adapter = registry.adapter(app.framework);

  if (impl.requires.length > 0) {
    const needed = adapter
      .requirements(app.packageManager)
      .filter((r) => r.modules)
      .map((r) => ({ ...r, modules: { args: r.modules?.args ?? [], required: impl.requires } }));
    const results = await checkRequirements(needed, probe, process.platform);
    if (results.some((r) => !r.ok)) {
      ui.checks(results);
      if (!ui.options.dryRun) throw new UserError(`${recipe.title} needs the extensions above. Nothing was changed.`);
    }
  }
  const replaceEnv =
    opts.replaceEnv ?? (await ui.confirm('If .env.example already has some of these keys, change them?', false));
  const ctx = planContext(root, manifest);
  await runPlan(ui, {
    root,
    command: `add ${id} --app ${app.id}`,
    install: opts.install,
    groups: [
      {
        id,
        title: `Add ${recipe.title} to ${app.id} (${adapter.displayName})`,
        plan: async (): Promise<Operation[]> => [
          ...(await planRecipe(recipe, impl, adapter, appContext(ctx, app), { replaceEnv })),
          ...(impl.env.length > 0 ? await ignoreEnv(appContext(ctx, app)) : []),
          ...(recipe.kind === 'database' && (await ctx.read(join(root, 'AGENTS.md')))?.includes('joinends:start')
            ? [agentsOperation(ctx, registry, { addIfMissing: false })]
            : []),
          ...(recipe.kind === 'database' ? composeOperation(ctx) : []),
          ...(recipe.kind === 'database' ? (await ciOperations(ctx, registry)).filter((o) => o.kind !== 'note') : []),
        ],
      },
    ],
  });
}

/** Docker and CI belong to the whole project, so they are not recipes for one app. */
async function addTool(
  ui: Ui,
  id: 'docker' | 'ci',
  root: string,
  before: Manifest,
  opts: { app?: string; install: boolean },
): Promise<void> {
  if (opts.app) throw new UsageError(`"joinends add ${id}" is for the whole project, so --app does not apply.`);
  const manifest: Manifest = {
    ...before,
    layout: { ...before.layout, ...(id === 'docker' ? { compose: true } : { ci: true }) },
  };
  const ctx = planContext(root, manifest);
  const login = id === 'docker' ? await dockerLogin(ctx, registry) : [];
  const missing = id === 'docker' && (await probe('docker', ['--version'])) === null;
  await runPlan(ui, {
    root,
    command: `add ${id}`,
    install: opts.install,
    groups: [
      {
        id,
        title: id === 'docker' ? 'Run the database with Docker' : 'Run the tests on GitHub',
        plan: async (): Promise<Operation[]> => [
          manifestOperation(root, `record ${id}`, (m) => void Object.assign(m.layout, manifest.layout)),
          ...login,
          ...(id === 'docker'
            ? [...composeOperation(ctx), ...(await taskFile(ctx, registry))]
            : await ciOperations(ctx, registry)),
          ...((await ctx.read(join(root, 'AGENTS.md')))?.includes('joinends:start')
            ? [agentsOperation(ctx, registry, { addIfMissing: false })]
            : []),
          ...(missing
            ? [
                {
                  kind: 'note' as const,
                  level: 'todo' as const,
                  text: 'Install Docker first. It was not found on this computer:',
                  url: 'https://docs.docker.com/get-started/get-docker/',
                },
              ]
            : []),
        ],
      },
    ],
  });
}

export async function connect(ui: Ui, opts: { frontend?: string; backend?: string }): Promise<void> {
  const { root, manifest } = await loadManifest(cwdOf(ui));
  const pick = async (side: 'frontend' | 'backend', id: string | undefined): Promise<App> => {
    const accepts = (a: App): boolean =>
      Boolean(side === 'frontend' ? registry.adapter(a.framework).asClient : registry.adapter(a.framework).asApi);
    const matching = manifest.apps.filter(accepts);
    if (matching.length === 0) throw new UsageError(`This project has no ${side} to connect.`);
    const chosen =
      id ??
      (matching.length === 1
        ? matching[0]?.id
        : await ui.choose({
            message: `Which ${side}?`,
            flag: `--${side}`,
            options: matching.map((a) => ({
              value: a.id,
              label: `${a.id} (${registry.adapter(a.framework).displayName})`,
            })),
          }));
    const app = selectApp(manifest, chosen);
    if (!accepts(app))
      throw new UsageError(`${app.id} cannot be the ${side}.`, `Options: ${matching.map((a) => a.id).join(', ')}`);
    return app;
  };
  const clients = [await pick('frontend', opts.frontend)];
  const api = await pick('backend', opts.backend);
  const missing = await registry.adapter(api.framework).asApi?.missing?.(appContext(planContext(root, manifest), api));
  if (missing) throw new UserError(missing);
  await runPlan(ui, {
    root,
    command: 'connect',
    groups: connectGroups(planContext(root, manifest), registry, { clients, api }),
  });
}

export async function skillAdd(
  ui: Ui,
  sourceArg: string | undefined,
  opts: { app?: string; target?: string },
): Promise<void> {
  const { root, manifest } = await loadManifest(cwdOf(ui));
  const native = manifest.apps.flatMap((app) =>
    Object.keys(registry.adapter(app.framework).nativeSkills ?? {}).map((tool) => ({ app, tool })),
  );
  const input =
    sourceArg ??
    (await ui.choose({
      message: 'Which skill?',
      flag: 'its name',
      options: [
        ...(await bundledSkills()).map((s) => ({ value: s, label: s })),
        ...[...new Set(native.map((n) => n.tool))].map((tool) => ({
          value: `native:${tool}`,
          label: `${tool} (official, from the framework)`,
        })),
      ],
    }));
  if (input.startsWith('native:')) {
    const tool = input.slice(7);
    const accepts = (a: App): boolean => native.some((n) => n.tool === tool && n.app.id === a.id);
    if (!manifest.apps.some(accepts))
      throw new UsageError(
        `No app here has a skill installer called "${tool}".`,
        native.length > 0 ? `Available: ${[...new Set(native.map((n) => `native:${n.tool}`))].join(', ')}` : undefined,
      );
    const app = await chooseApp(ui, manifest, opts.app, accepts);
    return runPlan(ui, {
      root,
      command: `skill add ${input}`,
      groups: [
        {
          id: tool,
          title: `Install skills for ${app.id} with ${tool}`,
          plan: () => planNativeSkill(planContext(root, manifest), registry.adapter(app.framework), tool, app, 'add'),
        },
      ],
    });
  }
  const targets = (opts.target ?? 'agents,claude').split(',').map((t) => {
    const parsed = SkillTarget.safeParse(t.trim());
    if (!parsed.success)
      throw new UsageError(`--target does not accept "${t}".`, `Options: ${SkillTarget.options.join(', ')}`);
    return parsed.data;
  });
  const scope = opts.app ? selectApp(manifest, opts.app).id : 'root';
  const skill = await loadSkill(
    await parseSource(input, root, cwdOf(ui)),
    root,
    ui.interactive
      ? (folders) =>
          ui.choose({
            message: 'Which skill?',
            flag: 'its folder',
            options: folders.map((f) => ({ value: f, label: f })),
          })
      : undefined,
  );
  await runPlan(ui, {
    root,
    command: `skill add ${skill.name}`,
    groups: [
      {
        id: skill.name,
        title: `Install skill ${skill.name}`,
        plan: () => planSkillAdd(planContext(root, manifest), skill, scope, targets),
      },
    ],
  });
}

export async function skillList(ui: Ui): Promise<void> {
  const { manifest } = await loadManifest(cwdOf(ui));
  if (manifest.skills.length === 0) ui.line('No skills installed.');
  for (const s of manifest.skills)
    ui.line(`  ${s.name}  ${s.resolved.slice(0, 19)}  from ${s.source.kind}  in ${s.scope}`);
  const available = (await bundledSkills()).filter((b) => !manifest.skills.some((s) => s.name === b));
  if (available.length > 0) ui.line(`Available: ${available.join(', ')}`);
  ui.result(true, [], { installed: manifest.skills, available });
}

export async function skillUpdate(ui: Ui, name: string | undefined, opts: { force?: boolean }): Promise<void> {
  const { root, manifest } = await loadManifest(cwdOf(ui));
  const chosen = manifest.skills.filter((s) => name === undefined || s.name === name);
  if (chosen.length === 0)
    throw new UsageError(name ? `The skill "${name}" is not installed.` : 'No skills are installed.');
  await runPlan(ui, {
    root,
    command: 'skill update',
    groups: chosen.map((entry) => ({
      id: `${entry.scope}:${entry.name}`,
      title: `Update skill ${entry.name}`,
      plan: () => {
        const app = manifest.apps.find((a) => a.id === entry.scope);
        if (entry.source.kind === 'native' && app)
          return planNativeSkill(
            planContext(root, manifest),
            registry.adapter(app.framework),
            entry.source.tool,
            app,
            'update',
          );
        return planSkillUpdate(
          planContext(root, manifest),
          entry,
          async (n) => opts.force ?? ui.confirm(`${n} has local edits. Replace them?`, false),
        );
      },
    })),
  });
}

export async function rollback(ui: Ui): Promise<void> {
  const cwd = cwdOf(ui);
  const root = (await Journal.open(cwd))
    ? cwd
    : await loadManifest(cwd).then(
        (m) => m.root,
        () => cwd,
      );
  const journal = await Journal.open(root);
  if (!journal || journal.data.entries.length === 0)
    throw new UserError(
      'There is nothing to roll back here.',
      'Only the most recent joinends command in a project can be undone.',
    );
  if (ui.options.dryRun)
    return ui.line(
      `Would undo "joinends ${journal.data.command}" from ${journal.data.startedAt}. Nothing was changed.`,
    );
  if (
    !(await ui.confirm(
      `Undo "joinends ${journal.data.command}" from ${new Date(journal.data.startedAt).toLocaleString()}?`,
      true,
    ))
  )
    return;
  const report = await journal.undo();
  await journal.discard();
  printUndo(ui, report);
  ui.line(
    "Installed packages and database changes are not undone. Run your package manager's install command to match the restored files.",
  );
  ui.result(true, [], { ...report });
}
