import { DOTENV } from '../../adapters/rails/index.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { goSql, openSql } from './go.js';
import { springHooks, springJpa } from './java.js';
import { drizzle, testAddress } from './node.js';
import { alembic, djangoUrl } from './python.js';
import { switchDatabase } from './rails.js';

const DJANGO_URL = 'postgresql://USER:PASSWORD@localhost:5432/DATABASE';
const SQLALCHEMY_URL = 'postgresql+psycopg://USER:PASSWORD@localhost:5432/DATABASE';

export const postgres: RecipeInput = {
  id: 'db:postgres',
  version: '1.0.0',
  kind: 'database',
  title: 'PostgreSQL',
  implementations: [
    ...drizzle('postgresql'),
    goSql('postgres'),
    springJpa('postgres'),
    {
      id: 'nestjs-typeorm-postgres',
      target: { ecosystem: 'js', frameworks: ['nestjs'] },
      packages: { runtime: ['@nestjs/typeorm@^12', '@nestjs/config@^12', 'typeorm@^1', 'pg@^8'] },
      files: [{ template: 'db/nest-database.module.ts.ejs', to: 'src/database/database.module.ts' }],
      env: [{ key: 'DATABASE_URL', placeholder: 'postgresql://USER:PASSWORD@localhost:5432/DATABASE', secret: true }],
      patches: [
        {
          type: 'nest-module',
          file: 'src/app.module.ts',
          array: 'imports',
          symbol: 'DatabaseModule',
          from: './database/database.module',
        },
      ],
      options: { orm: 'typeorm', dialect: 'postgres' },
      nextSteps: [
        'Copy DATABASE_URL into .env and fill it in. Tables are not created automatically; use TypeORM migrations.',
      ],
      docsUrl: 'https://docs.nestjs.com/techniques/database',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'laravel-eloquent-postgres',
      target: { ecosystem: 'php', frameworks: ['laravel'] },
      requires: ['pdo_pgsql'],
      env: [
        { key: 'DB_CONNECTION', placeholder: 'pgsql' },
        { key: 'DB_HOST', placeholder: '127.0.0.1' },
        { key: 'DB_PORT', placeholder: '5432' },
        { key: 'DB_DATABASE', placeholder: 'laravel' },
        { key: 'DB_USERNAME', placeholder: 'postgres' },
        { key: 'DB_PASSWORD', secret: true },
      ],
      options: { orm: 'eloquent', dialect: 'pgsql' },
      nextSteps: ['Copy the DB_ keys into .env, fill them in, then run "php artisan migrate".'],
      docsUrl: 'https://laravel.com/docs/13.x/database#configuration',
      verifiedOn: '2026-12-25',
    },
    {
      // The database gem comes from Rails' own db:system:change, see the hook.
      id: 'rails-active-record-postgres',
      target: { ecosystem: 'ruby', frameworks: ['rails'] },
      packages: { dev: [DOTENV] },
      env: [
        { key: 'DB_HOST', placeholder: '127.0.0.1' },
        { key: 'DB_PORT', placeholder: '5432' },
        { key: 'DB_USERNAME', placeholder: 'postgres' },
        { key: 'DB_PASSWORD', secret: true },
      ],
      options: { orm: 'active-record', dialect: 'postgresql' },
      nextSteps: ['Copy the DB_ keys into .env, fill them in, then run "ruby bin/rails db:prepare".'],
      docsUrl: 'https://guides.rubyonrails.org/configuring.html#configuring-a-postgresql-database',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'django-orm-postgres',
      target: { ecosystem: 'python', frameworks: ['django'] },
      packages: { runtime: ['psycopg[binary]>=3.3,<4', 'django-environ>=0.14,<1'] },
      env: [{ key: 'DATABASE_URL', placeholder: DJANGO_URL, secret: true }],
      options: { orm: 'django', dialect: 'postgres', url: DJANGO_URL },
      nextSteps: ['Copy DATABASE_URL into .env, then run "uv run python manage.py migrate".'],
      docsUrl: 'https://docs.djangoproject.com/en/6.1/ref/databases/#postgresql-notes',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'fastapi-sqlalchemy-postgres',
      target: { ecosystem: 'python', frameworks: ['fastapi'] },
      packages: { runtime: ['sqlalchemy>=2,<3', 'alembic>=1.20,<2', 'psycopg[binary]>=3.3,<4', 'python-dotenv>=1,<2'] },
      files: [{ template: 'fastapi/db-sql.py.ejs', to: 'app/db.py' }],
      env: [{ key: 'DATABASE_URL', placeholder: SQLALCHEMY_URL, secret: true }],
      options: { orm: 'sqlalchemy', dialect: 'postgres', url: SQLALCHEMY_URL },
      nextSteps: [
        'Copy DATABASE_URL into .env. Create tables with Alembic: "uv run alembic revision --autogenerate -m first", then "uv run alembic upgrade head".',
      ],
      docsUrl: 'https://docs.sqlalchemy.org/en/20/dialects/postgresql.html',
      verifiedOn: '2026-12-25',
    },
  ],
  hooks: {
    ...testAddress('postgresql'),
    'go-sql-postgres': openSql,
    ...springHooks.postgres,
    'rails-active-record-postgres': switchDatabase(
      'postgresql',
      'postgresql',
      'The pg gem needs the PostgreSQL client library. On Debian or Ubuntu, install libpq-dev; on macOS, run "brew install libpq".',
    ),
    'django-orm-postgres': djangoUrl,
    'fastapi-sqlalchemy-postgres': alembic,
  },
};
