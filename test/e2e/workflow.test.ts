import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa, type Options } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { letGo } from '../../src/core/executor/process.js';

// Real scaffolds with the official tools: needs network, npm, uv, PHP 8.3+, Composer, Ruby 3.2+, Rails 8.1, Go and a JDK. Run "npm run build" first.
const cli = join(import.meta.dirname, '../../dist/index.mjs');
let base: string;
beforeAll(async () => void (base = await mkdtemp(join(tmpdir(), 'joinends-e2e-'))));
afterAll(() => rm(base, { recursive: true, force: true, maxRetries: 3 }));

/** Runs a command. The time limit names the command that hangs, and slow ones are printed. */
const run = async <T extends Options>(command: string, args: string[], options: T) => {
  const start = Date.now();
  const child = execa(command, args, { timeout: 300_000, killDescendants: true, stdin: 'ignore', ...options } as T & {
    timeout: number;
  });
  letGo(child.nodeChildProcess);
  try {
    return await child;
  } finally {
    const seconds = Math.round((Date.now() - start) / 1000);
    if (seconds >= 30) console.log(`${seconds}s ${[command, ...args].join(' ')}`);
  }
};
const joinends = (cwd: string, ...args: string[]) =>
  run(process.execPath, [cli, ...args], {
    cwd,
    env: { JOINENDS_STATE_DIR: join(base, 'state'), JOINENDS_PRESET_DIR: join(base, 'presets') },
  });
const git = (cwd: string, ...args: string[]) =>
  run(
    'git',
    ['-c', 'user.name=joinends', '-c', 'user.email=joinends@example.com', '-c', 'core.safecrlf=false', ...args],
    { cwd },
  );
const commit = async (cwd: string) => {
  await git(cwd, 'add', '-A');
  await git(cwd, 'commit', '-qm', 'step');
};
const status = async (cwd: string) => (await git(cwd, 'status', '--porcelain')).stdout;

/** Starts the apps for real. Tests run side by side, so only use this in ones that have different ports. */
const verified = async (cwd: string) => {
  const env = join(cwd, 'backend', '.env');
  if (!existsSync(env)) await copyFile(`${env}.example`, env);
  const { stdout } = await joinends(cwd, 'verify', '--json');
  const { ok, steps } = JSON.parse(stdout) as { ok: boolean; steps: { text: string }[] };
  expect(ok).toBe(true);
  expect(steps.at(-1)?.text).toMatch(/^frontend reaches http/);
};

/** One field of every type. */
const FIELDS = [
  'total:number',
  'status:string',
  'quantity:integer',
  'paid:boolean',
  'due:date',
  'sent_at:datetime',
  'note:text:optional',
];
/** The services with keys, besides Cloudinary. */
const SERVICES = ['stripe', 's3', 'resend', 'sentry'];

describe.concurrent('workflow', () => {
  it('Next.js + Laravel', { timeout: 1_200_000 }, async () => {
    await joinends(
      base,
      'init',
      'shop',
      '--frontend',
      'nextjs',
      '--backend',
      'laravel',
      '--db',
      'postgres',
      '--pm',
      'npm',
      '--yes',
    );
    const root = join(base, 'shop');
    expect(existsSync(join(root, 'frontend', 'package.json'))).toBe(true);
    expect(await readFile(join(root, 'backend', '.env.example'), 'utf8')).toMatch(/^DB_CONNECTION=pgsql\r?$/m);

    await joinends(root, 'add', 'cloudinary', '--app', 'backend');
    for (const id of SERVICES) await joinends(root, 'add', id, '--app', 'backend');
    await joinends(root, 'g', 'resource', 'invoices', '--app', 'backend');
    await joinends(root, 'g', 'resource', 'parcels', ...FIELDS, '--app', 'backend');
    await joinends(root, 'add', 'docker');
    await joinends(root, 'add', 'ci');
    await commit(root);
    await joinends(root, 'add', 'cloudinary', '--app', 'backend');
    for (const id of SERVICES) await joinends(root, 'add', id, '--app', 'backend');
    await joinends(root, 'add', 'db:postgres', '--app', 'backend');
    await joinends(root, 'connect');
    await joinends(root, 'g', 'resource', 'invoices', '--app', 'backend');
    await joinends(root, 'g', 'resource', 'parcels', ...FIELDS, '--app', 'backend');
    await joinends(root, 'add', 'docker');
    await joinends(root, 'add', 'ci');
    expect(await status(root)).toBe('');

    await joinends(root, 'g', 'model', 'customer', '--app', 'backend');
    expect(await status(root)).not.toBe('');
    await joinends(root, 'rollback', '--yes');
    expect(await status(root)).toBe('');

    // Adopting the same project from scratch finds both apps.
    await rename(join(root, 'joinends.json'), join(base, 'old-joinends.json'));
    await joinends(root, 'adopt', '--yes');
    const { apps } = JSON.parse(await readFile(join(root, 'joinends.json'), 'utf8')) as {
      apps: { id: string; role: string }[];
    };
    expect(apps.map((a) => [a.id, a.role])).toEqual([
      ['backend', 'api'],
      ['frontend', 'web'],
    ]);

    const routes = await run('php', ['artisan', 'route:list'], { cwd: join(root, 'backend') });
    expect(routes.stdout).toMatch(/connection-check[^]*invoices/);
    await run('npm', ['run', 'build'], { cwd: join(root, 'frontend') });
    await verified(root);
  });

  it('NestJS, modular', { timeout: 1_200_000 }, async () => {
    await joinends(
      base,
      'init',
      'api',
      '--frontend',
      'none',
      '--backend',
      'nestjs',
      '--db',
      'sqlite',
      '--structure',
      'modular',
      '--pm',
      'npm',
      '--yes',
    );
    const root = join(base, 'api');
    const skill = join(base, 'my-skill');
    await mkdir(skill);
    await writeFile(join(skill, 'SKILL.md'), '---\nname: my-skill\ndescription: A test\n---\n');
    const steps = [
      ['add', 'cloudinary'],
      ...SERVICES.map((id) => ['add', id]),
      ['g', 'resource', 'orders'],
      ['g', 'resource', 'parcels', ...FIELDS],
      ['g', 'model', 'customer'],
      ['skill', 'add', skill],
    ];
    for (const step of steps) await joinends(root, ...step);
    await commit(root);
    for (const step of [...steps, ['add', 'db:sqlite']]) await joinends(root, ...step);
    expect(await status(root)).toBe('');
    await run('npm', ['run', 'build'], { cwd: root });
  });

  /** Runs every step, commits, runs them again, and expects no change. */
  const twice = async (root: string, steps: string[][]): Promise<void> => {
    for (const step of steps) await joinends(root, ...step);
    await commit(root);
    for (const step of steps) await joinends(root, ...step);
    expect(await status(root)).toBe('');
  };

  it('Turborepo with React, Next.js and NestJS', { timeout: 1_200_000 }, async () => {
    await joinends(
      base,
      'init',
      'turbo',
      '--app',
      'shop:react',
      '--app',
      'admin:nextjs',
      '--app',
      'api:nestjs',
      '--db',
      'mongodb',
      '--layout',
      'monorepo',
      '--pm',
      'npm',
      '--yes',
    );
    const root = join(base, 'turbo');
    await twice(root, [
      ['g', 'resource', 'orders', '--app', 'api'],
      ['g', 'resource', 'parcels', ...FIELDS, '--app', 'api'],
      ['add', 'ci'],
      ['add', 'docker'],
      ['g', 'model', 'order', '--app', 'api'],
      ['add', 'cloudinary', '--app', 'shop'],
      ['add', 'sentry', '--app', 'shop'],
      ...SERVICES.map((id) => ['add', id, '--app', 'admin']),
    ]);
    expect(existsSync(join(root, 'apps', 'shop', '.git'))).toBe(false);
    await run('npm', ['run', 'build'], { cwd: root });
    const refused = await joinends(root, 'add', 'db:mysql', '--app', 'shop').catch(
      (e: { exitCode: number; stderr: string }) => e,
    );
    expect(refused).toMatchObject({ exitCode: 2, stderr: expect.stringContaining('would be public') });
  });

  it('Expo and FastAPI in one repo with make', { timeout: 1_200_000 }, async () => {
    await joinends(
      base,
      'init',
      'mobile',
      '--frontend',
      'expo',
      '--backend',
      'fastapi',
      '--db',
      'sqlite',
      '--layout',
      'monorepo',
      '--orchestrator',
      'make',
      '--pm',
      'npm',
      '--yes',
    );
    const root = join(base, 'mobile');
    const api = join(root, 'apps', 'backend');
    await twice(root, [
      ['g', 'resource', 'orders', '--app', 'backend'],
      ['g', 'resource', 'parcels', ...FIELDS, '--app', 'backend'],
      ['add', 'ci'],
      ['add', 'cloudinary', '--app', 'backend'],
      ...SERVICES.map((id) => ['add', id, '--app', 'backend']),
      ['add', 'cloudinary', '--app', 'frontend'],
      ['add', 'stripe', '--app', 'frontend'],
      ['add', 'sentry', '--app', 'frontend'],
      ['connect'],
    ]);
    await run('npx', ['expo', 'export', '-p', 'web'], { cwd: join(root, 'apps', 'frontend') });
    await run('uv', ['run', 'alembic', 'revision', '--autogenerate', '-m', 'orders'], { cwd: api });
    await run('uv', ['run', 'alembic', 'upgrade', 'head'], { cwd: api });
    await run('uv', ['run', 'pytest'], { cwd: api });
  });

  it('Django', { timeout: 1_200_000 }, async () => {
    await joinends(base, 'init', 'django', '--frontend', 'none', '--backend', 'django', '--db', 'sqlite', '--yes');
    const root = join(base, 'django');
    await twice(root, [
      ['g', 'resource', 'orders'],
      ['g', 'resource', 'parcels', ...FIELDS],
      ['g', 'model', 'customer'],
      ['g', 'controller', 'reports'],
      ['add', 'cloudinary'],
      ...SERVICES.map((id) => ['add', id]),
    ]);
    await run('uv', ['run', 'python', 'manage.py', 'makemigrations'], { cwd: root });
    await run('uv', ['run', 'python', 'manage.py', 'test'], { cwd: root });
  });

  it('Rails', { timeout: 1_200_000 }, async () => {
    await joinends(base, 'init', 'rails', '--frontend', 'none', '--backend', 'rails', '--db', 'sqlite', '--yes');
    const root = join(base, 'rails');
    await twice(root, [
      ['g', 'resource', 'orders'],
      ['g', 'resource', 'parcels', ...FIELDS],
      ['g', 'controller', 'reports'],
      ['g', 'service', 'billing'],
      ['add', 'cloudinary'],
      ...SERVICES.map((id) => ['add', id]),
    ]);
    await run('ruby', ['bin/rails', 'db:prepare'], { cwd: root });
    await run('ruby', ['bin/rails', 'test'], { cwd: root });
  });

  it('Vue and Express', { timeout: 1_200_000 }, async () => {
    await joinends(
      base,
      'init',
      'vue-express',
      '--frontend',
      'vue',
      '--backend',
      'express',
      '--db',
      'sqlite',
      '--structure',
      'modular',
      '--pm',
      'npm',
      '--yes',
    );
    const root = join(base, 'vue-express');
    await twice(root, [
      ['connect'],
      ['add', 'ci'],
      ['add', 'cloudinary', '--app', 'frontend'],
      ['add', 'stripe', '--app', 'frontend'],
      ['add', 'sentry', '--app', 'frontend'],
      ...[
        ['g', 'resource', 'orders'],
        ['g', 'resource', 'parcels', ...FIELDS],
        ['g', 'controller', 'reports'],
        ['g', 'model', 'customer'],
        ['add', 'cloudinary'],
        ...SERVICES.map((id) => ['add', id]),
      ].map((s) => [...s, '--app', 'backend']),
    ]);
    await Promise.all([
      run('npm', ['run', 'build'], { cwd: join(root, 'frontend') }),
      run('npm', ['run', 'build'], { cwd: join(root, 'backend') }),
      run('npm', ['test'], { cwd: join(root, 'backend') }),
    ]);
    await verified(root);
  });

  it('SvelteKit and Go', { timeout: 1_200_000 }, async () => {
    await joinends(
      base,
      'init',
      'svelte-go',
      '--frontend',
      'sveltekit',
      '--backend',
      'go',
      '--db',
      'postgres',
      '--pm',
      'npm',
      '--yes',
    );
    const root = join(base, 'svelte-go');
    await twice(root, [
      ['connect'],
      ['add', 'ci'],
      ['add', 'cloudinary', '--app', 'frontend'],
      ['add', 'stripe', '--app', 'frontend'],
      ['add', 'sentry', '--app', 'frontend'],
      ...[
        ['g', 'resource', 'orders'],
        ['g', 'resource', 'parcels', ...FIELDS],
        ['g', 'controller', 'reports'],
        ['g', 'model', 'customer'],
        ['add', 'cloudinary'],
        ...SERVICES.map((id) => ['add', id]),
      ].map((s) => [...s, '--app', 'backend']),
    ]);
    await Promise.all([
      run('npm', ['run', 'check'], { cwd: join(root, 'frontend') }),
      run('go', ['vet', './...'], { cwd: join(root, 'backend') }),
      run('go', ['test', './...'], { cwd: join(root, 'backend') }),
    ]);
    expect((await run('gofmt', ['-l', '.'], { cwd: join(root, 'backend') })).stdout).toBe('');
  });

  it('Angular and Spring Boot', { timeout: 1_200_000 }, async () => {
    await joinends(
      base,
      'init',
      'angular-spring',
      '--frontend',
      'angular',
      '--backend',
      'spring',
      '--db',
      'mongodb',
      '--pm',
      'npm',
      '--yes',
    );
    const root = join(base, 'angular-spring');
    await twice(root, [
      ['connect'],
      ['add', 'ci'],
      ['add', 'cloudinary', '--app', 'frontend'],
      ['add', 'stripe', '--app', 'frontend'],
      ['add', 'sentry', '--app', 'frontend'],
      ...[
        ['g', 'resource', 'orders'],
        ['g', 'resource', 'parcels', ...FIELDS],
        ['g', 'controller', 'reports'],
        ['g', 'model', 'customer'],
        ['add', 'cloudinary'],
        ...SERVICES.map((id) => ['add', id]),
      ].map((s) => [...s, '--app', 'backend']),
    ]);
    await Promise.all([
      run('npm', ['run', 'build'], { cwd: join(root, 'frontend') }),
      // Only the generated tests: Spring's own one needs a running database.
      run(process.platform === 'win32' ? './mvnw.cmd' : './mvnw', ['-B', '-q', 'test', '-Dtest=*ControllerTests'], {
        cwd: join(root, 'backend'),
      }),
    ]);
    await verified(root);
  });

  it('Nuxt with a database', { timeout: 1_200_000 }, async () => {
    await joinends(
      base,
      'init',
      'nuxt',
      '--frontend',
      'nuxt',
      '--backend',
      'none',
      '--db',
      'sqlite',
      '--pm',
      'npm',
      '--yes',
    );
    const root = join(base, 'nuxt');
    await twice(root, [['add', 'db:sqlite'], ['add', 'cloudinary'], ...SERVICES.map((id) => ['add', id])]);
    await run('npm', ['run', 'build'], { cwd: root });

    // A project made from its preset has the same files.
    await joinends(root, 'preset', 'save', 'mine');
    await joinends(base, 'init', 'nuxt-again', '--preset', 'mine', '--yes');
    const files = async (cwd: string) =>
      (await git(cwd, 'ls-files', '--cached', '--others', '--exclude-standard')).stdout.split('\n').sort();
    expect(await files(join(base, 'nuxt-again'))).toEqual(await files(root));
  });
});
