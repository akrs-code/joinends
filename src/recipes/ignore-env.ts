import { dirname, join, relative } from 'node:path';
import type { AppContext } from '../core/contracts/adapter.js';
import type { Operation } from '../core/contracts/operations.js';
import { toPosix } from '../core/executor/files.js';
import { runProcess } from '../core/executor/process.js';
import { ensureLines } from '../core/patch/lines.js';

/** Keeps .env out of git before the user puts keys in it. Projects that joinends did not make may not do that yet. */
export async function ignoreEnv(ctx: AppContext): Promise<Operation[]> {
  const git = async (...args: string[]): Promise<number> => {
    const result = await runProcess('git', args, { cwd: ctx.appDir });
    return result.missing ? 128 : result.code;
  };
  const shown = toPosix(relative(ctx.root, join(ctx.appDir, '.env')));
  if ((await git('ls-files', '--error-unmatch', '.env')) === 0)
    return [
      {
        kind: 'note',
        level: 'warn',
        text: `${shown} is in git, so keys you put in it are shared with everyone who has the code. Take it out with "git rm --cached ${shown}", and replace keys that were in it.`,
      },
    ];
  // 0 means ignored and 1 means not ignored. Anything else means git cannot tell, such as outside a repository.
  const answer = await git('check-ignore', '--quiet', '.env');
  if (answer === 0 || (answer !== 1 && (await isListed(ctx)))) return [];
  return [ensureLines(join(ctx.appDir, '.gitignore'), 'keep .env out of git', ['.env'])];
}

async function isListed(ctx: AppContext): Promise<boolean> {
  for (let dir = ctx.appDir; ; dir = dirname(dir)) {
    const lines = ((await ctx.read(join(dir, '.gitignore'))) ?? '').split('\n').map((l) => l.trim());
    if (lines.some((l) => ['.env', '.env*', '*.env', '**/.env'].includes(l))) return true;
    if (dir === ctx.root || dirname(dir) === dir) return false;
  }
}
