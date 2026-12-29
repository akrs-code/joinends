import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nestGenerators } from '../../src/adapters/nestjs/generators.js';
import { registry } from '../../src/cli/registry.js';
import { appContext, planContext } from '../../src/core/context.js';
import { type Manifest, ManifestSchema } from '../../src/core/contracts/manifest.js';
import type { Operation } from '../../src/core/contracts/operations.js';
import { Executor } from '../../src/core/executor/executor.js';
import { Journal } from '../../src/core/executor/journal.js';
import { composeOperation, taskFile, workspaceFiles } from '../../src/layouts/monorepo.js';
import { fillLogin } from '../../src/recipes/db/local.js';
import { parseGithub } from '../../src/skills/github.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinends mono '));
  process.env['JOINENDS_STATE_DIR'] = join(root, '.state');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const web = {
  id: 'web',
  path: 'apps/web',
  ecosystem: 'js',
  framework: 'react',
  role: 'web',
  packageManager: 'pnpm',
  port: 5173,
};
const nest = {
  id: 'api',
  path: 'apps/api',
  ecosystem: 'js',
  framework: 'nestjs',
  role: 'api',
  packageManager: 'pnpm',
  port: 3001,
};
const python = {
  id: 'api',
  path: 'apps/api',
  ecosystem: 'python',
  framework: 'fastapi',
  role: 'api',
  packageManager: 'uv',
  port: 8000,
  recipes: { 'db:mysql': { version: '1.0.0', implementation: 'x', options: {} } },
};
const project = (layout: object, ...apps: object[]): Manifest =>
  ManifestSchema.parse({ manifestVersion: 1, name: 'shop', layout: { repo: 'monorepo', ...layout }, apps });
const written = (operations: Operation[]) =>
  Object.fromEntries(
    operations.flatMap((o) => (o.kind === 'write' ? [[o.path.slice(root.length + 1), String(o.content)]] : [])),
  );
const patched = async (o: Operation | undefined, current = ''): Promise<string> => {
  if (o?.kind !== 'patch') throw new Error('no patch');
  const result = await o.apply(current);
  if (result.status !== 'changed') throw new Error(result.status);
  return String(result.content);
};

describe('monorepo files', () => {
  it('lists every app for Turborepo, and only the JS apps next to other languages', () => {
    const all = written(workspaceFiles(planContext(root, project({ orchestrator: 'turbo' }, web, nest)), '10.0.0'));
    expect(Object.keys(all).sort()).toEqual(['package.json', 'pnpm-workspace.yaml', 'turbo.json']);
    expect(all['pnpm-workspace.yaml']).toContain('apps/*');
    expect(JSON.parse(all['package.json'] ?? '')).toMatchObject({ private: true, packageManager: 'pnpm@10.0.0' });
  });
  it.each(['just', 'make'])(
    'writes tasks for %s that start and install each app, and updates them in place',
    async (orchestrator) => {
      const operations = await taskFile(
        planContext(root, project({ orchestrator, compose: true }, web, python)),
        registry,
      );
      const once = await patched(operations[0]);
      for (const text of [
        'dev-web',
        'dev-api',
        'install-api',
        'uv run fastapi dev --port 8000',
        'docker compose up -d --wait',
      ])
        expect(once).toContain(text);
      const mine = `${once}\nmine:\n\techo hi\n`;
      await expect(patched(operations[0], mine)).rejects.toThrow('already-applied');
    },
  );
  it.each([
    ['make', 'apps/web', 'cd apps/web && '],
    ['make', 'my app; echo $HOME "x"', 'cd "my app; echo \\$$HOME \\"x\\"" && '],
    ['make', '-app', 'cd ./-app && '],
    ['just', 'apps/web', "[working-directory: 'apps/web']"],
    ['just', "Khaliq's $app; x", `[working-directory: "Khaliq's $app; x"]`],
  ])('writes a folder for %s so that it is only ever a folder: %s', async (orchestrator, path, expected) => {
    const [operation] = await taskFile(
      planContext(root, project({ orchestrator }, { ...web, path }, python)),
      registry,
    );
    expect(await patched(operation)).toContain(expected);
  });
  it('starts only the databases in use, open to this computer only', async () => {
    const ctx = planContext(root, project({ orchestrator: 'none', compose: true }, web, python));
    const once = await patched(composeOperation(ctx)[0]);
    expect(once).toContain('mysql:8.4');
    expect(once).toContain('"127.0.0.1:3306:3306"');
    expect(once).not.toContain('postgres');
  });
  it('fills in the login of the local server', () => {
    expect(fillLogin('db:mysql', 'DATABASE_URL', 'mysql://USER:PASSWORD@127.0.0.1:3306/DATABASE')).toBe(
      'mysql://root:app@127.0.0.1:3306/app',
    );
    expect(fillLogin('db:postgres', 'DB_HOST', '127.0.0.1')).toBe('127.0.0.1');
  });
});

describe('NestJS entities', () => {
  const entity = async (orm: string, source: string | null) => {
    const file = join(root, 'apps', 'api', 'src', 'orders', 'entities', 'order.entity.ts');
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(join(root, 'apps', 'api', 'src', 'orders', 'orders.module.ts'), '');
    if (source !== null) await writeFile(file, source);
    const manifest = project(
      { orchestrator: 'turbo' },
      { ...nest, recipes: { 'db:x': { version: '1.0.0', implementation: 'x', options: { orm } } } },
    );
    const app = manifest.apps[0];
    if (!app) throw new Error('no app');
    const ctx = appContext(planContext(root, manifest), app);
    const request = { kind: 'model' as const, name: 'order', tests: true, fields: [] };
    const find = (id: string) => nestGenerators.find((g) => g.id === id)?.plan(request, ctx);
    return { files: (await find('nest-entity')) ?? [], register: (await find('nest-entity-registration')) ?? [] };
  };
  it('fills in the empty class that "nest generate resource" leaves', async () => {
    const { files, register } = await entity('mongoose', 'export class Order {}\n');
    expect(await patched(files[0])).toContain('export const OrderSchema');
    expect(register[0]?.kind).toBe('patch');
  });
  it('does not touch or register a class with other code', async () => {
    const { files, register } = await entity('typeorm', 'export class Order {\n  total = 1;\n}\n');
    expect(files[0]).toMatchObject({ kind: 'write', ifExists: 'skip' });
    expect(register[0]).toMatchObject({ kind: 'note', level: 'todo' });
  });
});

describe('GitHub addresses of skills', () => {
  it.each([
    ['acme/skills', { repo: 'acme/skills' }],
    ['acme/skills/a/b#v2', { repo: 'acme/skills', subdir: 'a/b', ref: 'v2' }],
    ['github:acme/skills', { repo: 'acme/skills' }],
    ['https://github.com/acme/skills.git', { repo: 'acme/skills' }],
    ['https://github.com/acme/skills/tree/main/a/b', { repo: 'acme/skills', subdir: 'a/b', ref: 'main' }],
    ['https://github.com/acme/skills/blob/main/a/SKILL.md', { repo: 'acme/skills', subdir: 'a', ref: 'main' }],
  ])('%s', (input, expected) => expect(parseGithub(input)).toEqual({ kind: 'github', ...expected }));
  it('leaves folders on this computer to the caller', () =>
    expect([parseGithub('./skills/a'), parseGithub('joinends-project')]).toEqual([null, null]));
  it.each(['https://example.com/a/b', 'acme/skills/../../x', 'acme/skills#--upload-pack=x'])('refuses %s', (input) =>
    expect(() => parseGithub(input)).toThrow(),
  );
});

it('removes a folder that an official tool left behind', async () => {
  const project = join(root, 'p');
  await mkdir(join(project, 'app', '.git'), { recursive: true });
  await writeFile(join(project, 'app', '.git', 'HEAD'), 'ref');
  const journal = await Journal.start(project, 'test');
  const reporter = { group: () => {}, start: () => {}, step: () => {} };
  const operation: Operation = {
    kind: 'remove',
    path: join(project, 'app', '.git'),
    reason: 'test',
  } as unknown as Operation;
  await new Executor({ root: project, dryRun: false, install: true, reporter }).run(
    [{ id: 'a', title: 'a', plan: async () => [operation] }],
    journal,
  );
  await expect(readFile(join(project, 'app', '.git', 'HEAD'), 'utf8')).rejects.toThrow();
});
