import { basename, dirname, join } from 'node:path';
import type { AppContext, FrameworkAdapter, PlanContext } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { ensureLines } from '../../core/patch/lines.js';
import { addOrigins, originsInEnv } from '../../core/patch/origins.js';
import { addImport } from '../../core/patch/python.js';
import { edited } from '../../core/patch/result.js';
import { renderTemplate } from '../../core/template.js';
import { pytestCi } from '../_shared/ci.js';
import {
  addUvPackages,
  PYTHON_IGNORES,
  pythonDependencies,
  pythonPackages,
  pythonRequirements,
  uvName,
  uvWarnings,
} from '../_shared/python.js';
import { fastapiGenerators } from './generators.js';

export const ROUTE_ANCHOR = 'joinends:routes';

export interface FastApiLayout {
  /** File with the FastAPI object, relative to the app. */
  main: string;
  /** Folder for code: "app/", or "" when main.py is at the top. */
  dir: string;
  /** The same as an import prefix: "app." or "". */
  pkg: string;
}
/** Null when a folder has no main.py that creates a FastAPI object. */
async function findLayout(ctx: PlanContext, appDir: string): Promise<FastApiLayout | null> {
  for (const dir of ['app/', '']) {
    if ((await ctx.read(join(appDir, ...`${dir}main.py`.split('/'))))?.includes('FastAPI('))
      return { main: `${dir}main.py`, dir, pkg: dir.replace('/', '.') };
  }
  return null;
}
export const layoutOf = async (ctx: AppContext): Promise<FastApiLayout> =>
  (await findLayout(ctx, ctx.appDir)) ?? { main: 'app/main.py', dir: 'app/', pkg: 'app.' };

export function allowOrigins(source: string, origins: string[]): PatchResult {
  const extended = addOrigins(source, origins);
  if (extended !== null) return edited(source, extended);
  const manualStep = `Add CORSMiddleware with allow_origins that includes ${origins.join(' and ')}.`;
  if (source.includes('CORSMiddleware'))
    return { status: 'cannot-apply', reason: 'CORS is already set up there', manualStep };
  const created = /^(\w+)(?:: \w+)? = FastAPI\((?:[^()]|\([^()]*\))*\)\n/m.exec(source);
  if (!created)
    return { status: 'cannot-apply', reason: 'the line that creates the FastAPI app was not found', manualStep };
  const loads = source.includes('load_dotenv(') ? '' : 'load_dotenv()\n\n';
  const middleware = `${created[1]}.add_middleware(\n    CORSMiddleware,\n    allow_origins=[o.strip() for o in os.environ.get("CORS_ORIGINS", "${origins.join(',')}").split(",")],\n    allow_methods=["*"],\n    allow_headers=["*"],\n)\n`;
  let next = source.replace(created[0], () => `${loads}${created[0]}${middleware}`);
  if (loads) next = addImport(next, 'dotenv', 'load_dotenv');
  next = addImport(addImport(next, 'fastapi.middleware.cors', 'CORSMiddleware'), 'os');
  return { status: 'changed', content: next };
}

function addAnchor(path: string): Operation {
  return {
    kind: 'patch',
    path,
    label: `add the ${ROUTE_ANCHOR} marker for generated routes`,
    apply(current) {
      if (current.includes(ROUTE_ANCHOR)) return { status: 'already-applied' };
      const marker = `# Generated routes are added above this line. ${ROUTE_ANCHOR}\n`;
      const start = /^if __name__ == /m.exec(current);
      return {
        status: 'changed',
        content: start
          ? `${current.slice(0, start.index)}${marker}\n\n${current.slice(start.index)}`
          : `${current.trimEnd()}\n\n\n${marker}`,
      };
    },
  };
}

export const fastapi: FrameworkAdapter = {
  id: 'fastapi',
  displayName: 'FastAPI',
  ecosystem: 'python',
  sides: ['backend'],
  docsUrl: 'https://fastapi.tiangolo.com',
  testedWith: { fastapi: '0.168' },
  defaultPort: 8000,
  supportsModular: true,
  modulesDir: 'app/modules',

  roleFor: () => 'api',
  requirements: pythonRequirements,

  // FastAPI has no project template of its own. uv makes the project; the files follow "Bigger Applications" in its docs.
  async scaffold({ appDir }, { install }) {
    return [
      {
        kind: 'run',
        bin: 'uv',
        args: [
          'init',
          basename(appDir),
          ...uvName(basename(appDir)),
          '--bare',
          '--no-workspace',
          '--vcs',
          'none',
          '--python',
          '>=3.12',
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'pyproject.toml',
        creates: [join(appDir, 'pyproject.toml')],
      },
      {
        kind: 'run',
        bin: 'uv',
        args: ['add', ...(install ? [] : ['--no-sync']), 'fastapi[standard]>=0.168,<0.169', 'python-dotenv>=1,<2'],
        cwd: appDir,
        touches: ['pyproject.toml', 'uv.lock'].map((f) => join(appDir, f)),
      },
      { kind: 'write', path: join(appDir, 'app', '__init__.py'), content: '', ifExists: 'skip' },
      {
        kind: 'write',
        path: join(appDir, 'app', 'main.py'),
        content: await renderTemplate('fastapi/main.py.ejs', { anchor: ROUTE_ANCHOR }),
        ifExists: 'skip',
      },
    ];
  },

  async normalize(ctx) {
    return [ensureLines(join(ctx.appDir, '.gitignore'), 'ignore local files and secrets', PYTHON_IGNORES)];
  },

  addPackages: addUvPackages,
  dev: ({ app }) => ({
    bin: 'uv',
    args: ['run', 'fastapi', 'dev', '--port', String(app.port ?? 8000)],
    env: { PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' },
  }),
  dependencies: pythonDependencies,

  ci: pytestCi,
  async detect(ctx, dir) {
    const spec = (await pythonPackages(ctx, dir)).get('fastapi');
    if (spec === undefined || (await findLayout(ctx, dir)) === null) return null;
    return {
      packageManager: 'uv',
      role: 'api',
      port: 8000,
      portFixed: false,
      warnings: [
        ...(await uvWarnings(ctx, dir)),
        ...(spec.includes('[standard')
          ? []
          : [
              'does not list "fastapi[standard]", which has the "fastapi dev" command. Run "uv add \'fastapi[standard]\'" there.',
            ]),
      ],
    };
  },
  adopt: async (ctx) => [addAnchor(join(ctx.appDir, ...(await layoutOf(ctx)).main.split('/')))],

  asApi: {
    baseUrl: async ({ app }) => `http://localhost:${app.port ?? 8000}`,
    async accept(ctx, origins) {
      const main = join(ctx.appDir, ...(await layoutOf(ctx)).main.split('/'));
      return [
        ...(await addUvPackages(ctx, { runtime: ['python-dotenv>=1,<2'], dev: [] })),
        {
          kind: 'patch',
          path: main,
          label: `let ${origins.join(' and ')} call it`,
          apply: (current) => allowOrigins(current, origins),
        },
        addAnchor(main),
        {
          kind: 'patch',
          path: main,
          label: 'add /connection-check',
          apply(current) {
            if (current.includes('/connection-check')) return { status: 'already-applied' };
            const name = /^(\w+)(?:: \w+)? = FastAPI\(/m.exec(current)?.[1] ?? 'app';
            return insertAtAnchor(
              current,
              ROUTE_ANCHOR,
              `@${name}.get("/connection-check")\ndef connection_check():\n    return {"status": "ok"}`,
              { after: '\n\n' },
            );
          },
        },
        originsInEnv(join(ctx.appDir, '.env.example'), origins),
      ];
    },
  },
  mapPath: async (ctx, path) => (path.startsWith('app/') ? `${(await layoutOf(ctx)).dir}${path.slice(4)}` : path),
  templateData: async (ctx) => ({ pkg: (await layoutOf(ctx)).pkg }),
  generators: fastapiGenerators,
};
