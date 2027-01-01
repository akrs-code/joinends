import { join } from 'node:path';
import type { AppContext, PackageRequest, PlanContext, RuntimeRequirement } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';

export function pythonRequirements(): RuntimeRequirement[] {
  // uv downloads a suitable Python by itself, so Python is not a requirement of its own.
  return [
    {
      bin: 'uv',
      versionArgs: ['--version'],
      parseVersion: (out) => /uv (\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null,
      range: '>=0.8',
      installHint: {
        win32: {
          text: 'winget install --id=astral-sh.uv -e',
          url: 'https://docs.astral.sh/uv/getting-started/installation/',
        },
        darwin: { text: 'brew install uv', url: 'https://docs.astral.sh/uv/getting-started/installation/' },
        linux: {
          text: 'Run the install script from the uv website',
          url: 'https://docs.astral.sh/uv/getting-started/installation/',
        },
      },
    },
  ];
}

/** Words of the language, in the lower case that file and variable names have. */
export const PYTHON_WORDS = new Set(
  'and as assert async await break class continue def del elif else except false finally for from global if import in is lambda none nonlocal not or pass raise return true try while with yield'.split(
    ' ',
  ),
);

/** "Django[argon2]>=6,<7" -> "django" */
const bareName = (spec: string): string =>
  (/^[A-Za-z0-9._-]+/.exec(spec)?.[0] ?? spec).toLowerCase().replaceAll('_', '-');

const USED =
  'alembic cloudinary django django-cors-headers django-environ django-mongodb-backend djangorestframework fastapi httpx mysqlclient psycopg pydantic pymongo pymysql pytest python-dotenv sqlalchemy starlette uvicorn'.split(
    ' ',
  );
/** uv refuses to add a package to a project that has the same name. */
export const uvName = (folder: string): string[] =>
  USED.includes(folder.toLowerCase()) ? ['--name', `${folder}-app`] : [];

/** Names of the packages listed in pyproject.toml or requirements.txt. */
export async function pythonPackages(ctx: PlanContext, dir: string): Promise<Map<string, string>> {
  const project = ((await ctx.read(join(dir, 'pyproject.toml'))) ?? '').replace(/^\s*#.*$/gm, '');
  const quoted = [
    ...project.matchAll(/["']([A-Za-z0-9][\w.-]*(?:\[[^\]]*\])?\s*(?:[<>=~!][^"']*)?)["']\s*(?:,|\]|$)/gm),
  ].map((m) => m[1] ?? '');
  const listed = ((await ctx.read(join(dir, 'requirements.txt'))) ?? '')
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trim());
  return new Map([...quoted, ...listed].filter((s) => /^[A-Za-z0-9]/.test(s)).map((s) => [bareName(s), s]));
}

export async function addUvPackages(ctx: AppContext, req: PackageRequest): Promise<Operation[]> {
  const present = await pythonPackages(ctx, ctx.appDir);
  const add = (specs: string[], dev: boolean): Operation[] => {
    const missing = specs.filter((s) => !present.has(bareName(s)));
    if (missing.length === 0) return [];
    return [
      {
        kind: 'run',
        bin: 'uv',
        args: ['add', ...(dev ? ['--dev'] : []), ...missing],
        cwd: ctx.appDir,
        touches: ['pyproject.toml', 'uv.lock'].map((f) => join(ctx.appDir, f)),
        installs: true,
      },
    ];
  };
  return [...add(req.runtime, false), ...add(req.dev, true)];
}

export async function pythonDependencies(ctx: AppContext): Promise<{ installed: boolean; install: string }> {
  return { installed: await ctx.exists(join(ctx.appDir, '.venv')), install: 'uv sync' };
}

/** What `joinends adopt` says about a Python app that uv does not manage yet. */
export async function uvWarnings(ctx: PlanContext, dir: string): Promise<string[]> {
  if (await ctx.exists(join(dir, 'pyproject.toml'))) return [];
  return [
    'is not managed by uv, which joinends uses for Python. In its folder, run "uv init --bare" and "uv add -r requirements.txt" first.',
  ];
}

export const PYTHON_IGNORES = [
  '__pycache__/',
  '*.py[cod]',
  '.venv/',
  '.pytest_cache/',
  '.env',
  '.env.*',
  '!.env.example',
  '.DS_Store',
];
