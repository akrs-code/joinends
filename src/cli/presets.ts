import { mkdir, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { appContext, planContext } from '../core/context.js';
import { type App, JS_MANAGERS, type Manifest } from '../core/contracts/manifest.js';
import { Slug } from '../core/contracts/primitives.js';
import { UsageError, UserError } from '../core/errors.js';
import { readText, writeAtomic } from '../core/executor/files.js';
import type { Registry } from '../core/registry.js';
import { defaultConnection } from '../layouts/connect.js';

/** The answers to init's questions, under the names of its flags. Never keys, passwords or folders. */
export const PresetSchema = z.strictObject({
  presetVersion: z.literal(1),
  frontend: z.string().optional(),
  backend: z.string().optional(),
  /** Written like --app: id:framework or id:framework:package manager. */
  app: z.array(z.string()).default([]),
  pm: z.enum(JS_MANAGERS).optional(),
  db: z.string().optional(),
  layout: z.enum(['separate', 'monorepo']).optional(),
  orchestrator: z.enum(['turbo', 'just', 'make', 'none']).optional(),
  compose: z.boolean().optional(),
  ci: z.boolean().optional(),
  structure: z.enum(['default', 'modular']).optional(),
  connect: z.boolean().optional(),
  /** Everything else to add, by app id: services, and databases of other apps. */
  add: z.record(z.string(), z.array(z.string())).default({}),
});
export type Preset = z.infer<typeof PresetSchema>;

const folder = (): string => process.env['JOINENDS_PRESET_DIR'] ?? join(homedir(), '.joinends', 'presets');

export function presetFile(name: string): string {
  if (!Slug.safeParse(name).success)
    throw new UsageError(
      `"${name}" cannot be used as a preset name.`,
      'Use lower-case letters, digits and dashes, starting with a letter.',
    );
  return join(folder(), `${name}.json`);
}

export async function presetNames(): Promise<string[]> {
  const files = await readdir(folder()).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  return files
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5))
    .filter((n) => Slug.safeParse(n).success)
    .sort();
}

function parse(text: string, file: string): Preset {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new UserError(`${file} is not valid JSON: ${(error as Error).message}`);
  }
  const parsed = PresetSchema.safeParse(data);
  if (!parsed.success)
    throw new UserError(
      `${file} is not a preset joinends can read:\n${parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')}`,
    );
  return parsed.data;
}

/** Takes the name of a saved preset, or the path of a .json file, such as one a teammate shared. */
export async function loadPreset(given: string, cwd: string): Promise<Preset> {
  const isFile = given.endsWith('.json') || /[\\/]/.test(given);
  const file = isFile ? resolve(cwd, given) : presetFile(given);
  const text = await readText(file);
  if (text !== null) return parse(text, file);
  const names = await presetNames();
  throw new UsageError(
    isFile ? `${file} does not exist.` : `There is no preset called "${given}".`,
    names.length > 0
      ? `Saved presets: ${names.join(', ')}`
      : 'Save one with "joinends preset save <name>" in a project.',
  );
}

export async function savePreset(name: string, preset: Preset): Promise<string> {
  const file = presetFile(name);
  await mkdir(folder(), { recursive: true });
  await writeAtomic(file, `${JSON.stringify(preset, null, 2)}\n`);
  return file;
}

export const removePreset = (name: string): Promise<void> => rm(presetFile(name));

/** The app that init gives the database to. */
export const databaseHolder = <T extends { side: 'frontend' | 'backend'; clientOnly: boolean }>(
  apps: T[],
): T | undefined => apps.find((a) => a.side === 'backend') ?? apps.find((a) => !a.clientOnly);

/** Turns a project back into the answers that would make one like it. */
export async function presetFrom(root: string, manifest: Manifest, registry: Registry): Promise<Preset> {
  const { layout, apps } = manifest;
  const js = apps.filter((a) => a.ecosystem === 'js');
  const pm = js[0]?.packageManager as Preset['pm'];
  const slot = (a: App): 'frontend' | 'backend' | null => {
    const side = a.id === 'frontend' || a.id === 'backend' ? a.id : null;
    const samePm = a.ecosystem !== 'js' || a.packageManager === pm;
    return side && samePm && registry.adapter(a.framework).sides.includes(side) ? side : null;
  };
  const frontend = apps.find((a) => slot(a) === 'frontend');
  const backend = apps.find((a) => slot(a) === 'backend');
  // init reads the two sides first, then the others.
  const others = apps.filter((a) => a !== frontend && a !== backend);
  const ordered = [frontend, backend, ...others].filter((a) => a !== undefined);
  const holder = databaseHolder(
    ordered.map((app) => {
      const adapter = registry.adapter(app.framework);
      return {
        app,
        clientOnly: adapter.clientOnly === true,
        side: slot(app) ?? (adapter.sides.includes('frontend') ? ('frontend' as const) : ('backend' as const)),
      };
    }),
  )?.app;
  const db = Object.keys(holder?.recipes ?? {}).find((id) => id.startsWith('db:'));
  const add = Object.fromEntries(
    ordered
      .map((a) => [a.id, Object.keys(a.recipes).filter((id) => !(a === holder && id === db))] as const)
      .filter(([, ids]) => ids.length > 0),
  );

  const pair = defaultConnection(manifest, registry);
  const connected = pair
    ? /^\s*CORS_ORIGINS\s*=/m.test(
        (await readText(join(appContext(planContext(root, manifest), pair.api).appDir, '.env.example'))) ?? '',
      )
    : null;
  return {
    presetVersion: 1,
    ...(frontend || others.length === 0 ? { frontend: frontend?.framework ?? 'none' } : {}),
    ...(backend || others.length === 0 ? { backend: backend?.framework ?? 'none' } : {}),
    app: others.map((a) =>
      [a.id, a.framework, ...(a.ecosystem === 'js' && a.packageManager !== pm ? [a.packageManager] : [])].join(':'),
    ),
    ...(pm ? { pm } : {}),
    db: db?.slice(3) ?? 'none',
    ...(layout.repo === 'single' ? {} : { layout: layout.repo }),
    orchestrator: layout.orchestrator,
    compose: layout.compose,
    ci: layout.ci ?? false,
    structure: apps.some((a) => a.structure === 'modular') ? 'modular' : 'default',
    ...(connected === null ? {} : { connect: connected }),
    add,
  };
}

/** One line for lists, such as "Next.js + Laravel, PostgreSQL, monorepo". */
export function describePreset(preset: Preset, registry: Registry): string {
  const name = (id: string): string => registry.adapters.get(id)?.displayName ?? id;
  const apps = [preset.frontend, preset.backend, ...preset.app.map((a) => a.split(':')[1])].filter(
    (id): id is string => id !== undefined && id !== 'none',
  );
  const db = registry.recipes.get(`db:${preset.db}`)?.title;
  return [
    apps.map(name).join(' + '),
    db,
    preset.layout === 'monorepo' ? 'monorepo' : null,
    ...new Set(
      Object.values(preset.add)
        .flat()
        .map((id) => registry.recipes.get(id)?.title ?? id),
    ),
    preset.compose ? 'Docker' : null,
    preset.ci ? 'GitHub tests' : null,
  ]
    .filter(Boolean)
    .join(', ');
}
