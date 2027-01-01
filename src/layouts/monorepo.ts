import { join } from 'node:path';
import { appContext } from '../core/context.js';
import type { PlanContext } from '../core/contracts/adapter.js';
import type { App } from '../core/contracts/manifest.js';
import type { Operation } from '../core/contracts/operations.js';
import { commandLine } from '../core/executor/executor.js';
import { MANIFEST_FILE, parseManifest } from '../core/manifest/store.js';
import { replaceManagedBlock } from '../core/patch/anchor.js';
import { ensureLines } from '../core/patch/lines.js';
import type { Registry } from '../core/registry.js';
import { hasWorkspace } from '../core/workspace.js';
import { servers } from '../recipes/db/local.js';

const jsApps = (ctx: PlanContext): App[] => ctx.manifest.apps.filter((a) => a.ecosystem === 'js');
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Root files of a JS workspace. They must exist before the apps, so that the official tools see them. */
export function workspaceFiles(ctx: PlanContext, managerVersion: string | null): Operation[] {
  const { layout, name } = ctx.manifest;
  const manager = jsApps(ctx)[0]?.packageManager;
  if (!hasWorkspace(ctx.manifest) || !manager) return [];
  const turbo = layout.orchestrator === 'turbo';
  // With other languages in apps/, only the JS apps are listed.
  const members = turbo ? ['apps/*'] : jsApps(ctx).map((a) => a.path);
  const pkg = {
    name,
    private: true,
    ...(managerVersion ? { packageManager: `${manager}@${managerVersion}` } : {}),
    ...(manager === 'pnpm' ? {} : { workspaces: members }),
    ...(turbo
      ? {
          scripts: { dev: 'turbo run dev', build: 'turbo run build', lint: 'turbo run lint', test: 'turbo run test' },
          devDependencies: { turbo: '^2.11.0' },
        }
      : {}),
  };
  const at = (file: string): string => join(ctx.root, file);
  return [
    { kind: 'write', path: at('package.json'), content: json(pkg), ifExists: 'skip' },
    ...(manager === 'pnpm'
      ? [
          {
            kind: 'write' as const,
            path: at('pnpm-workspace.yaml'),
            content: `packages:\n${members.map((m) => `  - "${m}"\n`).join('')}`,
            ifExists: 'skip' as const,
          },
        ]
      : []),
    ...(turbo
      ? [
          {
            kind: 'write' as const,
            path: at('turbo.json'),
            content: json({
              $schema: 'https://turborepo.dev/schema.json',
              tasks: {
                build: {
                  dependsOn: ['^build'],
                  inputs: ['$TURBO_DEFAULT$', '.env*'],
                  // Next.js, Nuxt, SvelteKit, and everything else.
                  outputs: [
                    ...['.next/**', '!.next/cache/**', '!.next/dev/**'],
                    ...['.nuxt/**', '.output/**', '.svelte-kit/**'],
                    ...['build/**', 'dist/**'],
                  ],
                },
                lint: { dependsOn: ['^lint'] },
                test: {},
                dev: { cache: false, persistent: true },
              },
            }),
            ifExists: 'skip' as const,
          },
        ]
      : []),
    ensureLines(at('.gitignore'), 'ignore packages and caches', ['node_modules/', ...(turbo ? ['.turbo/'] : [])]),
  ];
}

/** `turbo run dev` starts the script called "dev" in every app, so each app needs one, on its own port. */
export function devScriptOperation(ctx: PlanContext, registry: Registry, app: App): Operation[] {
  const script = registry.adapter(app.framework).devScript?.(appContext(ctx, app));
  if (ctx.manifest.layout.orchestrator !== 'turbo' || script === undefined) return [];
  return [
    {
      kind: 'patch',
      path: join(ctx.root, ...app.path.split('/'), 'package.json'),
      label: `"dev" script: ${script}`,
      apply(current) {
        const pkg = JSON.parse(current) as { scripts?: Record<string, string> };
        if (pkg.scripts?.['dev'] === script) return { status: 'already-applied' };
        return { status: 'changed', content: json({ ...pkg, scripts: { ...pkg.scripts, dev: script } }) };
      },
    },
  ];
}

const LOCKFILES = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'node_modules',
];
export function workspaceInstall(ctx: PlanContext): Operation[] {
  const manager = jsApps(ctx)[0]?.packageManager;
  if (!hasWorkspace(ctx.manifest) || !manager) return [];
  return [
    {
      kind: 'run',
      bin: manager,
      args: ['install'],
      cwd: ctx.root,
      touches: LOCKFILES.map((f) => join(ctx.root, f)),
      installs: true,
    },
  ];
}

/** A folder in a Makefile. Double quotes, because both sh and the Windows command line know them. */
function makeFolder(path: string): string {
  const safe = path.startsWith('-') ? `./${path}` : path; // not an option of cd
  const quoted = /^[\w./@-]+$/.test(safe) ? safe : `"${safe.replace(/["`$]/g, '\\$&')}"`;
  return quoted.replaceAll('$', '$$$$'); // make reads a single $ itself
}

/** A folder in a justfile. Single quotes take everything as it is, except a single quote. */
const justFolder = (path: string): string => (path.includes("'") ? JSON.stringify(path) : `'${path}'`);

/** A justfile or Makefile for repos that mix languages, which Turborepo cannot run. */
export async function taskFile(ctx: PlanContext, registry: Registry): Promise<Operation[]> {
  const { layout, apps } = ctx.manifest;
  if (layout.orchestrator !== 'just' && layout.orchestrator !== 'make') return [];
  const shared = hasWorkspace(ctx.manifest);
  const tasks = await Promise.all(
    apps.map(async (app) => {
      const adapter = registry.adapter(app.framework);
      const at = appContext(ctx, app);
      const { install } = await adapter.dependencies(at);
      return { app, dev: commandLine(adapter.dev(at)), install: shared && app.ecosystem === 'js' ? null : install };
    }),
  );
  const ids = apps.map((a) => a.id);
  const js = shared ? `${jsApps(ctx)[0]?.packageManager} install` : null;
  const installs = tasks.flatMap((t) => (t.install ? [{ id: t.app.id, path: t.app.path, command: t.install }] : []));
  const body = layout.orchestrator === 'just' ? justfile() : makefile();

  function justfile(): string {
    const recipe = (name: string, path: string, command: string): string =>
      `[working-directory: ${justFolder(path)}]\n${name}:\n    ${command}\n`;
    return [
      'set windows-shell := ["powershell.exe", "-NoLogo", "-Command"]\n',
      `# Start every app\n[parallel]\ndev: ${ids.map((i) => `dev-${i}`).join(' ')}\n`,
      ...tasks.map((t) => recipe(`dev-${t.app.id}`, t.app.path, t.dev)),
      `# Install the packages of every app\ninstall: ${[...(js ? ['install-js'] : []), ...installs.map((i) => `install-${i.id}`)].join(' ')}\n`,
      ...(js ? [`install-js:\n    ${js}\n`] : []),
      ...installs.map((i) => recipe(`install-${i.id}`, i.path, i.command)),
      ...(layout.compose ? ['# Start the database\ndb:\n    docker compose up -d --wait\n'] : []),
    ].join('\n');
  }
  function makefile(): string {
    const names = [
      'dev',
      ...ids.map((i) => `dev-${i}`),
      'install',
      ...(js ? ['install-js'] : []),
      ...installs.map((i) => `install-${i.id}`),
      ...(layout.compose ? ['db'] : []),
    ];
    return [
      `.PHONY: ${names.join(' ')}\n`,
      `# Start every app\ndev:\n\t$(MAKE) -j${ids.length} ${ids.map((i) => `dev-${i}`).join(' ')}\n`,
      ...tasks.map((t) => `dev-${t.app.id}:\n\tcd ${makeFolder(t.app.path)} && ${t.dev}\n`),
      `# Install the packages of every app\ninstall: ${[...(js ? ['install-js'] : []), ...installs.map((i) => `install-${i.id}`)].join(' ')}\n`,
      ...(js ? [`install-js:\n\t${js}\n`] : []),
      ...installs.map((i) => `install-${i.id}:\n\tcd ${makeFolder(i.path)} && ${i.command}\n`),
      ...(layout.compose ? ['# Start the database\ndb:\n\tdocker compose up -d --wait\n'] : []),
    ].join('\n');
  }
  const file = layout.orchestrator === 'just' ? 'justfile' : 'Makefile';
  return [
    {
      kind: 'patch',
      path: join(ctx.root, file),
      label: 'tasks to start and install every app',
      createWith: '',
      apply: (current) => replaceManagedBlock(current, body, { addIfMissing: true, comment: '#' }),
    },
  ];
}

/** Database servers for every database the apps use. */
export function composeOperation(ctx: PlanContext): Operation[] {
  if (!ctx.manifest.layout.compose) return [];
  return [
    {
      kind: 'patch',
      path: join(ctx.root, 'docker-compose.yml'),
      label: 'database servers for local development',
      createWith: '',
      async apply(current) {
        // Read again: the database was added earlier in this run.
        const text = await ctx.read(join(ctx.root, MANIFEST_FILE));
        const { apps } = text === null ? ctx.manifest : parseManifest(text, MANIFEST_FILE);
        const used = Object.entries(servers).filter(([id]) => apps.some((a) => a.recipes[id] !== undefined));
        if (used.length === 0) return { status: 'already-applied' };
        const services = used.map(([, s]) =>
          [
            `  ${s.name}:`,
            `    image: ${s.image}`,
            '    ports:',
            `      - "127.0.0.1:${s.port}:${s.port}"`,
            ...(Object.keys(s.environment).length > 0
              ? ['    environment:', ...Object.entries(s.environment).map(([k, v]) => `      ${k}: ${v}`)]
              : []),
            '    volumes:',
            `      - ${s.name}-data:${s.data}`,
            '    healthcheck:',
            `      test: ${s.health}`,
            '      interval: 2s',
            '      timeout: 5s',
            '      retries: 30',
          ].join('\n'),
        );
        const body = [
          '# For local development only. Production needs its own server and passwords.',
          'services:',
          ...services,
          '',
          'volumes:',
          ...used.map(([, s]) => `  ${s.name}-data:`),
        ].join('\n');
        return replaceManagedBlock(current, body, { addIfMissing: true, comment: '#' });
      },
    },
    {
      kind: 'note',
      level: 'todo',
      text: 'Start the database with "docker compose up -d --wait". The .env.example files already hold its login.',
    },
  ];
}
