import { basename, join } from 'node:path';
import type { AppContext, FrameworkAdapter, PlanContext } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { ensureLines } from '../../core/patch/lines.js';
import { addOrigins, originsInEnv } from '../../core/patch/origins.js';
import { edited } from '../../core/patch/result.js';
import { renderTemplate } from '../../core/template.js';
import { withDefaultImport } from '../../patchers/ts-morph.js';
import { jsCi } from '../_shared/ci.js';
import {
  addJsPackages,
  detectJs,
  importExtension,
  installOperations,
  joinWorkspace,
  jsDependencies,
  nodeRequirements,
  runScript,
} from '../_shared/js.js';
import { expressGenerators } from './generators.js';

const DEFAULT_PORT = 3001;
export const ROUTE_ANCHOR = 'joinends:routes';
const MARKER = `// Generated routes are added above this line. ${ROUTE_ANCHOR}`;
const CREATED = /^(?:export )?const (\w+)(?:: [\w.]+)? = express\(\);?[ \t]*\n/m;

/** The variable that holds the Express app. */
export const appName = (source: string): string => CREATED.exec(source)?.[1] ?? 'app';

/** The file that creates the Express app, relative to the app. */
async function findMain(ctx: PlanContext, dir: string): Promise<string | null> {
  for (const file of [
    'src/app.ts',
    'src/server.ts',
    'src/index.ts',
    'src/main.ts',
    'app.ts',
    'server.ts',
    'index.ts',
  ]) {
    if (CREATED.test((await ctx.read(join(dir, ...file.split('/')))) ?? '')) return file;
  }
  return null;
}
export const mainOf = async (ctx: AppContext): Promise<string> => (await findMain(ctx, ctx.appDir)) ?? 'src/app.ts';

export function allowOrigins(source: string, origins: string[]): PatchResult {
  const extended = addOrigins(source, origins);
  if (extended !== null) return edited(source, extended);
  const setup = `cors({ origin: (process.env.CORS_ORIGINS ?? '${origins.join(',')}').split(',').map((o) => o.trim()) })`;
  const manualStep = `Allow the frontend to call this app:\napp.use(${setup});`;
  if (/\bcors\(/.test(source)) return { status: 'cannot-apply', reason: 'CORS is already set up there', manualStep };
  const created = CREATED.exec(source);
  if (!created)
    return { status: 'cannot-apply', reason: 'the line that creates the Express app was not found', manualStep };
  return {
    status: 'changed',
    content: withDefaultImport(
      source.replace(created[0], () => `${created[0]}${created[1]}.use(${setup});\n`),
      'cors',
      'cors',
    ),
  };
}

/** Routes must come before the handlers for unknown addresses and errors, and before the app starts. */
export function addAnchor(source: string): PatchResult {
  if (source.includes(ROUTE_ANCHOR)) return { status: 'already-applied' };
  const manualStep = `Put this line after your last route:\n${MARKER}`;
  const name = appName(source);
  const end = new RegExp(
    `^(?:${name}\\.use\\(\\s*(?:\\(\\s*(?:err|error)\\b|\\(\\s*_?req\\b[^)]*\\)[^\\n]*\\{?\\n?[^\\n]*\\b404\\b|\\w*(?:notFound|error)\\w*)|(?:const \\w+ = )?(?:await )?${name}\\.listen\\(|export default |export \\{)`,
    'im',
  ).exec(source);
  if (!end && !CREATED.test(source))
    return { status: 'cannot-apply', reason: 'the line that creates the Express app was not found', manualStep };
  if (!end) return { status: 'changed', content: `${source.trimEnd()}\n\n${MARKER}\n` };
  return { status: 'changed', content: `${source.slice(0, end.index)}${MARKER}\n\n${source.slice(end.index)}` };
}

const anchorIn = (path: string): Operation => ({
  kind: 'patch',
  path,
  label: `add the ${ROUTE_ANCHOR} marker for generated routes`,
  apply: addAnchor,
});

const FILES = [
  'src/app.ts',
  'src/index.ts',
  'src/app.test.ts',
  'tsconfig.json',
  'tsconfig.build.json',
  'vitest.config.ts',
];

export const express: FrameworkAdapter = {
  id: 'express',
  displayName: 'Express',
  ecosystem: 'js',
  sides: ['backend'],
  docsUrl: 'https://expressjs.com',
  testedWith: { express: '5' },
  defaultPort: DEFAULT_PORT,
  supportsModular: true,
  modulesDir: 'src/modules',

  roleFor: () => 'api',
  requirements: (pm) => nodeRequirements(pm, '^22.12 || >=24'),

  // Express's own generator still makes Express 4 apps in CommonJS, so the files come from here.
  async scaffold({ appDir, app }) {
    const name =
      basename(appDir)
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[._-]+/, '') || 'app';
    // npm does not install a package into a project of the same name.
    const data = {
      name: ['express', 'helmet', 'cors'].includes(name) ? `${name}-app` : name,
      port: app.port ?? DEFAULT_PORT,
      anchor: ROUTE_ANCHOR,
    };
    return Promise.all(
      ['package.json', ...FILES].map(
        async (file): Promise<Operation> => ({
          kind: 'write',
          path: join(appDir, ...file.split('/')),
          content: await renderTemplate(`express/${basename(file)}.ejs`, data),
          ifExists: 'skip',
        }),
      ),
    );
  },

  async normalize(ctx) {
    return [
      ...(await joinWorkspace(ctx)),
      ensureLines(join(ctx.appDir, '.gitignore'), 'ignore build output and secrets', [
        'node_modules/',
        'dist/',
        'coverage/',
        '*.log',
        '.env',
        '.env.*',
        '!.env.example',
        '.DS_Store',
      ]),
      ...installOperations(ctx),
    ];
  },

  addPackages: addJsPackages,
  dev: ({ app }) => ({ ...runScript(app.packageManager, 'dev'), env: { PORT: String(app.port ?? DEFAULT_PORT) } }),
  dependencies: jsDependencies,

  ci: jsCi,
  async detect(ctx, dir) {
    const found = await detectJs(ctx, dir, { name: 'express', title: 'Express', major: '5' });
    const main = found && (await findMain(ctx, dir));
    if (!found || !main) return null;
    const starts = await Promise.all(
      [main, 'src/index.ts', 'src/server.ts', 'src/main.ts'].map((f) => ctx.read(join(dir, ...f.split('/')))),
    );
    const code = starts.find((s) => s?.includes('.listen(')) ?? '';
    const port = /\bPORT\b[^\n]*?(\d{4,5})/i.exec(code)?.[1] ?? /\.listen\(\s*(\d{2,5})/.exec(code)?.[1];
    return {
      packageManager: found.packageManager,
      role: 'api',
      port: port ? Number(port) : 3000,
      portFixed: !code.includes('process.env.PORT'),
      warnings: [
        ...found.warnings,
        ...(found.pkg.scripts?.['dev'] ? [] : ['has no "dev" script in package.json, which "joinends dev" needs.']),
      ],
    };
  },
  adopt: async (ctx) => [anchorIn(join(ctx.appDir, ...(await mainOf(ctx)).split('/')))],

  asApi: {
    baseUrl: async ({ app }) => `http://localhost:${app.port ?? DEFAULT_PORT}`,
    async accept(ctx, origins) {
      const main = join(ctx.appDir, ...(await mainOf(ctx)).split('/'));
      return [
        ...(await addJsPackages(ctx, { runtime: ['cors@^2'], dev: ['@types/cors@^2'] })),
        {
          kind: 'patch',
          path: main,
          label: `let ${origins.join(' and ')} call it`,
          apply: (current) => allowOrigins(current, origins),
        },
        anchorIn(main),
        {
          kind: 'patch',
          path: main,
          label: 'add /connection-check',
          apply(current) {
            if (current.includes('/connection-check')) return { status: 'already-applied' };
            return insertAtAnchor(
              current,
              ROUTE_ANCHOR,
              `${appName(current)}.get('/connection-check', (_req, res) => {\n  res.json({ status: 'ok' });\n});`,
              { after: '\n' },
            );
          },
        },
        originsInEnv(join(ctx.appDir, '.env.example'), origins),
      ];
    },
  },
  templateData: async (ctx) => ({ ext: await importExtension(ctx), src: 'src/' }),
  generators: expressGenerators,
};
