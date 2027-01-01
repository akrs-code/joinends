import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allowOrigins } from '../../src/adapters/laravel/index.js';
import { enableCors, nestjs } from '../../src/adapters/nestjs/index.js';
import { nextjs } from '../../src/adapters/nextjs/index.js';
import { describeApps, findApps } from '../../src/cli/commands/adopt.js';
import { registry } from '../../src/cli/registry.js';
import { appContext, planContext } from '../../src/core/context.js';
import { type Manifest, ManifestSchema } from '../../src/core/contracts/manifest.js';
import type { PatchResult } from '../../src/core/contracts/operations.js';
import { startServer } from '../../src/core/executor/process.js';
import { originsInEnv } from '../../src/core/patch/origins.js';
import { defaultConnection } from '../../src/layouts/connect.js';

const web = 'http://localhost:3000';
const admin = 'http://localhost:3002';
const content = (r: PatchResult): string => {
  if (r.status !== 'changed') throw new Error(r.status);
  return r.content;
};

describe('allowing a frontend to call the backend', () => {
  const main = `async function bootstrap() {\n  const app = await NestFactory.create(AppModule);\n  await app.listen(3000);\n}\n`;
  it('NestJS: adds CORS once, and later adds a second frontend', () => {
    const once = content(enableCors(main, [web]));
    expect(once).toContain(
      `  app.enableCors({ origin: (process.env.CORS_ORIGINS ?? '${web}').split(',').map((o) => o.trim()) });\n  await app.listen`,
    );
    expect(enableCors(once, [web]).status).toBe('already-applied');
    expect(content(enableCors(once, [admin]))).toContain(`'${web},${admin}'`);
  });
  it('NestJS: leaves existing CORS settings alone', () => {
    expect(enableCors(main.replace('AppModule)', 'AppModule, { cors: true })'), [web]).status).toBe('cannot-apply');
    expect(enableCors('something else', [web]).status).toBe('cannot-apply');
  });
  it('Laravel: replaces only the open default', () => {
    const once = content(allowOrigins("'allowed_origins' => ['*'],", [web]));
    expect(once).toBe(`'allowed_origins' => array_map('trim', explode(',', env('CORS_ORIGINS', '${web}'))),`);
    expect(allowOrigins(once, [web]).status).toBe('already-applied');
    expect(content(allowOrigins(once, [admin]))).toContain(`${web},${admin}`);
    expect(allowOrigins("'allowed_origins' => ['https://mine.example'],", [web]).status).toBe('cannot-apply');
  });
  it('lists origins in .env.example without losing the old ones', async () => {
    const op = originsInEnv('x', [admin]);
    if (op.kind !== 'patch') throw new Error(op.kind);
    expect(content(await op.apply(`A=1\nCORS_ORIGINS=${web}\n`))).toBe(`A=1\nCORS_ORIGINS=${web},${admin}\n`);
    expect(content(await op.apply('A=1\n'))).toContain(`CORS_ORIGINS=${admin}\n`);
    expect((await op.apply(`CORS_ORIGINS=${admin}\n`)).status).toBe('already-applied');
  });
});

describe('existing projects', () => {
  let root: string;
  beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), 'joinends adopt '))));
  afterEach(() => rm(root, { recursive: true, force: true }));
  const put = async (files: Record<string, string>): Promise<void> => {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
  };
  const find = async () => {
    const ctx = planContext(root, { apps: [] } as unknown as Manifest);
    const found = await findApps(ctx);
    return { found, apps: await describeApps(ctx, found, []) };
  };
  const pkg = (name: string, version: string, extra: object = {}): string =>
    JSON.stringify({ dependencies: { [name]: version }, ...extra });

  it('finds each app with its package manager, port and layout', async () => {
    await put({
      'pnpm-lock.yaml': '',
      'apps/My Web/package.json': pkg('next', '^16.0.0', { scripts: { dev: 'next dev -p 3005' } }),
      'apps/My Web/tsconfig.json': '{}',
      'apps/api/package.json': pkg('@nestjs/core', '^10.4.0', { packageManager: 'yarn@4.0.0' }),
      'apps/api/src/main.ts': 'await app.listen(3005);',
      'apps/api/src/modules/.keep': '',
      'php/composer.json': '{"require":{"laravel/framework":"^13.0"}}',
      'php/artisan': '',
      'php/vendor/x/package.json': pkg('next', '16'),
      'node_modules/next/package.json': pkg('next', '16'),
    });
    const { found, apps } = await find();
    expect(apps.map((a) => [a.id, a.path, a.packageManager, a.port, a.role, a.structure])).toEqual([
      // The NestJS port is fixed in its code, so the frontend moves.
      ['my-web', 'apps/My Web', 'pnpm', 3006, 'web', 'default'],
      ['api', 'apps/api', 'yarn', 3005, 'api', 'modular'],
      ['php', 'php', 'composer', 8000, 'fullstack', 'default'],
    ]);
    expect(found[1]?.warnings).toEqual([expect.stringContaining('NestJS 10'), expect.stringContaining('tsconfig')]);
    expect(
      ManifestSchema.safeParse({ manifestVersion: 1, name: 'x', layout: { repo: 'separate' }, apps }).success,
    ).toBe(true);
  });

  it('keeps clear of an existing lib/api.ts and follows a layout without src/', async () => {
    await put({ 'package.json': pkg('next', '16'), 'app/page.tsx': '', 'lib/api.ts': 'export const mine = 1;' });
    const { apps } = await find();
    const app = apps[0];
    if (!app) throw new Error('no app');
    const ctx = appContext(planContext(root, { apps } as unknown as Manifest), app);
    const paths = ((await nextjs.asClient?.use(ctx, 'http://localhost:3001')) ?? []).flatMap((o) =>
      'path' in o ? [o.path.slice(root.length + 1).replaceAll('\\', '/')] : [],
    );
    expect(paths).toEqual(['lib/backend.ts', 'app/connection-check/page.tsx', '.env.example']);
    expect(await nextjs.mapPath?.(ctx, 'src/db/index.ts')).toBe('db/index.ts');
  });

  it('includes a NestJS global prefix in the address', async () => {
    await put({
      'package.json': pkg('@nestjs/core', '12'),
      'src/main.ts': "app.setGlobalPrefix('/v1');\nawait app.listen(process.env.PORT ?? 4000);",
    });
    const { apps } = await find();
    const app = apps[0];
    if (!app) throw new Error('no app');
    expect(await nestjs.asApi?.baseUrl(appContext(planContext(root, { apps } as unknown as Manifest), app))).toBe(
      'http://localhost:4000/v1',
    );
  });
});

it('connects by default only when it is clear which app is the backend', () => {
  const app = (id: string, framework: string, role: string) => ({
    id,
    path: id,
    ecosystem: 'js',
    framework,
    role,
    packageManager: 'npm',
    port: 3000,
  });
  const pick = (...apps: object[]) =>
    defaultConnection(
      ManifestSchema.parse({ manifestVersion: 1, name: 'x', layout: { repo: 'separate' }, apps }),
      registry,
    )?.api.id ?? null;
  const front = app('web', 'nextjs', 'web');
  expect(pick(front, app('one', 'nestjs', 'api'))).toBe('one');
  expect(pick(front, app('one', 'nestjs', 'api'), app('backend', 'nestjs', 'api'))).toBe('backend');
  expect(pick(front, app('one', 'nestjs', 'api'), app('two', 'nestjs', 'api'))).toBe(null);
  expect(pick(front)).toBe(null);
});

it('stops a server together with the programs it started', { timeout: 15_000 }, async () => {
  const child = `console.log('child ' + process.pid); setInterval(() => {}, 1000)`;
  const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'inherit' }); setInterval(() => {}, 1000)`;
  let found: (pid: number) => void = () => {};
  const pid = new Promise<number>((done) => void (found = done));
  const server = startServer(process.execPath, ['-e', parent], {
    cwd: tmpdir(),
    onLine: (line) => found(Number(/child (\d+)/.exec(line)?.[1])),
  });
  const childPid = await pid;
  await server.stop();
  await server.ended;
  await expect
    .poll(
      () => {
        try {
          return process.kill(childPid, 0);
        } catch {
          return false;
        }
      },
      { timeout: 5000 },
    )
    .toBe(false);
});
