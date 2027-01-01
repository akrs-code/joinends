import { basename, dirname, join } from 'node:path';
import type { AppContext, FrameworkAdapter } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { addOrigins, originsInEnv } from '../../core/patch/origins.js';
import { phpCi } from '../_shared/ci.js';
import { addComposerPackages, phpDependencies, phpRequirements } from '../_shared/php.js';
import { laravelGenerators, ROUTE_ANCHOR, routeFile } from './generators.js';

// https://laravel.com/docs/13.x/deployment#server-requirements
const EXTENSIONS = [
  'ctype',
  'curl',
  'dom',
  'fileinfo',
  'filter',
  'hash',
  'mbstring',
  'openssl',
  'pcre',
  'pdo',
  'session',
  'tokenizer',
  'xml',
];

export function allowOrigins(source: string, origins: string[]): PatchResult {
  const extended = addOrigins(source, origins);
  if (extended !== null)
    return extended === source ? { status: 'already-applied' } : { status: 'changed', content: extended };
  const value = `'allowed_origins' => array_map('trim', explode(',', env('CORS_ORIGINS', '${origins.join(',')}'))),`;
  if (!source.includes("'allowed_origins' => ['*'],")) {
    return {
      status: 'cannot-apply',
      reason: 'allowed_origins was already changed',
      manualStep: `Make sure allowed_origins includes ${origins.join(' and ')}.`,
    };
  }
  return { status: 'changed', content: source.replace("'allowed_origins' => ['*'],", () => value) };
}

function addAnchor(ctx: AppContext, file = routeFile(ctx)): Operation {
  return {
    kind: 'patch',
    path: join(ctx.appDir, ...file.split('/')),
    label: `add the ${ROUTE_ANCHOR} marker for generated routes`,
    apply(current) {
      if (current.includes(ROUTE_ANCHOR)) return { status: 'already-applied' };
      return {
        status: 'changed',
        content: `${current.trimEnd()}\n\n// Generated routes are added above this line. ${ROUTE_ANCHOR}\n`,
      };
    },
  };
}

const boost = (ctx: AppContext, args: string[]): Operation => ({
  kind: 'run',
  bin: 'php',
  args: ['artisan', ...args, '--no-interaction'],
  cwd: ctx.appDir,
  touches: ['.claude', '.agents', '.ai', '.cursor', '.mcp.json', 'AGENTS.md', 'CLAUDE.md', 'boost.json'].map((p) =>
    join(ctx.appDir, p),
  ),
  expect: 'guidelines, skills and an MCP server for AI agents',
});

export const laravel: FrameworkAdapter = {
  id: 'laravel',
  displayName: 'Laravel',
  ecosystem: 'php',
  sides: ['backend'],
  docsUrl: 'https://laravel.com/docs',
  testedWith: { 'laravel/laravel': '13' },
  defaultPort: 8000,
  supportsModular: true,
  modulesDir: 'app/Modules',

  roleFor: ({ hasSeparateFrontend }) => (hasSeparateFrontend ? 'api' : 'fullstack'),
  requirements: () => phpRequirements('>=8.3', EXTENSIONS),

  // "composer create-project" rather than "laravel new": three different tools
  // install a "laravel" command, with different flags.
  async scaffold({ appDir }, { install }) {
    return [
      {
        kind: 'run',
        bin: 'composer',
        args: [
          'create-project',
          'laravel/laravel',
          basename(appDir),
          '^13.0',
          '--no-interaction',
          '--prefer-dist',
          ...(install ? [] : ['--no-install', '--no-scripts']),
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'Laravel with its default SQLite database',
        creates: [join(appDir, 'artisan')],
      },
    ];
  },

  async normalize(ctx, { install }) {
    if (ctx.app.role !== 'api') return [addAnchor(ctx)];
    if (!install) {
      return [
        {
          kind: 'note',
          level: 'todo',
          text: `In ${ctx.app.path}/, run "composer install", copy .env.example to .env, then run "php artisan key:generate" and "php artisan install:api". After that, add this line at the end of routes/api.php: // ${ROUTE_ANCHOR}`,
        },
      ];
    }
    return [
      {
        kind: 'run',
        bin: 'php',
        args: ['artisan', 'install:api', '--without-migration-prompt', '--no-interaction'],
        cwd: ctx.appDir,
        touches: [ctx.appDir],
        expect: 'adds routes/api.php and Laravel Sanctum',
        creates: [join(ctx.appDir, 'routes', 'api.php')],
      },
      addAnchor(ctx),
      {
        kind: 'note',
        level: 'todo',
        text: `Run "php artisan migrate" in ${ctx.app.path}/ to create the Sanctum token table.`,
      },
    ];
  },

  addPackages: addComposerPackages,
  dev: ({ app }) => ({ bin: 'php', args: ['artisan', 'serve', `--port=${app.port ?? 8000}`] }),
  dependencies: phpDependencies,

  ci: phpCi,
  async detect(ctx, dir) {
    const text = await ctx.read(join(dir, 'composer.json'));
    if (text === null || !(await ctx.exists(join(dir, 'artisan')))) return null;
    const version = /"laravel\/framework"\s*:\s*"[^"\d]*(\d+)/.exec(text)?.[1];
    if (!version) return null;
    return {
      packageManager: 'composer',
      role: (await ctx.exists(join(dir, 'routes', 'api.php'))) ? 'api' : 'fullstack',
      port: 8000,
      portFixed: false,
      warnings:
        version === '13'
          ? []
          : [`uses Laravel ${version}. joinends is tested with Laravel 13, so check what "joinends add" installs.`],
    };
  },
  adopt: async (ctx) => [addAnchor(ctx)],

  asApi: {
    baseUrl: async ({ app }) => `http://localhost:${app.port ?? 8000}/api`,
    async missing(ctx) {
      // An app without API routes, or one created with --no-install. A folder that is not there yet is a dry run.
      const ready =
        !(await ctx.exists(join(ctx.appDir, 'artisan'))) || (await ctx.exists(join(ctx.appDir, 'routes', 'api.php')));
      return ready
        ? null
        : `${ctx.app.id} has no API routes yet. Run "php artisan install:api" in ${ctx.app.path === '.' ? 'the project folder' : `${ctx.app.path}/`}, then "joinends connect".`;
    },
    async accept(ctx, origins) {
      const at = (path: string): string => join(ctx.appDir, ...path.split('/'));
      const route = "Route::get('/connection-check', fn () => ['status' => 'ok']);";
      return [
        ...((await ctx.exists(at('config/cors.php')))
          ? []
          : [
              {
                kind: 'run' as const,
                bin: 'php',
                args: ['artisan', 'config:publish', 'cors', '--no-interaction'],
                cwd: ctx.appDir,
                touches: [at('config')],
                creates: [at('config/cors.php')],
                expect: 'adds config/cors.php',
              },
            ]),
        {
          kind: 'patch',
          path: at('config/cors.php'),
          label: `let ${origins.join(' and ')} call it`,
          apply: (current) => allowOrigins(current, origins),
        },
        addAnchor(ctx, 'routes/api.php'),
        {
          kind: 'patch',
          path: at('routes/api.php'),
          label: route,
          apply: (current) => insertAtAnchor(current, ROUTE_ANCHOR, route),
        },
        originsInEnv(at('.env.example'), origins),
      ];
    },
  },
  nativeSkills: {
    'laravel-boost': {
      add: async (ctx) => [
        ...(await addComposerPackages(ctx, { runtime: [], dev: ['laravel/boost:^2.11'] })),
        boost(ctx, ['boost:install', '--guidelines', '--skills', '--mcp']),
      ],
      // "boost:update" refuses unless the AI tools were picked by hand. Installing again also refreshes everything.
      update: async (ctx) => [boost(ctx, ['boost:install', '--guidelines', '--skills', '--mcp'])],
    },
  },
  templateData: async () => ({}),
  generators: laravelGenerators,
};
