import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { PlanContext } from '../contracts/adapter.js';
import { type App, type Manifest, ManifestSchema } from '../contracts/manifest.js';
import type { Operation } from '../contracts/operations.js';
import { UsageError, UserError } from '../errors.js';

export const MANIFEST_FILE = 'joinends.json';

export function parseManifest(text: string, file: string): Manifest {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new UserError(`${file} is not valid JSON: ${(error as Error).message}`);
  }
  const parsed = ManifestSchema.safeParse(data);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new UserError(`${file} has problems:\n${lines.join('\n')}`);
  }
  return parsed.data;
}

/** Looks for joinends.json in the folder and its parents. */
export async function loadManifest(cwd: string): Promise<{ root: string; manifest: Manifest }> {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const file = join(dir, MANIFEST_FILE);
    const text = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (text !== null) return { root: dir, manifest: parseManifest(text, file) };
    if (dirname(dir) === dir) break;
  }
  throw new UserError(
    `No ${MANIFEST_FILE} found here or in any parent folder.`,
    'Run "joinends init" first, or pass --cwd.',
  );
}

/** The same context with joinends.json as it is now, because earlier groups of a run may have changed it. */
export async function refreshed<T extends PlanContext>(ctx: T): Promise<T> {
  const text = await ctx.read(join(ctx.root, MANIFEST_FILE));
  return text === null ? ctx : { ...ctx, manifest: parseManifest(text, MANIFEST_FILE) };
}

export function serializeManifest(manifest: Manifest): string {
  return `${JSON.stringify(ManifestSchema.parse(manifest), null, 2)}\n`;
}

/** Edits the manifest as it is on disk at that moment. `base` is used when the file does not exist. */
export function manifestOperation(
  root: string,
  label: string,
  edit: (manifest: Omit<Manifest, 'apps'> & { apps: App[] }) => void | Promise<void>,
  base?: Omit<Manifest, 'apps'>,
): Operation {
  const path = join(root, MANIFEST_FILE);
  return {
    kind: 'patch',
    path,
    label,
    ...(base ? { createWith: '' } : {}),
    async apply(current) {
      const manifest = current === '' && base ? { ...structuredClone(base), apps: [] } : parseManifest(current, path);
      await edit(manifest);
      const next = serializeManifest(manifest);
      return next === current ? { status: 'already-applied' } : { status: 'changed', content: next };
    },
  };
}

export function selectApp(
  manifest: Manifest,
  id: string | undefined,
  accepts: (app: App) => boolean = () => true,
): App {
  if (id !== undefined) {
    const app = manifest.apps.find((a) => a.id === id);
    if (!app)
      throw new UsageError(
        `There is no app called "${id}".`,
        `Apps in this project: ${manifest.apps.map((a) => a.id).join(', ')}`,
      );
    return app;
  }
  const candidates = manifest.apps.filter(accepts);
  const only = candidates[0];
  if (only && candidates.length === 1) return only;
  throw new UsageError('Which app? Pass --app.', `Apps in this project: ${manifest.apps.map((a) => a.id).join(', ')}`);
}
