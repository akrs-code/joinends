import { join } from 'node:path';
import { needsInstall, railsCommand } from '../../adapters/rails/index.js';
import type { AppContext } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';

const FIELDS = { host: 'DB_HOST', port: 'DB_PORT', username: 'DB_USERNAME', password: 'DB_PASSWORD' };

/** Lets environment variables decide the login. Production keeps the settings Rails wrote. */
export function loginFromEnv(source: string): PatchResult {
  if (source.includes('ENV["DB_HOST"]')) return { status: 'already-applied' };
  const block = /^default: &default\n(?:[ \t#].*\n|\n)*/m.exec(source);
  if (!block)
    return {
      status: 'cannot-apply',
      reason: 'database.yml looks different than expected',
      manualStep: 'Read host, port, username and password from DB_HOST, DB_PORT, DB_USERNAME and DB_PASSWORD.',
    };
  const kept = block[0]
    .split('\n')
    .filter((l) => !/^\s*(host|port|username|password|socket):/.test(l))
    .join('\n')
    .trimEnd();
  // to_json keeps characters such as # and : in a password from changing the YAML.
  const lines = Object.entries(FIELDS).map(([field, key]) => `  ${field}: <%= ENV["${key}"].to_json %>`);
  return { status: 'changed', content: source.replace(block[0], () => `${kept}\n${lines.join('\n')}\n\n`) };
}

/** Rails has its own command for changing databases. It rewrites database.yml, so it only runs on the untouched SQLite one. */
export const switchDatabase =
  (to: 'postgresql' | 'mysql', adapter: string, failureHint: string) =>
  async (ctx: AppContext): Promise<Operation[]> => {
    const file = join(ctx.appDir, 'config', 'database.yml');
    const current = (await ctx.read(file)) ?? '  adapter: sqlite3\n  database: storage/development.sqlite3';
    const steps: Operation[] = [];
    if (!current.includes(`adapter: ${adapter}`)) {
      if (!current.includes('adapter: sqlite3') || !current.includes('database: storage/development.sqlite3')) {
        return [
          {
            kind: 'note',
            level: 'todo',
            text: `${ctx.app.id}: config/database.yml was changed before, so it was kept. Run "ruby bin/rails db:system:change --to=${to}" yourself if you want to replace it.`,
          },
        ];
      }
      if (await needsInstall(ctx)) {
        return [
          {
            kind: 'note',
            level: 'todo',
            text: `${ctx.app.id}: run "bundle install", then "ruby bin/rails db:system:change --to=${to}" and "bundle install" again. After that, read host, port, username and password in config/database.yml from the DB_ keys.`,
          },
        ];
      }
      steps.push({
        kind: 'run',
        ...railsCommand(['db:system:change', `--to=${to}`, '--force']),
        cwd: ctx.appDir,
        touches: ['config/database.yml', 'Gemfile', 'Dockerfile', '.devcontainer'].map((p) =>
          join(ctx.appDir, ...p.split('/')),
        ),
        expect: 'changes config/database.yml, the Gemfile and the Dockerfile',
      });
    }
    steps.push(
      {
        kind: 'run',
        bin: 'bundle',
        args: ['install'],
        cwd: ctx.appDir,
        touches: [join(ctx.appDir, 'Gemfile.lock')],
        installs: true,
        failureHint,
      },
      { kind: 'patch', path: file, label: 'read the login from .env', apply: loginFromEnv },
    );
    return current.includes('ENV["DB_HOST"]') ? [] : steps;
  };
