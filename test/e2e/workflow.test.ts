import { execa } from 'execa';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Real scaffolds with the official tools: needs network, npm, uv, PHP 8.3+, Composer, Ruby 3.2+, Rails 8.1, Go and a JDK. Run "npm run build" first.
const cli = join(import.meta.dirname, '../../dist/index.mjs');
let base: string;
beforeAll(async () => void (base = await mkdtemp(join(tmpdir(), 'mixstack-e2e-'))));
afterAll(() => rm(base, { recursive: true, force: true, maxRetries: 3 }));

const mixstack = (cwd: string, ...args: string[]) => execa(process.execPath, [cli, ...args], { cwd, env: { MIXSTACK_STATE_DIR: join(base, 'state'), MIXSTACK_PRESET_DIR: join(base, 'presets') } });
const git = (cwd: string, ...args: string[]) => execa('git', ['-c', 'user.name=mixstack', '-c', 'user.email=mixstack@example.com', '-c', 'core.safecrlf=false', ...args], { cwd });
const commit = async (cwd: string) => {
  await git(cwd, 'add', '-A');
  await git(cwd, 'commit', '-qm', 'step');
};
const status = async (cwd: string) => (await git(cwd, 'status', '--porcelain')).stdout;

/** One field of every type. */
const FIELDS = ['total:number', 'status:string', 'quantity:integer', 'paid:boolean', 'due:date', 'sent_at:datetime', 'note:text:optional'];
/** The services with keys, besides Cloudinary. */
const SERVICES = ['stripe', 's3', 'resend', 'sentry'];

describe.concurrent('workflow', () => {
  it('Next.js + Laravel', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'shop', '--frontend', 'nextjs', '--backend', 'laravel', '--db', 'postgres', '--pm', 'npm', '--yes');
    const root = join(base, 'shop');
    expect(existsSync(join(root, 'frontend', 'package.json'))).toBe(true);
    expect(await readFile(join(root, 'backend', '.env.example'), 'utf8')).toMatch(/^DB_CONNECTION=pgsql\r?$/m);

    await mixstack(root, 'add', 'cloudinary', '--app', 'backend');
    for (const id of SERVICES) await mixstack(root, 'add', id, '--app', 'backend');
    await mixstack(root, 'g', 'resource', 'invoices', '--app', 'backend');
    await mixstack(root, 'g', 'resource', 'parcels', ...FIELDS, '--app', 'backend');
    await mixstack(root, 'add', 'docker');
    await mixstack(root, 'add', 'ci');
    await commit(root);
    await mixstack(root, 'add', 'cloudinary', '--app', 'backend');
    for (const id of SERVICES) await mixstack(root, 'add', id, '--app', 'backend');
    await mixstack(root, 'add', 'db:postgres', '--app', 'backend');
    await mixstack(root, 'connect');
    await mixstack(root, 'g', 'resource', 'invoices', '--app', 'backend');
    await mixstack(root, 'g', 'resource', 'parcels', ...FIELDS, '--app', 'backend');
    await mixstack(root, 'add', 'docker');
    await mixstack(root, 'add', 'ci');
    expect(await status(root)).toBe('');

    await mixstack(root, 'g', 'model', 'customer', '--app', 'backend');
    expect(await status(root)).not.toBe('');
    await mixstack(root, 'rollback', '--yes');
    expect(await status(root)).toBe('');

    // Adopting the same project from scratch finds both apps.
    await rename(join(root, 'mixstack.json'), join(base, 'old-mixstack.json'));
    await mixstack(root, 'adopt', '--yes');
    const { apps } = JSON.parse(await readFile(join(root, 'mixstack.json'), 'utf8')) as { apps: { id: string; role: string }[] };
    expect(apps.map((a) => [a.id, a.role])).toEqual([['backend', 'api'], ['frontend', 'web']]);

    const routes = await execa('php', ['artisan', 'route:list'], { cwd: join(root, 'backend') });
    expect(routes.stdout).toMatch(/connection-check[^]*invoices/);
    await execa('npm', ['run', 'build'], { cwd: join(root, 'frontend') });
  });

  it('NestJS, modular', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'api', '--frontend', 'none', '--backend', 'nestjs', '--db', 'sqlite', '--structure', 'modular', '--pm', 'npm', '--yes');
    const root = join(base, 'api');
    const steps = [['add', 'cloudinary'], ...SERVICES.map((id) => ['add', id]), ['g', 'resource', 'orders'], ['g', 'resource', 'parcels', ...FIELDS], ['g', 'model', 'customer'], ['skill', 'add', 'mixstack-project']];
    for (const step of steps) await mixstack(root, ...step);
    await commit(root);
    for (const step of [...steps, ['add', 'db:sqlite']]) await mixstack(root, ...step);
    expect(await status(root)).toBe('');
    await execa('npm', ['run', 'build'], { cwd: root });
  });

  /** Runs every step, commits, runs them again, and expects no change. */
  const twice = async (root: string, steps: string[][]): Promise<void> => {
    for (const step of steps) await mixstack(root, ...step);
    await commit(root);
    for (const step of steps) await mixstack(root, ...step);
    expect(await status(root)).toBe('');
  };

  it('Turborepo with React, Next.js and NestJS', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'turbo', '--app', 'shop:react', '--app', 'admin:nextjs', '--app', 'api:nestjs', '--db', 'mongodb', '--layout', 'monorepo', '--pm', 'npm', '--yes');
    const root = join(base, 'turbo');
    await twice(root, [['g', 'resource', 'orders', '--app', 'api'], ['g', 'resource', 'parcels', ...FIELDS, '--app', 'api'], ['add', 'ci'], ['add', 'docker'], ['g', 'model', 'order', '--app', 'api'], ['add', 'cloudinary', '--app', 'shop'], ['add', 'sentry', '--app', 'shop'], ...SERVICES.map((id) => ['add', id, '--app', 'admin'])]);
    expect(existsSync(join(root, 'apps', 'shop', '.git'))).toBe(false);
    await execa('npm', ['run', 'build'], { cwd: root });
    const refused = await mixstack(root, 'add', 'db:mysql', '--app', 'shop').catch((e: { exitCode: number; stderr: string }) => e);
    expect(refused).toMatchObject({ exitCode: 2, stderr: expect.stringContaining('would be public') });
  });

  it('Expo and FastAPI in one repo with make', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'mobile', '--frontend', 'expo', '--backend', 'fastapi', '--db', 'sqlite', '--layout', 'monorepo', '--orchestrator', 'make', '--pm', 'npm', '--yes');
    const root = join(base, 'mobile');
    const api = join(root, 'apps', 'backend');
    await twice(root, [['g', 'resource', 'orders', '--app', 'backend'], ['g', 'resource', 'parcels', ...FIELDS, '--app', 'backend'], ['add', 'ci'], ['add', 'cloudinary', '--app', 'backend'], ...SERVICES.map((id) => ['add', id, '--app', 'backend']), ['add', 'cloudinary', '--app', 'frontend'], ['add', 'stripe', '--app', 'frontend'], ['add', 'sentry', '--app', 'frontend'], ['connect']]);
    await execa('npx', ['expo', 'export', '-p', 'web'], { cwd: join(root, 'apps', 'frontend') });
    await execa('uv', ['run', 'alembic', 'revision', '--autogenerate', '-m', 'orders'], { cwd: api });
    await execa('uv', ['run', 'alembic', 'upgrade', 'head'], { cwd: api });
    await execa('uv', ['run', 'pytest'], { cwd: api });
  });

  it('Django', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'django', '--frontend', 'none', '--backend', 'django', '--db', 'sqlite', '--yes');
    const root = join(base, 'django');
    await twice(root, [['g', 'resource', 'orders'], ['g', 'resource', 'parcels', ...FIELDS], ['g', 'model', 'customer'], ['g', 'controller', 'reports'], ['add', 'cloudinary'], ...SERVICES.map((id) => ['add', id])]);
    await execa('uv', ['run', 'python', 'manage.py', 'makemigrations'], { cwd: root });
    await execa('uv', ['run', 'python', 'manage.py', 'test'], { cwd: root });
  });

  it('Rails', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'rails', '--frontend', 'none', '--backend', 'rails', '--db', 'sqlite', '--yes');
    const root = join(base, 'rails');
    await twice(root, [['g', 'resource', 'orders'], ['g', 'resource', 'parcels', ...FIELDS], ['g', 'controller', 'reports'], ['g', 'service', 'billing'], ['add', 'cloudinary'], ...SERVICES.map((id) => ['add', id])]);
    await execa('ruby', ['bin/rails', 'db:prepare'], { cwd: root });
    await execa('ruby', ['bin/rails', 'test'], { cwd: root });
  });

  it('Vue and Express', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'vue-express', '--frontend', 'vue', '--backend', 'express', '--db', 'sqlite', '--structure', 'modular', '--pm', 'npm', '--yes');
    const root = join(base, 'vue-express');
    await twice(root, [['connect'], ['add', 'ci'], ['add', 'cloudinary', '--app', 'frontend'], ['add', 'stripe', '--app', 'frontend'], ['add', 'sentry', '--app', 'frontend'], ...[['g', 'resource', 'orders'], ['g', 'resource', 'parcels', ...FIELDS], ['g', 'controller', 'reports'], ['g', 'model', 'customer'], ['add', 'cloudinary'], ...SERVICES.map((id) => ['add', id])].map((s) => [...s, '--app', 'backend'])]);
    await Promise.all([
      execa('npm', ['run', 'build'], { cwd: join(root, 'frontend') }),
      execa('npm', ['run', 'build'], { cwd: join(root, 'backend') }),
      execa('npm', ['test'], { cwd: join(root, 'backend') }),
    ]);
  });

  it('SvelteKit and Go', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'svelte-go', '--frontend', 'sveltekit', '--backend', 'go', '--db', 'postgres', '--pm', 'npm', '--yes');
    const root = join(base, 'svelte-go');
    await twice(root, [['connect'], ['add', 'ci'], ['add', 'cloudinary', '--app', 'frontend'], ['add', 'stripe', '--app', 'frontend'], ['add', 'sentry', '--app', 'frontend'], ...[['g', 'resource', 'orders'], ['g', 'resource', 'parcels', ...FIELDS], ['g', 'controller', 'reports'], ['g', 'model', 'customer'], ['add', 'cloudinary'], ...SERVICES.map((id) => ['add', id])].map((s) => [...s, '--app', 'backend'])]);
    await Promise.all([
      execa('npm', ['run', 'check'], { cwd: join(root, 'frontend') }),
      execa('go', ['vet', './...'], { cwd: join(root, 'backend') }),
      execa('go', ['test', './...'], { cwd: join(root, 'backend') }),
    ]);
    expect((await execa('gofmt', ['-l', '.'], { cwd: join(root, 'backend') })).stdout).toBe('');
  });

  it('Angular and Spring Boot', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'angular-spring', '--frontend', 'angular', '--backend', 'spring', '--db', 'mongodb', '--pm', 'npm', '--yes');
    const root = join(base, 'angular-spring');
    await twice(root, [['connect'], ['add', 'ci'], ['add', 'cloudinary', '--app', 'frontend'], ['add', 'stripe', '--app', 'frontend'], ['add', 'sentry', '--app', 'frontend'], ...[['g', 'resource', 'orders'], ['g', 'resource', 'parcels', ...FIELDS], ['g', 'controller', 'reports'], ['g', 'model', 'customer'], ['add', 'cloudinary'], ...SERVICES.map((id) => ['add', id])].map((s) => [...s, '--app', 'backend'])]);
    await Promise.all([
      execa('npm', ['run', 'build'], { cwd: join(root, 'frontend') }),
      // Only the generated tests: Spring's own one needs a running database.
      execa(process.platform === 'win32' ? './mvnw.cmd' : './mvnw', ['-B', '-q', 'test', '-Dtest=*ControllerTests'], { cwd: join(root, 'backend') }),
    ]);
  });

  it('Nuxt with a database', { timeout: 600_000 }, async () => {
    await mixstack(base, 'init', 'nuxt', '--frontend', 'nuxt', '--backend', 'none', '--db', 'sqlite', '--pm', 'npm', '--yes');
    const root = join(base, 'nuxt');
    await twice(root, [['add', 'db:sqlite'], ['add', 'cloudinary'], ...SERVICES.map((id) => ['add', id])]);
    await execa('npm', ['run', 'build'], { cwd: root });

    // A project made from its preset has the same files.
    await mixstack(root, 'preset', 'save', 'mine');
    await mixstack(base, 'init', 'nuxt-again', '--preset', 'mine', '--yes');
    const files = async (cwd: string) => (await git(cwd, 'ls-files', '--cached', '--others', '--exclude-standard')).stdout.split('\n').sort();
    expect(await files(join(base, 'nuxt-again'))).toEqual(await files(root));
  });
});
