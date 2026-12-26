import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withPreset } from '../../src/cli/commands/init.js';
import {
  describePreset,
  loadPreset,
  PresetSchema,
  presetFrom,
  presetNames,
  savePreset,
} from '../../src/cli/presets.js';
import { registry } from '../../src/cli/registry.js';
import { planContext } from '../../src/core/context.js';
import { type Manifest, ManifestSchema } from '../../src/core/contracts/manifest.js';
import type { Operation } from '../../src/core/contracts/operations.js';
import { ciOperations } from '../../src/layouts/ci.js';
import { dockerLogin } from '../../src/layouts/docker.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'joinends presets '));
  process.env['JOINENDS_PRESET_DIR'] = join(root, 'presets');
});
afterEach(async () => {
  delete process.env['JOINENDS_PRESET_DIR'];
  await rm(root, { recursive: true, force: true });
});

const recipe = { version: '1.0.0', implementation: 'x', options: {} };
const vue = {
  id: 'frontend',
  path: 'frontend',
  ecosystem: 'js',
  framework: 'vue',
  role: 'web',
  packageManager: 'npm',
  port: 5173,
  recipes: { sentry: recipe },
};
const express = {
  id: 'backend',
  path: 'backend',
  ecosystem: 'js',
  framework: 'express',
  role: 'api',
  packageManager: 'npm',
  port: 3001,
  recipes: { 'db:postgres': recipe, stripe: recipe },
};
const go = {
  id: 'jobs',
  path: 'jobs',
  ecosystem: 'go',
  framework: 'go',
  role: 'api',
  packageManager: 'go',
  port: 8080,
  recipes: { 'db:mysql': recipe },
};
const project = (layout: object, ...apps: object[]): Manifest =>
  ManifestSchema.parse({ manifestVersion: 1, name: 'shop', layout: { repo: 'separate', ...layout }, apps });
const flags = { install: true, git: true, connect: true };

describe('presets', () => {
  it('remembers the choices of a project, and nothing about its folder or keys', async () => {
    const preset = await presetFrom(root, project({ compose: true }, vue, express, go), registry);
    expect(preset).toMatchObject({
      frontend: 'vue',
      backend: 'express',
      app: ['jobs:go'],
      pm: 'npm',
      db: 'postgres',
      layout: 'separate',
      compose: true,
      connect: false,
      add: { frontend: ['sentry'], backend: ['stripe'], jobs: ['db:mysql'] },
    });
    expect(describePreset(preset, registry)).toMatch(/^Vue \+ Express \+ Go, PostgreSQL/);
    await savePreset('mine', preset);
    expect(await presetNames()).toEqual(['mine']);
    expect(await loadPreset('mine', root)).toEqual(preset);
    expect(await loadPreset('./presets/mine.json', root)).toEqual(preset);
  });
  it('keeps an app with another package manager as it is', async () =>
    expect(await presetFrom(root, project({}, vue, { ...express, packageManager: 'pnpm' }), registry)).toMatchObject({
      frontend: 'vue',
      app: ['backend:express:pnpm'],
      pm: 'npm',
    }));
  it('names what is wrong with a file, and never reads outside its folder by name', async () => {
    await writeFile(join(root, 'bad.json'), '{"presetVersion":1,"password":"x"}');
    await expect(loadPreset('./bad.json', root)).rejects.toThrow(/password/);
    await expect(loadPreset('Not A Name', root)).rejects.toThrow(/preset name/);
    await expect(loadPreset('other', root)).rejects.toThrow(/no preset called/);
  });

  const preset = PresetSchema.parse({
    presetVersion: 1,
    frontend: 'vue',
    backend: 'express',
    app: ['jobs:go'],
    db: 'postgres',
    compose: true,
    ci: true,
    connect: false,
  });
  it('lets flags win', () => {
    expect(withPreset(flags, preset)).toMatchObject({
      frontend: 'vue',
      backend: 'express',
      app: ['jobs:go'],
      compose: true,
      ci: true,
      connect: false,
    });
    expect(withPreset({ ...flags, backend: 'go', ci: false }, preset)).toMatchObject({
      frontend: 'vue',
      backend: 'go',
      ci: false,
    });
    expect(withPreset({ ...flags, app: ['jobs:rails', 'admin:react'] }, preset).app).toEqual([
      'jobs:rails',
      'admin:react',
    ]);
    expect(withPreset({ ...flags, app: ['backend:nestjs:pnpm'] }, preset).backend).toBeUndefined();
  });
  it('drops Docker when another database needs no server', () => {
    expect(withPreset({ ...flags, db: 'sqlite' }, preset).compose).toBeUndefined();
    expect(withPreset({ ...flags, db: 'mysql' }, preset).compose).toBe(true);
  });
});

const workflow = async (manifest: Manifest, current = ''): Promise<string> => {
  const [first] = await ciOperations(planContext(root, manifest), registry);
  if (first?.kind !== 'patch') throw new Error('no patch');
  const result = await first.apply(current);
  return result.status === 'changed' ? result.content : result.status;
};

describe('GitHub workflow', () => {
  it('is only made when asked for', async () =>
    expect(await ciOperations(planContext(root, project({}, vue)), registry)).toEqual([]));
  it('has one job per app, runs only scripts that exist, and starts the database', async () => {
    for (const [dir, scripts] of [
      ['frontend', { build: 'vite build', test: 'echo "Error: no test specified" && exit 1' }],
      ['backend', { typecheck: 'tsc', build: 'tsc', test: 'vitest run' }],
    ] as const) {
      await mkdir(join(root, dir));
      await writeFile(join(root, dir, 'package.json'), JSON.stringify({ scripts }));
      await writeFile(join(root, dir, 'package-lock.json'), '{}');
    }
    const text = await workflow(project({ ci: true }, vue, express, go));
    const [, web = '', api = '', jobs = ''] = text.split(/\n {2}(?=(?:frontend|backend|jobs):\n)/);
    expect(web).toMatch(/npm ci[^]*npm run build/);
    expect(web).not.toMatch(/npm run test|services:/);
    expect(api).toMatch(
      /image: postgres:18[^]*DATABASE_URL: "postgresql:\/\/app:app@localhost:5432\/app"[^]*npm run typecheck[^]*npm run build[^]*npm run test/,
    );
    expect(jobs).toMatch(/image: mysql:8\.4[^]*go vet[^]*go test/);
    expect(text).toMatch(/permissions:\n {2}contents: read/);
    expect(await workflow(project({ ci: true }, vue, express, go), text)).toBe('already-applied');
    // What the user adds around the block stays.
    expect(await workflow(project({ ci: true }, vue), `# mine\n${text}`)).toMatch(/^# mine\n# joinends:start/);
  });
  it('installs a shared workspace from the root', async () => {
    await mkdir(join(root, 'apps/web'), { recursive: true });
    await writeFile(join(root, 'package.json'), '{"packageManager":"pnpm@10.1.0"}');
    await writeFile(join(root, 'pnpm-lock.yaml'), '');
    await writeFile(join(root, 'apps/web/package.json'), '{"scripts":{"build":"vite build"}}');
    expect(
      await workflow(
        project(
          { repo: 'monorepo', orchestrator: 'turbo', ci: true },
          { ...vue, id: 'web', path: 'apps/web', packageManager: 'pnpm' },
        ),
      ),
    ).toMatch(
      /working-directory: apps\/web[^]*uses: pnpm\/action-setup@v6\n {6}- uses: actions\/setup-node[^]*cache-dependency-path: pnpm-lock\.yaml\n {6}- run: pnpm install --frozen-lockfile\n {8}working-directory: \.\n/,
    );
  });
});

describe('Docker login', () => {
  const plan = async (example: string, env?: string): Promise<Operation[]> => {
    await mkdir(join(root, 'backend'), { recursive: true });
    await writeFile(join(root, 'backend/.env.example'), example);
    if (env !== undefined) await writeFile(join(root, 'backend/.env'), env);
    return dockerLogin(planContext(root, project({ compose: true }, vue, express)), registry);
  };
  it('fills in the example, but not over an address the user chose', async () => {
    expect((await plan('DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/DATABASE\n'))[0]).toMatchObject({
      kind: 'env',
      entries: [{ key: 'DATABASE_URL', placeholder: 'postgresql://app:app@localhost:5432/app' }],
    });
    expect((await plan('DATABASE_URL=postgresql://me@db/mine\n')).some((o) => o.kind === 'env')).toBe(false);
  });
  it('never changes .env, and never shows what is in it', async () => {
    const operations = await plan('DATABASE_URL=x\n', 'DATABASE_URL=postgresql://me:hunter2@db/mine\n');
    expect(JSON.stringify(operations)).toMatch(/set this in backend\/\.env:/);
    expect(JSON.stringify(operations)).not.toContain('hunter2');
    expect(await readFile(join(root, 'backend/.env'), 'utf8')).toContain('hunter2');
  });
  it('explains when there is nothing to run', async () => {
    await expect(dockerLogin(planContext(root, project({}, vue)), registry)).rejects.toThrow(/no database/);
    await expect(
      dockerLogin(planContext(root, project({}, { ...express, recipes: { 'db:sqlite': recipe } })), registry),
    ).rejects.toThrow(/SQLite/);
  });
});
