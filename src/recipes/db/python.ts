import { join, posix } from 'node:path';
import { configDir, configFile, readEnvFile, setDatabase } from '../../adapters/django/index.js';
import type { AppContext } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { addImport, addToList } from '../../core/patch/python.js';
import { applyAll, edited } from '../../core/patch/result.js';

/** Points Django at DATABASE_URL. */
export const djangoUrl = async (ctx: AppContext, url: string): Promise<Operation[]> => [
  {
    kind: 'patch',
    path: await configFile(ctx, 'settings.py'),
    label: 'read the database from DATABASE_URL',
    apply: (current) =>
      applyAll(current, [readEnvFile, (s) => setDatabase(s, `env.db("DATABASE_URL", default="${url}")`)]),
  },
];

/** The settings from MongoDB's own project template for Django. */
export function mongoSettings(source: string, config: string, url: string): PatchResult {
  const value = `{\n        "ENGINE": "django_mongodb_backend",\n        "HOST": os.environ.get("MONGODB_URI", "${url}"),\n        "NAME": os.environ.get("MONGODB_DATABASE", "app"),\n    }`;
  return applyAll(source, [
    readEnvFile,
    (s) => setDatabase(s, value),
    (s) => edited(s, addImport(s, 'os')),
    (s) =>
      edited(
        s,
        ['Admin', 'Auth', 'ContentTypes'].reduce(
          (t, n) => t.replace(`"django.contrib.${n.toLowerCase()}",`, `"${config}.apps.Mongo${n}Config",`),
          s,
        ),
      ),
    (s) => addToList(s, 'INSTALLED_APPS', '"django_mongodb_backend"'),
    (s) =>
      s.includes('MIGRATION_MODULES')
        ? { status: 'already-applied' }
        : {
            status: 'changed',
            content: `${s.trimEnd()}\n\n\n# MongoDB\nDEFAULT_AUTO_FIELD = "django_mongodb_backend.fields.ObjectIdAutoField"\nDATABASE_ROUTERS = ["django_mongodb_backend.routers.MongoRouter"]\nMIGRATION_MODULES = {\n    "admin": "mongo_migrations.admin",\n    "auth": "mongo_migrations.auth",\n    "contenttypes": "mongo_migrations.contenttypes",\n}\n`,
          },
  ]);
}
export const djangoMongo = async (ctx: AppContext, url: string): Promise<Operation[]> => {
  const config = (await configDir(ctx, ctx.appDir)).replaceAll('/', '.');
  return [
    {
      kind: 'patch',
      path: await configFile(ctx, 'settings.py'),
      label: 'use MongoDB',
      apply: (current) => mongoSettings(current, config, url),
    },
  ];
};

/** Alembic is SQLAlchemy's migration tool. `alembic init` writes its files; two lines connect them to the app. */
export function connectAlembic(source: string, pkg: string): PatchResult {
  if (source.includes('target_metadata = Base.metadata')) return { status: 'already-applied' };
  if (!source.includes('\ntarget_metadata = None') || !source.includes('\nconfig = context.config\n')) {
    return {
      status: 'cannot-apply',
      reason: 'env.py looks different than expected',
      manualStep: `Import DATABASE_URL and Base from ${pkg}db, set "sqlalchemy.url", and set target_metadata to Base.metadata.`,
    };
  }
  const top = pkg.replace('.', '');
  const load = top
    ? `# Import every file of the app, so that Alembic sees all tables.\nfor module in pkgutil.walk_packages(${top}.__path__, "${top}."):\n    importlib.import_module(module.name)\n\ntarget_metadata = Base.metadata`
    : 'import main  # noqa: E402, F401  loads the files that define tables\n\ntarget_metadata = Base.metadata';
  let next = source
    .replace(
      '\nconfig = context.config\n',
      () => '\nconfig = context.config\nconfig.set_main_option("sqlalchemy.url", DATABASE_URL.replace("%", "%%"))\n',
    )
    .replace('\ntarget_metadata = None', () => `\n${load}`);
  next = addImport(addImport(next, `${pkg}db`, 'Base'), `${pkg}db`, 'DATABASE_URL');
  if (top) next = addImport(addImport(addImport(next, 'importlib'), 'pkgutil'), top);
  return { status: 'changed', content: next };
}
export const alembic = async (ctx: AppContext): Promise<Operation[]> => {
  const at = (path: string): string => join(ctx.appDir, ...path.split('/'));
  if (await ctx.exists(at('alembic.ini'))) return [];
  const pkg = (await ctx.exists(at('main.py'))) && !(await ctx.exists(at('app/main.py'))) ? '' : 'app.';
  return [
    {
      kind: 'run',
      bin: 'uv',
      args: ['run', 'alembic', 'init', 'migrations'],
      cwd: ctx.appDir,
      touches: [at('alembic.ini'), at('migrations')],
      installs: true,
      expect: 'alembic.ini and migrations/',
      creates: [at('alembic.ini'), at(posix.join('migrations', 'env.py'))],
    },
    {
      kind: 'patch',
      path: at('migrations/env.py'),
      label: 'use the database and tables of the app',
      apply: (current) => connectAlembic(current, pkg),
    },
  ];
};
