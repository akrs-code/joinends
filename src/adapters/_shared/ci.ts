import { join, posix } from 'node:path';
import type { AppContext, CiStep } from '../../core/contracts/adapter.js';
import { probe } from '../../core/executor/process.js';
import { inWorkspace } from '../../core/workspace.js';

/** Paths in "with" count from the root of the repository, unlike commands, which run in the app's folder. */
const fromRoot = (ctx: AppContext, file: string): string => posix.join(ctx.app.path, file);

const LOCKFILES = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock', bun: 'bun.lock' } as const;

/** The version that wrote the lockfile. Other major versions may not read it. */
async function managerVersion(pm: string): Promise<string> {
  return /\d+\.\d+\.\d+/.exec((await probe(pm, ['--version'])) ?? '')?.[0] ?? 'latest';
}

/** Installs with the lockfile, then runs the app's own checks: types, build and tests, when it has them. */
export async function jsCi(
  ctx: AppContext,
  opts: { extensions?: string[]; beforeTypes?: string } = {},
): Promise<CiStep[]> {
  const pm = ctx.app.packageManager as keyof typeof LOCKFILES;
  const shared = inWorkspace(ctx.manifest, ctx.app);
  const home = shared ? ctx.root : ctx.appDir;
  const json = async (dir: string) =>
    JSON.parse((await ctx.read(join(dir, 'package.json'))) ?? '{}') as {
      scripts?: Record<string, string>;
      packageManager?: string;
    };
  const scripts = (await json(ctx.appDir)).scripts ?? {};
  const pinned = (await json(home)).packageManager;
  const lock = LOCKFILES[pm];
  const locked = await ctx.exists(join(home, lock));
  const lockPath = shared ? lock : fromRoot(ctx, lock);
  const version = pinned?.split('@')[1]?.split('+')[0] ?? (await managerVersion(pm));
  const modernYarn = pm === 'yarn' && !version.startsWith('1.');

  const steps: CiStep[] = [];
  if (pm === 'pnpm')
    steps.push({ uses: 'pnpm/action-setup@v6', ...(pinned && home === ctx.root ? {} : { with: { version } }) });
  if (pm === 'bun') steps.push({ uses: 'oven-sh/setup-bun@v2', with: { 'bun-version': version } });
  if (modernYarn) steps.push({ run: 'corepack enable', folder: '.' });
  steps.push({
    uses: 'actions/setup-node@v7',
    with: {
      'node-version': '24',
      ...(pm === 'bun' ? {} : locked ? { cache: pm, 'cache-dependency-path': lockPath } : {}),
    },
  });

  const install = !locked
    ? [pm, 'install']
    : pm === 'npm'
      ? ['npm', 'ci']
      : [pm, 'install', modernYarn ? '--immutable' : '--frozen-lockfile'];
  steps.push({ run: install.join(' '), ...(shared ? { folder: '.' } : {}) });

  const wanted = ['typecheck', 'type-check', 'check', 'build', 'test', 'test:unit'].filter((name) => {
    const script = scripts[name];
    // "npm init" writes a test script that always fails.
    return (
      script !== undefined &&
      !script.includes('no test specified') &&
      !(name === 'type-check' && scripts['build']?.includes('type-check'))
    );
  });
  steps.push(...wanted.map((name): CiStep => ({ run: `${pm} run ${name}` })));
  if (wanted.length === 0 && (await ctx.exists(join(ctx.appDir, 'tsconfig.json')))) {
    const run = pm === 'npm' ? 'npm exec --no --' : pm === 'pnpm' ? 'pnpm exec' : `${pm} run`;
    if (opts.beforeTypes) steps.push({ run: `${run} ${opts.beforeTypes}` });
    steps.push({ name: 'Check types', run: `${run} tsc --noEmit` });
  }
  return steps;
}

export async function phpCi(_ctx: AppContext, opts: { extensions: string[] }): Promise<CiStep[]> {
  return [
    {
      uses: 'shivammathur/setup-php@v2',
      with: {
        'php-version': '8.4',
        extensions: ['mbstring', 'dom', 'fileinfo', 'pdo_sqlite', ...opts.extensions].join(', '),
        coverage: 'none',
      },
    },
    { run: 'composer install --no-interaction --prefer-dist' },
    { run: 'php artisan key:generate' },
    { run: 'php artisan test' },
  ];
}

export async function rubyCi(ctx: AppContext): Promise<CiStep[]> {
  const mongoid = Object.values(ctx.app.recipes).some((r) => r.options['orm'] === 'mongoid');
  const pinned =
    (await ctx.exists(join(ctx.appDir, '.ruby-version'))) || (await ctx.exists(join(ctx.appDir, '.tool-versions')));
  return [
    {
      uses: 'ruby/setup-ruby@v1',
      with: {
        ...(pinned ? {} : { 'ruby-version': '3.4' }),
        'bundler-cache': 'true',
        ...(ctx.app.path === '.' ? {} : { 'working-directory': ctx.app.path }),
      },
    },
    // A new app has migrations but no schema file yet, which db:test:prepare needs.
    ...(mongoid
      ? [{ run: 'ruby bin/rails test' }]
      : [
          { name: 'Create the database', run: 'RAILS_ENV=test ruby bin/rails db:prepare' },
          { run: 'ruby bin/rails db:test:prepare test' },
        ]),
  ];
}

const uv = (ctx: AppContext): CiStep[] => [
  {
    uses: 'astral-sh/setup-uv@v10.4.2',
    with: { 'enable-cache': 'true', 'cache-dependency-glob': fromRoot(ctx, 'uv.lock') },
  },
  { run: 'uv sync --locked' },
];

export const djangoCi = async (ctx: AppContext): Promise<CiStep[]> => [
  ...uv(ctx),
  { name: 'Check that the migrations are up to date', run: 'uv run python manage.py makemigrations --check --dry-run' },
  { run: 'uv run python manage.py test' },
];

// pytest ends with 5 when a project has no tests yet.
export const pytestCi = async (ctx: AppContext): Promise<CiStep[]> => [
  ...uv(ctx),
  { name: 'Run the tests', run: 'uv run --with pytest pytest || [ $? -eq 5 ]' },
];

export const goCi = async (ctx: AppContext): Promise<CiStep[]> => [
  {
    uses: 'actions/setup-go@v7',
    with: { 'go-version-file': fromRoot(ctx, 'go.mod'), 'cache-dependency-path': fromRoot(ctx, 'go.sum') },
  },
  { run: 'go vet ./...' },
  { run: 'go test ./...' },
];

/** Started with "sh", because Windows does not mark the file as a program. */
export const mavenCi = async (ctx: AppContext): Promise<CiStep[]> => [
  {
    uses: 'actions/setup-java@v6',
    with: {
      distribution: 'temurin',
      'java-version': '21',
      cache: 'maven',
      'cache-dependency-path': fromRoot(ctx, 'pom.xml'),
    },
  },
  { run: 'sh ./mvnw -B verify' },
];
