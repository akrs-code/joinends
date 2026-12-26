import { dirname, join } from 'node:path';
import type { AppContext, PackageRequest, PlanContext, RuntimeRequirement } from '../../core/contracts/adapter.js';
import type { PackageManager } from '../../core/contracts/manifest.js';
import type { Operation, RunOperation } from '../../core/contracts/operations.js';
import { inWorkspace } from '../../core/workspace.js';

const firstVersion = (out: string): string | null => /\d+\.\d+(?:\.\d+)?/.exec(out)?.[0] ?? null;

const same = (text: string, url: string): RuntimeRequirement['installHint'] => ({
  win32: { text, url },
  darwin: { text, url },
  linux: { text, url },
});

export function nodeRequirements(pm: PackageManager, nodeRange: string): RuntimeRequirement[] {
  const node: RuntimeRequirement = {
    bin: 'node',
    versionArgs: ['--version'],
    parseVersion: firstVersion,
    range: nodeRange,
    installHint: {
      win32: { text: 'winget install OpenJS.NodeJS.LTS', url: 'https://nodejs.org/en/download' },
      darwin: { text: 'brew install node', url: 'https://nodejs.org/en/download' },
      linux: {
        text: 'Install Node.js with your version manager or package manager',
        url: 'https://nodejs.org/en/download',
      },
    },
  };
  const managers: Partial<Record<PackageManager, Pick<RuntimeRequirement, 'range' | 'installHint'>>> = {
    npm: {
      range: '>=10',
      installHint: same(
        'npm install -g npm@latest',
        'https://docs.npmjs.com/downloading-and-installing-node-js-and-npm',
      ),
    },
    pnpm: { range: '>=10.4', installHint: same('npm install -g pnpm', 'https://pnpm.io/installation') },
    yarn: { range: '>=1.22', installHint: same('npm install -g yarn', 'https://yarnpkg.com/getting-started/install') },
    bun: { range: '>=1.2', installHint: same('npm install -g bun', 'https://bun.sh/docs/installation') },
  };
  const manager = managers[pm];
  return manager ? [node, { bin: pm, versionArgs: ['--version'], parseVersion: firstVersion, ...manager }] : [node];
}

const PACKAGE_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  '.npmrc',
];
/** The files a package manager may change. In a workspace it also changes the ones at the root. */
export const packageFiles = (ctx: AppContext): string[] =>
  [...new Set([ctx.appDir, ...(ctx.manifest.layout.repo === 'monorepo' ? [ctx.root] : [])])].flatMap((dir) =>
    PACKAGE_FILES.map((f) => join(dir, f)),
  );

/** Nothing for apps in a workspace: init installs those together, once, from the root. */
export function installOperations(ctx: AppContext): RunOperation[] {
  if (inWorkspace(ctx.manifest, ctx.app)) return [];
  return [
    {
      kind: 'run',
      bin: ctx.app.packageManager,
      args: ['install'],
      cwd: ctx.appDir,
      touches: [ctx.appDir],
      installs: true,
    },
  ];
}

/** Moves settings that only work at the root of a workspace. An app with its own pnpm-workspace.yaml would be left out. */
export async function joinWorkspace(ctx: AppContext): Promise<Operation[]> {
  const nested = join(ctx.appDir, 'pnpm-workspace.yaml');
  if (!inWorkspace(ctx.manifest, ctx.app) || ctx.app.path === '.' || !(await ctx.exists(nested))) return [];
  const settings = (await ctx.read(nested)) ?? '';
  const ignored =
    /^ignoredBuiltDependencies:\n((?:\s+- .*\n?)*)/m
      .exec(settings)?.[1]
      ?.split('\n')
      .map((l) => l.trim())
      .filter(Boolean) ?? [];
  return [
    {
      kind: 'patch',
      path: join(ctx.root, 'pnpm-workspace.yaml'),
      label: 'take over settings from the app',
      apply(current) {
        const missing = ignored.filter((l) => !current.includes(l));
        if (missing.length === 0) return { status: 'already-applied' };
        const lines = missing.map((l) => `  ${l}`).join('\n');
        const heading = 'ignoredBuiltDependencies:\n';
        return {
          status: 'changed',
          content: current.includes(heading)
            ? current.replace(heading, () => `${heading}${lines}\n`)
            : `${current.trimEnd()}\n${heading}${lines}\n`,
        };
      },
    },
    { kind: 'remove', path: nested, reason: 'only the root may have one' },
  ];
}

/** "typeorm@^1" -> "typeorm", "@nestjs/typeorm@^12" -> "@nestjs/typeorm" */
const bareName = (spec: string): string => spec.replace(/(?<=.)@.*$/, '');

export async function addJsPackages(ctx: AppContext, req: PackageRequest): Promise<Operation[]> {
  const text = await ctx.read(join(ctx.appDir, 'package.json'));
  const pkg = (text ? JSON.parse(text) : {}) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const present = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  const pm = ctx.app.packageManager;
  const add = (specs: string[], dev: boolean): Operation[] => {
    const missing = specs.filter((s) => !present.has(bareName(s)));
    if (missing.length === 0) return [];
    const builds = pm === 'pnpm' ? (req.allowBuilds ?? []).filter((b) => missing.some((m) => bareName(m) === b)) : [];
    const args = [
      pm === 'npm' ? 'install' : 'add',
      ...(dev ? ['-D'] : []),
      ...builds.map((b) => `--allow-build=${b}`),
      ...missing,
    ];
    return [{ kind: 'run', bin: pm, args, cwd: ctx.appDir, touches: packageFiles(ctx), installs: true }];
  };
  return [...add(req.runtime, false), ...add(req.dev, true)];
}

/** ESM projects need ".js" in relative imports; CommonJS ones do not. */
export async function importExtension(ctx: AppContext): Promise<string> {
  const text = await ctx.read(join(ctx.appDir, 'package.json'));
  if (text === null) return '.js'; // not scaffolded yet; new apps are ESM
  return (JSON.parse(text) as { type?: string }).type === 'module' ? '.js' : '';
}

/** Runs a program from the app's own node_modules. */
export function localBin(pm: PackageManager, bin: string, args: string[]): { bin: string; args: string[] } {
  if (pm === 'npm') return { bin: 'npm', args: ['exec', '--no', '--', bin, ...args] };
  if (pm === 'pnpm') return { bin: 'pnpm', args: ['exec', bin, ...args] };
  return { bin: pm, args: ['run', bin, ...args] };
}

export const runScript = (
  pm: PackageManager,
  script: string,
  args: string[] = [],
): { bin: string; args: string[] } => ({
  bin: pm,
  args: [
    ...(pm === 'npm' || pm === 'bun' ? ['run'] : []),
    script,
    ...(pm === 'npm' && args.length > 0 ? ['--'] : []),
    ...args,
  ],
});

/** The folder and its parents up to the project root. Workspaces keep the lockfile and packages at the root. */
function upToRoot(ctx: PlanContext, dir: string): string[] {
  const all = [dir];
  for (let at = dir; at !== ctx.root && dirname(at) !== at; ) all.push((at = dirname(at)));
  return all;
}

export async function jsDependencies(ctx: AppContext): Promise<{ installed: boolean; install: string }> {
  const found = await Promise.all(
    upToRoot(ctx, ctx.appDir).map(
      async (d) => (await ctx.exists(join(d, 'node_modules'))) || ctx.exists(join(d, '.pnp.cjs')),
    ),
  );
  return { installed: found.includes(true), install: `${ctx.app.packageManager} install` };
}

export interface PackageJson {
  packageManager?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
] as const;
type JsManager = (typeof LOCKFILES)[number][1];
const DATABASE_LIBRARIES = [
  'typeorm',
  'drizzle-orm',
  '@prisma/client',
  'mongoose',
  'sequelize',
  '@mikro-orm/core',
  'knex',
  'kysely',
];

/** Reads an existing JS app. Null when it does not depend on `framework`. */
export async function detectJs(
  ctx: PlanContext,
  dir: string,
  framework: { name: string; title: string; major: string; dev?: boolean },
): Promise<{ pkg: PackageJson; packageManager: JsManager; warnings: string[] } | null> {
  const text = await ctx.read(join(dir, 'package.json'));
  if (text === null) return null;
  let pkg: PackageJson;
  try {
    pkg = JSON.parse(text) as PackageJson;
  } catch {
    return null;
  }
  const version =
    pkg.dependencies?.[framework.name] ?? (framework.dev ? pkg.devDependencies?.[framework.name] : undefined);
  if (version === undefined) return null;

  const warnings: string[] = [];
  const major = /\d+/.exec(version)?.[0];
  if (major && major !== framework.major)
    warnings.push(
      `uses ${framework.title} ${major}. joinends is tested with ${framework.title} ${framework.major}, so check what "joinends add" installs.`,
    );
  if (!(await ctx.exists(join(dir, 'tsconfig.json'))))
    warnings.push(
      'has no tsconfig.json. joinends writes TypeScript files, so add TypeScript before you generate or add anything.',
    );
  const database = DATABASE_LIBRARIES.filter((d) => pkg.dependencies?.[d] !== undefined);
  if (database.length > 0)
    warnings.push(
      `already uses ${database.join(' and ')}. "joinends add db:..." would set up a second connection, so skip it there.`,
    );

  let packageManager = /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager ?? '')?.[1] as JsManager | undefined;
  for (const folder of upToRoot(ctx, dir)) {
    for (const [file, manager] of LOCKFILES)
      if (!packageManager && (await ctx.exists(join(folder, file)))) packageManager = manager;
  }
  return { pkg, packageManager: packageManager ?? 'npm', warnings };
}
