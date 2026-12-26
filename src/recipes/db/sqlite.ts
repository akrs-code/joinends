import type { RecipeInput } from '../../core/contracts/recipe.js';
import { goSql, openSql } from './go.js';
import { springHooks, springJpa } from './java.js';
import { drizzle, testAddress } from './node.js';
import { alembic, djangoUrl } from './python.js';

export const sqlite: RecipeInput = {
  id: 'db:sqlite',
  version: '1.0.0',
  kind: 'database',
  title: 'SQLite',
  implementations: [
    ...drizzle('sqlite'),
    goSql('sqlite'),
    springJpa('sqlite'),
    {
      id: 'nestjs-typeorm-sqlite',
      target: { ecosystem: 'js', frameworks: ['nestjs'] },
      packages: {
        runtime: ['@nestjs/typeorm@^12', '@nestjs/config@^12', 'typeorm@^1', 'better-sqlite3@^13'],
        allowBuilds: ['better-sqlite3'],
      },
      files: [{ template: 'db/nest-database.module.ts.ejs', to: 'src/database/database.module.ts' }],
      env: [{ key: 'DATABASE_FILE', placeholder: 'local.db' }],
      patches: [
        {
          type: 'nest-module',
          file: 'src/app.module.ts',
          array: 'imports',
          symbol: 'DatabaseModule',
          from: './database/database.module',
        },
      ],
      options: { orm: 'typeorm', dialect: 'better-sqlite3', dbFile: 'local.db' },
      nextSteps: ['Copy DATABASE_FILE into .env. Tables are not created automatically; use TypeORM migrations.'],
      docsUrl: 'https://docs.nestjs.com/techniques/database',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'laravel-eloquent-sqlite',
      target: { ecosystem: 'php', frameworks: ['laravel'] },
      requires: ['pdo_sqlite'],
      env: [{ key: 'DB_CONNECTION', placeholder: 'sqlite' }],
      options: { orm: 'eloquent', dialect: 'sqlite' },
      nextSteps: [
        'Laravel uses database/database.sqlite by default. Run "php artisan migrate" when you add migrations.',
      ],
      docsUrl: 'https://laravel.com/docs/13.x/database#sqlite-configuration',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'rails-active-record-sqlite',
      target: { ecosystem: 'ruby', frameworks: ['rails'] },
      options: { orm: 'active-record', dialect: 'sqlite' },
      nextSteps: ['Rails keeps its SQLite files in storage/. Run "ruby bin/rails db:prepare" to create them.'],
      docsUrl: 'https://guides.rubyonrails.org/configuring.html#configuring-an-sqlite3-database',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'django-orm-sqlite',
      target: { ecosystem: 'python', frameworks: ['django'] },
      packages: { runtime: ['django-environ>=0.14,<1'] },
      env: [{ key: 'DATABASE_URL', placeholder: 'sqlite:///db.sqlite3' }],
      options: { orm: 'django', dialect: 'sqlite', url: 'sqlite:///db.sqlite3' },
      nextSteps: ['Copy DATABASE_URL into .env, then run "uv run python manage.py migrate".'],
      docsUrl: 'https://docs.djangoproject.com/en/6.1/ref/databases/#sqlite-notes',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'fastapi-sqlalchemy-sqlite',
      target: { ecosystem: 'python', frameworks: ['fastapi'] },
      packages: { runtime: ['sqlalchemy>=2,<3', 'alembic>=1.20,<2', 'python-dotenv>=1,<2'] },
      files: [{ template: 'fastapi/db-sql.py.ejs', to: 'app/db.py' }],
      env: [{ key: 'DATABASE_URL', placeholder: 'sqlite:///local.db' }],
      options: { orm: 'sqlalchemy', dialect: 'sqlite', url: 'sqlite:///local.db', dbFile: 'local.db' },
      nextSteps: [
        'Copy DATABASE_URL into .env. Create tables with Alembic: "uv run alembic revision --autogenerate -m first", then "uv run alembic upgrade head".',
      ],
      docsUrl: 'https://docs.sqlalchemy.org/en/20/dialects/sqlite.html',
      verifiedOn: '2026-12-25',
    },
  ],
  hooks: {
    ...testAddress('sqlite'),
    'go-sql-sqlite': openSql,
    ...springHooks.sqlite,
    'django-orm-sqlite': djangoUrl,
    'fastapi-sqlalchemy-sqlite': alembic,
  },
};
