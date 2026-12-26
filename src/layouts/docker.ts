import { join, posix } from 'node:path';
import { appContext } from '../core/context.js';
import type { PlanContext } from '../core/contracts/adapter.js';
import type { Operation } from '../core/contracts/operations.js';
import { UsageError } from '../core/errors.js';
import type { Registry } from '../core/registry.js';
import { fillLogin, servers } from '../recipes/db/local.js';

const envValue = (file: string, key: string): string | undefined =>
  new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=(.*)$`, 'm')
    .exec(file)?.[1]
    ?.trim()
    .replace(/^(["'])(.*)\1$/, '$2');

/** Puts the login of the Docker database in the example files. Values the user chose stay. `.env` is theirs, so it is only read. */
export async function dockerLogin(ctx: PlanContext, registry: Registry): Promise<Operation[]> {
  const used = ctx.manifest.apps.flatMap((app) =>
    Object.keys(app.recipes)
      .filter((id) => servers[id])
      .map((id) => ({ app, id })),
  );
  if (used.length === 0) {
    const file = ctx.manifest.apps.some((a) => a.recipes['db:sqlite']);
    throw new UsageError(
      file
        ? 'This project uses SQLite, which is a file and needs no server, so there is nothing to run in Docker.'
        : 'This project has no database to run in Docker yet.',
      file ? undefined : 'Add one first, e.g. "joinends add db:postgres", then run "joinends add docker" again.',
    );
  }
  const operations: Operation[] = [];
  for (const { app, id } of used) {
    const { appDir } = appContext(ctx, app);
    const file = join(appDir, '.env.example');
    const at = (name: string): string => posix.join(app.path, name);
    const wanted = registry
      .implementation(registry.recipe(id), app)
      .env.map((v) => ({ key: v.key, before: v.placeholder, after: fillLogin(id, v.key, v.placeholder) }));
    const example = (await ctx.read(file)) ?? '';
    const env = await ctx.read(join(appDir, '.env'));
    const changes = wanted.filter((v) => v.before !== v.after && envValue(example, v.key) === v.before);
    if (changes.length > 0) {
      operations.push({
        kind: 'env',
        path: file,
        heading: registry.recipe(id).title,
        replaceExisting: true,
        entries: changes.map((v) => ({ key: v.key, placeholder: v.after })),
      });
    }
    const different = env === null ? [] : wanted.filter((v) => envValue(env, v.key) !== v.after);
    if (env === null)
      operations.push({
        kind: 'note',
        level: 'todo',
        text: `Copy ${at('.env.example')} to ${at('.env')}. It holds the login of the Docker database.`,
      });
    else if (different.length > 0)
      operations.push({
        kind: 'note',
        level: 'todo',
        text: `To use the Docker database, set this in ${at('.env')}:\n${different.map((v) => `${v.key}=${v.after}`).join('\n')}`,
      });
    const own = wanted.filter(
      (v) => !changes.includes(v) && envValue(example, v.key) !== undefined && envValue(example, v.key) !== v.after,
    );
    if (own.length > 0)
      operations.push({
        kind: 'note',
        level: 'info',
        text: `${at('.env.example')} has its own ${own.map((v) => v.key).join(', ')}, so it was kept.`,
      });
  }
  return operations;
}
