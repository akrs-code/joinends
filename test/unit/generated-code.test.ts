import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registry } from '../../src/cli/registry.js';
import { appContext, planContext } from '../../src/core/context.js';
import type { AppContext } from '../../src/core/contracts/adapter.js';
import type { GeneratorKind } from '../../src/core/contracts/generator.js';
import { ManifestSchema } from '../../src/core/contracts/manifest.js';
import { Executor } from '../../src/core/executor/executor.js';
import { Journal } from '../../src/core/executor/journal.js';
import { renderTemplate } from '../../src/core/template.js';
import { workspaceFiles } from '../../src/layouts/monorepo.js';
import { planRecipe } from '../../src/recipes/plan.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinends generated '));
  process.env['JOINENDS_STATE_DIR'] = join(root, '.state');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const ECOSYSTEMS = { fastapi: ['python', 'uv'], laravel: ['php', 'composer'] } as Record<string, [string, string]>;
const project = (framework: string, more: object = {}) => {
  const [ecosystem, packageManager] = ECOSYSTEMS[framework] ?? ['js', 'npm'];
  const app = { id: 'app', path: 'app', framework, ecosystem, packageManager, role: 'api', port: 3001, ...more };
  return ManifestSchema.parse({ manifestVersion: 1, name: 'shop', layout: { repo: 'monorepo' }, apps: [app] });
};
const contextOf = (framework: string, more?: object): AppContext => {
  const manifest = project(framework, more);
  const app = manifest.apps[0];
  if (!app) throw new Error('no app');
  return appContext(planContext(root, manifest), app);
};
const put = async (file: string, content: string): Promise<void> => {
  await mkdir(dirname(join(root, 'app', file)), { recursive: true });
  await writeFile(join(root, 'app', file), content);
};

describe('names a language keeps for itself', () => {
  const generate = async (framework: string, name: string, kind: GeneratorKind = 'resource', more: object = {}) => {
    const ctx = contextOf(framework, more);
    const request = { kind, name, tests: true, fields: [] };
    return (await Promise.all(registry.adapter(framework).generators.map((g) => g.plan(request, ctx)))).flat();
  };

  it.each(['class', 'import', 'classes', 'None', 'session', 'query', 'http-exception'])(
    'FastAPI refuses a resource "%s"',
    (name) => expect(generate('fastapi', name)).rejects.toThrow(/can't be the name/),
  );
  it('FastAPI refuses such a controller and feature folder too', async () => {
    await expect(generate('fastapi', 'import', 'controller')).rejects.toThrow(/can't be the name/);
    await expect(
      generate('fastapi', 'import', 'module', { structure: 'modular', modulesDir: 'app/modules' }),
    ).rejects.toThrow(/can't be the name/);
  });
  it('FastAPI takes names that only contain such a word', async () => {
    for (const name of ['class-room', 'order', 'string', 'object'])
      expect(await generate('fastapi', name)).not.toEqual([]);
  });

  it.each(['class', 'object', 'strings', 'List', 'model', 'controller'])(
    'Laravel refuses a model "%s"',
    async (name) => {
      await expect(generate('laravel', name, 'model')).rejects.toThrow(/can't be the name/);
      await expect(generate('laravel', name)).rejects.toThrow(/can't be the name/);
    },
  );
  it('Laravel takes names that only contain such a word, and services with any name', async () => {
    for (const name of ['class-room', 'order', 'enum']) expect(await generate('laravel', name)).not.toEqual([]);
    expect(await generate('laravel', 'class', 'service')).not.toEqual([]);
  });
});

describe('page sizes and ids', () => {
  it.each(['sql', 'mongo'])('FastAPI with %s limits both ends of a page', async (store) => {
    const names = { pkg: 'app.', cls: 'Order', name: 'order', table: 'orders', route: 'orders' };
    const code = await renderTemplate('fastapi/router.py.ejs', {
      ...names,
      store,
      modelModule: 'app.models.order',
      schemaModule: 'app.schemas.order',
    });
    expect(code).toContain('limit: Annotated[int, Query(ge=1, le=100)] = 100');
    expect(code).toContain('offset: Annotated[int, Query(ge=0, le=2**31 - 1)] = 0');
    if (store === 'sql') expect(code).toContain('if 0 < order_id < 2**31 else None');
  });
  it('NestJS does not ask the database for an id it cannot hold', async () => {
    const code = await renderTemplate('nest/service.ts.ejs', {
      orm: 'typeorm',
      cls: 'Order',
      many: 'Orders',
      single: 'order',
      ext: '',
    });
    expect(code).toContain('id > 0 && id <= 2_147_483_647 ? await this.items.findOneBy({ id }) : null');
  });
});

it('Turborepo keeps the builds of every frontend', () => {
  const manifest = ManifestSchema.parse({ ...project('nuxt'), layout: { repo: 'monorepo', orchestrator: 'turbo' } });
  const turbo = workspaceFiles(planContext(root, manifest), null).find(
    (o) => o.kind === 'write' && o.path.endsWith('turbo.json'),
  );
  const { outputs } = JSON.parse(turbo?.kind === 'write' ? String(turbo.content) : '').tasks.build;
  for (const folder of ['.next/**', '.nuxt/**', '.output/**', '.svelte-kit/**', 'build/**', 'dist/**'])
    expect(outputs).toContain(folder);
});

describe('Sentry in files that a framework gives a fixed name', () => {
  const add = async (framework: string) => {
    const recipe = registry.recipe('sentry');
    const impl = recipe.implementations.find((i) => i.target.frameworks?.includes(framework));
    if (!impl) throw new Error(framework);
    const ctx = contextOf(framework, { role: 'fullstack' });
    const operations = await planRecipe(recipe, impl, registry.adapter(framework), ctx, { replaceEnv: false });
    const reporter = { group: () => {}, start: () => {}, step: () => {} };
    const executor = new Executor({ root, dryRun: false, install: false, reporter });
    const own = operations.filter((o) => 'path' in o && /hooks|instrumentation|global-error/.test(o.path));
    await executor.run([{ id: 'g', title: 'g', plan: async () => own }], await Journal.start(root, 'add sentry'));
    return executor.notes.map((n) => n.text).join('\n');
  };
  const read = (file: string): Promise<string> => readFile(join(root, 'app', file), 'utf8');

  it.each([
    ['sveltekit', 'src/hooks.server.ts'],
    ['sveltekit', 'src/hooks.server.js'],
    ['nextjs', 'src/instrumentation.ts'],
    ['nextjs', 'src/instrumentation.js'],
  ])('%s: keeps your %s and says what to add', async (framework, file) => {
    await put(file, 'export const mine = 1;\n');
    const notes = await add(framework);
    expect(await read(file)).toBe('export const mine = 1;\n');
    expect(notes).toContain(file);
    expect(notes).toContain('are not reported');
    if (file.endsWith('.js')) await expect(read(file.replace(/js$/, 'ts'))).rejects.toThrow();
  });
  it('writes the files that are not there, and has nothing to say the second time', async () => {
    expect(await add('sveltekit')).not.toContain('are not reported');
    expect(await read('src/hooks.client.ts')).toContain('Sentry.init(');
    expect(await read('src/hooks.server.ts')).toContain('sentryHandle()');
    expect(await add('sveltekit')).not.toContain('are not reported');
  });
});
