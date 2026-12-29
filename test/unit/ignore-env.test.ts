import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appContext, planContext } from '../../src/core/context.js';
import { ManifestSchema } from '../../src/core/contracts/manifest.js';
import { runProcess } from '../../src/core/executor/process.js';
import { ignoreEnv } from '../../src/recipes/ignore-env.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinends env '));
  await mkdir(join(root, 'api'));
});
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

const git = (...args: string[]) => runProcess('git', args, { cwd: root });
const plan = () => {
  const api = { id: 'api', path: 'api', ecosystem: 'js', framework: 'express', role: 'api', packageManager: 'npm' };
  const manifest = ManifestSchema.parse({
    manifestVersion: 1,
    name: 'x',
    layout: { repo: 'separate' },
    apps: [api],
  });
  const [app] = manifest.apps;
  if (!app) throw new Error('no app');
  return ignoreEnv(appContext(planContext(root, manifest), app));
};
const inApp = { kind: 'patch', path: expect.stringMatching(/api[\\/]\.gitignore$/) };

it('makes git ignore .env when it does not yet', async () => {
  await git('init', '--quiet');
  const operations = await plan();
  expect(operations).toMatchObject([inApp]);
  const [patch] = operations;
  if (patch?.kind !== 'patch') throw new Error('no patch');
  const result = await patch.apply('');
  if (result.status !== 'changed') throw new Error(result.status);
  await writeFile(patch.path, result.content);
  expect(await plan()).toEqual([]);
  expect(await readFile(patch.path, 'utf8')).toBe('.env\n');
});

it('accepts any rule that covers it, also one in a folder above', async () => {
  await git('init', '--quiet');
  await writeFile(join(root, '.gitignore'), '.env*\n!.env.example\n');
  expect(await plan()).toEqual([]);
});

it('warns when .env is in git already, because a rule does not change that', async () => {
  await git('init', '--quiet');
  await writeFile(join(root, '.gitignore'), '.env\n');
  await writeFile(join(root, 'api', '.env'), 'A=1\n');
  await git('add', '--force', 'api/.env');
  expect(await plan()).toMatchObject([
    { kind: 'note', level: 'warn', text: expect.stringContaining('git rm --cached api/.env') },
  ]);
});

it('reads the ignore files itself outside a git repository', async () => {
  expect(await plan()).toMatchObject([inApp]);
  await writeFile(join(root, '.gitignore'), 'node_modules\n.env\n');
  expect(await plan()).toEqual([]);
});
