import { readdir } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { appContext, planContext } from '../../core/context.js';
import type { DetectedApp, FrameworkAdapter, PlanContext } from '../../core/contracts/adapter.js';
import { type App, AppSchema, type Manifest, ManifestSchema } from '../../core/contracts/manifest.js';
import type { Operation } from '../../core/contracts/operations.js';
import { UserError } from '../../core/errors.js';
import { toPosix } from '../../core/executor/files.js';
import { loadManifest, MANIFEST_FILE, manifestOperation } from '../../core/manifest/store.js';
import { registry } from '../registry.js';
import { runPlan } from '../run.js';
import type { Ui } from '../ui.js';

const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'coverage', 'storage', 'public']);
const MAX_DEPTH = 3;

interface Found extends DetectedApp {
  path: string;
  adapter: FrameworkAdapter;
}

/** Looks for apps in a folder and below it. Folders inside an app are not searched. */
export async function findApps(ctx: PlanContext, dir = ctx.root, depth = 0): Promise<Found[]> {
  for (const adapter of registry.adapters.values()) {
    const detected = await adapter.detect(ctx, dir);
    if (detected) return [{ ...detected, adapter, path: toPosix(relative(ctx.root, dir)) || '.' }];
  }
  if (depth === MAX_DEPTH) return [];
  const folders = (await readdir(dir, { withFileTypes: true })).filter(
    (e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name),
  );
  const found: Found[] = [];
  for (const folder of folders.sort((a, b) => (a.name < b.name ? -1 : 1)))
    found.push(...(await findApps(ctx, join(dir, folder.name), depth + 1)));
  return found;
}

const slug = (text: string): string =>
  text
    .replace(/([a-z\d])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z\d]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '');

/** Turns what was found into manifest entries with their own ids and ports. */
export async function describeApps(ctx: PlanContext, found: Found[], known: App[]): Promise<App[]> {
  const ids = new Set(known.map((a) => a.id));
  const ports = new Set(known.map((a) => a.port));
  const apps = new Map<Found, App>();
  // Apps with the port in their code choose first; the others can move.
  for (const f of [...found].sort((a, b) => Number(b.portFixed) - Number(a.portFixed))) {
    const fallback = f.role === 'web' ? 'frontend' : 'backend';
    const base = (f.path === '.' ? '' : slug(basename(f.path))) || fallback;
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    let port = f.port;
    while (!f.portFixed && ports.has(port)) port++;
    ports.add(port);
    const modular =
      f.adapter.modulesDir !== undefined &&
      (await ctx.exists(join(ctx.root, ...f.path.split('/'), ...f.adapter.modulesDir.split('/'))));
    apps.set(
      f,
      AppSchema.parse({
        id,
        path: f.path,
        ecosystem: f.adapter.ecosystem,
        framework: f.adapter.id,
        role: f.role,
        packageManager: f.packageManager,
        structure: modular ? 'modular' : 'default',
        ...(modular ? { modulesDir: f.adapter.modulesDir } : {}),
        port,
      }),
    );
  }
  return found.flatMap((f) => apps.get(f) ?? []);
}

export async function adopt(ui: Ui): Promise<void> {
  const root = resolve(ui.options.cwd ?? process.cwd());
  const existing = await loadManifest(root).catch((error: unknown) => {
    if (error instanceof UserError && error.message.startsWith(`No ${MANIFEST_FILE}`)) return null;
    throw error;
  });
  if (existing && existing.root !== root)
    throw new UserError(
      `This folder is part of the joinends project in ${existing.root}.`,
      'Run "joinends adopt" there to add new apps to it.',
    );

  const known = existing?.manifest.apps ?? [];
  // The search only reads files, so a manifest is not needed yet.
  const search = planContext(root, existing?.manifest ?? ({ apps: [] } as unknown as Manifest));
  const found = (await findApps(search)).filter(
    (f) => !known.some((a) => a.path.toLowerCase() === f.path.toLowerCase()),
  );
  if (found.length === 0) {
    if (existing) return ui.line('Every app found here is already in joinends.json. Nothing was changed.');
    throw new UserError(
      `No supported app was found in ${root}.`,
      `joinends looks for: ${[...registry.adapters.values()].map((a) => a.displayName).join(', ')}.`,
    );
  }

  const apps = await describeApps(search, found, known);
  const all = [...known, ...apps];
  const workspace =
    (await search.exists(join(root, 'pnpm-workspace.yaml'))) ||
    /"workspaces"\s*:/.test((await search.read(join(root, 'package.json'))) ?? '');
  const repo =
    existing && existing.manifest.layout.repo !== 'single'
      ? existing.manifest.layout.repo
      : all.length === 1 && all[0]?.path === '.'
        ? 'single'
        : workspace
          ? 'monorepo'
          : 'separate';
  const manifest = ManifestSchema.parse({
    ...(existing?.manifest ?? { manifestVersion: 1, name: basename(root) || 'project' }),
    layout: { ...existing?.manifest.layout, repo },
    apps: all,
  });

  ui.line('Found:');
  for (const app of apps)
    ui.line(
      `  ${app.id}: ${registry.adapter(app.framework).displayName} in ${app.path}, ${app.packageManager}, port ${app.port}`,
    );
  if (!ui.options.dryRun && !(await ui.confirm('Add to joinends.json?', true))) return ui.line('Nothing was changed.');

  const ctx = planContext(root, manifest);
  const { apps: _apps, ...base } = manifest;
  await runPlan(ui, {
    root,
    command: 'adopt',
    groups: [
      {
        id: 'adopt',
        title: existing ? 'Add the new apps' : 'Set up joinends here',
        plan: async (): Promise<Operation[]> => [
          ...(
            await Promise.all(apps.map((app) => registry.adapter(app.framework).adopt?.(appContext(ctx, app)) ?? []))
          ).flat(),
          manifestOperation(
            root,
            `add ${apps.map((a) => a.id).join(', ')}`,
            (m) => {
              m.layout = manifest.layout;
              m.apps.push(...apps.filter((a) => !m.apps.some((b) => b.path === a.path)));
            },
            base,
          ),
          ...found.flatMap((f, i) =>
            f.warnings.map((w): Operation => ({ kind: 'note', level: 'warn', text: `${apps[i]?.id} ${w}` })),
          ),
          {
            kind: 'note',
            level: 'info',
            text: `You can now use "joinends generate", "joinends add" and "joinends dev" here.${all.length > 1 ? ' To connect a frontend to a backend, run "joinends connect".' : ''}`,
          },
        ],
      },
    ],
  });
}
