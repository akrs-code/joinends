import { basename, dirname, join, posix } from 'node:path';
import type { AppContext, FrameworkAdapter } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { ensureLines } from '../../core/patch/lines.js';
import { addOrigins, originsInEnv } from '../../core/patch/origins.js';
import { addImport, addToList, findBracketed } from '../../core/patch/python.js';
import { applyAll, edited } from '../../core/patch/result.js';
import { djangoCi } from '../_shared/ci.js';
import {
  addUvPackages,
  PYTHON_IGNORES,
  pythonDependencies,
  pythonPackages,
  pythonRequirements,
  uvName,
  uvWarnings,
} from '../_shared/python.js';
import { djangoGenerators } from './generators.js';

const DJANGO = 'django>=6.1,<7';

/** Folder with settings.py and urls.py, as named in manage.py. New apps call it "config". */
export async function configDir(ctx: Pick<AppContext, 'read'>, appDir: string): Promise<string> {
  const manage = (await ctx.read(join(appDir, 'manage.py'))) ?? '';
  return (/DJANGO_SETTINGS_MODULE["'],\s*["']([\w.]+)\.settings/.exec(manage)?.[1] ?? 'config').replaceAll('.', '/');
}
export const configFile = async (ctx: AppContext, file: string): Promise<string> =>
  join(ctx.appDir, ...(await configDir(ctx, ctx.appDir)).split('/'), file);

/** Reads settings from .env, which Django does not do by itself. */
export function readEnvFile(source: string): PatchResult {
  if (/\bread_env\(|load_dotenv\(/.test(source)) return { status: 'already-applied' };
  const base = /^BASE_DIR = .*$/m.exec(source);
  if (!base)
    return {
      status: 'cannot-apply',
      reason: 'BASE_DIR was not found',
      manualStep: 'Load the .env file: import environ, then call environ.Env.read_env() with its path.',
    };
  const loaded = source.replace(
    base[0],
    () =>
      `${base[0]}\n\n# Values in .env become environment variables. Real environment variables win.\nenv = environ.Env()\nenviron.Env.read_env(BASE_DIR / ".env")`,
  );
  const withKey = loaded
    .replace(
      /^SECRET_KEY = (["'].*["'])$/m,
      (_all, key: string) => `SECRET_KEY = env("DJANGO_SECRET_KEY", default="") or ${key}`,
    )
    .replace(
      /^DEBUG = True$/m,
      `DEBUG = True

# The key written above is in git, so it is only good enough for development.
if not DEBUG and not env("DJANGO_SECRET_KEY", default=""):
    raise RuntimeError("Set DJANGO_SECRET_KEY to a long random value.")`,
    );
  return { status: 'changed', content: addImport(withKey, 'environ') };
}

/** Replaces the SQLite settings that `startproject` writes. Settings somebody changed are left alone. */
export function setDatabase(source: string, value: string): PatchResult {
  const at = findBracketed(source, 'DATABASES', '{');
  const current = at ? source.slice(at.start, at.end + 1) : '';
  const wanted = `{\n    "default": ${value},\n}`;
  if (current === wanted) return { status: 'already-applied' };
  if (
    !at ||
    !/django\.db\.backends\.sqlite3["'],\s*["']NAME["']: BASE_DIR \/ ["']db\.sqlite3["'],?\s*\}\s*,?\s*\}$/.test(
      current,
    )
  ) {
    return {
      status: 'cannot-apply',
      reason: 'DATABASES was already changed',
      manualStep: `Set DATABASES to:\n${wanted}`,
    };
  }
  return { status: 'changed', content: source.slice(0, at.start) + wanted + source.slice(at.end + 1) };
}

export function allowOrigins(source: string, origins: string[]): PatchResult {
  const extended = addOrigins(source, origins);
  if (extended !== null) return edited(source, extended);
  if (/^CORS_\w+\s*=/m.test(source)) {
    return {
      status: 'cannot-apply',
      reason: 'CORS is already set up there',
      manualStep: `Make sure CORS_ALLOWED_ORIGINS includes ${origins.join(' and ')}.`,
    };
  }
  return applyAll(source, [
    (s) => addToList(s, 'INSTALLED_APPS', '"corsheaders"'),
    (s) =>
      addToList(s, 'MIDDLEWARE', '"corsheaders.middleware.CorsMiddleware"', {
        before: '"django.middleware.common.CommonMiddleware"',
      }),
    (s) =>
      edited(
        s,
        addImport(
          `${s.trimEnd()}\n\n\n# Frontends that may call this app\nCORS_ALLOWED_ORIGINS = os.environ.get("CORS_ORIGINS", "${origins.join(',')}").split(",")\n`,
          'os',
        ),
      ),
  ]);
}

export function addRoute(source: string, route: string, imports: { module: string; name: string }[]): PatchResult {
  const added = addToList(source, 'urlpatterns', route);
  return added.status === 'changed'
    ? { ...added, content: imports.reduce((s, i) => addImport(s, i.module, i.name), added.content) }
    : added;
}

export const django: FrameworkAdapter = {
  id: 'django',
  displayName: 'Django',
  ecosystem: 'python',
  sides: ['backend'],
  docsUrl: 'https://docs.djangoproject.com',
  testedWith: { django: '6.1' },
  defaultPort: 8000,
  supportsModular: false, // every Django app is already a folder per feature

  roleFor: ({ hasSeparateFrontend }) => (hasSeparateFrontend ? 'api' : 'fullstack'),
  requirements: pythonRequirements,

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
        args: [
          'add',
          ...(install ? [] : ['--no-sync']),
          DJANGO,
          'djangorestframework>=3.18,<4',
          'django-environ>=0.14,<1',
        ],
        cwd: appDir,
        touches: ['pyproject.toml', 'uv.lock'].map((f) => join(appDir, f)),
      },
      {
        kind: 'run',
        bin: 'uv',
        args: ['tool', 'run', '--python', '>=3.12', '--from', DJANGO, 'django-admin', 'startproject', 'config', '.'],
        cwd: appDir,
        touches: [join(appDir, 'config'), join(appDir, 'manage.py')],
        expect: 'manage.py and config/ with the settings',
        creates: [join(appDir, 'manage.py')],
      },
    ];
  },

  async normalize(ctx) {
    return [
      ensureLines(join(ctx.appDir, '.gitignore'), 'ignore local files and secrets', [
        ...PYTHON_IGNORES,
        'db.sqlite3*',
        '/staticfiles/',
        '/media/',
      ]),
      {
        kind: 'patch',
        path: await configFile(ctx, 'settings.py'),
        label: 'read .env and add Django REST framework',
        apply: (current) => applyAll(current, [readEnvFile, (s) => addToList(s, 'INSTALLED_APPS', '"rest_framework"')]),
      },
      {
        kind: 'env',
        path: join(ctx.appDir, '.env.example'),
        heading: 'Django',
        replaceExisting: false,
        entries: [
          {
            key: 'DJANGO_SECRET_KEY',
            placeholder: '',
            comment: 'Can stay empty during development. Needs a long random value in production',
          },
        ],
      },
    ];
  },

  addPackages: addUvPackages,
  dev: ({ app }) => ({
    bin: 'uv',
    args: ['run', 'python', 'manage.py', 'runserver', String(app.port ?? 8000)],
    env: { PYTHONUNBUFFERED: '1' },
  }),
  dependencies: pythonDependencies,

  ci: djangoCi,
  async detect(ctx, dir) {
    if (!(await ctx.exists(join(dir, 'manage.py')))) return null;
    const packages = await pythonPackages(ctx, dir);
    const spec = packages.get('django');
    if (spec === undefined) return null;
    const version = /\d+/.exec(spec)?.[0];
    return {
      packageManager: 'uv',
      role: packages.has('djangorestframework') ? 'api' : 'fullstack',
      port: 8000,
      portFixed: false,
      warnings: [
        ...(await uvWarnings(ctx, dir)),
        ...(version && version !== '6'
          ? [`uses Django ${version}. joinends is tested with Django 6, so check what "joinends add" installs.`]
          : []),
        ...(packages.has('djangorestframework')
          ? []
          : [
              'does not use Django REST framework, which "joinends generate" builds on. Run "uv add djangorestframework" there and add "rest_framework" to INSTALLED_APPS.',
            ]),
      ],
    };
  },

  asApi: {
    baseUrl: async ({ app }) => `http://localhost:${app.port ?? 8000}`,
    async accept(ctx, origins): Promise<Operation[]> {
      return [
        ...(await addUvPackages(ctx, { runtime: ['django-cors-headers>=4.9,<5'], dev: [] })),
        {
          kind: 'patch',
          path: await configFile(ctx, 'settings.py'),
          label: `let ${origins.join(' and ')} call it`,
          apply: (current) => allowOrigins(current, origins),
        },
        {
          kind: 'patch',
          path: await configFile(ctx, 'urls.py'),
          label: 'add /connection-check',
          apply: (current) =>
            addRoute(current, 'path("connection-check", lambda request: JsonResponse({"status": "ok"}))', [
              { module: 'django.http', name: 'JsonResponse' },
            ]),
        },
        originsInEnv(join(ctx.appDir, '.env.example'), origins),
      ];
    },
  },
  // Recipes write "config/..."; an adopted project may use another name.
  mapPath: async (ctx, path) =>
    path.startsWith('config/') ? posix.join(await configDir(ctx, ctx.appDir), path.slice(7)) : path,
  templateData: async (ctx) => ({ config: (await configDir(ctx, ctx.appDir)).replaceAll('/', '.') }),
  generators: djangoGenerators,
};
