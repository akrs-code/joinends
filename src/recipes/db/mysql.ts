import { DOTENV } from '../../adapters/rails/index.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { goSql, openSql } from './go.js';
import { springHooks, springJpa } from './java.js';
import { drizzle, MYSQL_ENV, testAddress } from './node.js';
import { alembic, djangoUrl } from './python.js';
import { switchDatabase } from './rails.js';

// Not "localhost": MySQL clients read that as a socket file, which a server in Docker does not have.
const URL = 'mysql://USER:PASSWORD@127.0.0.1:3306/DATABASE';
const SQLALCHEMY_URL = 'mysql+pymysql://USER:PASSWORD@127.0.0.1:3306/DATABASE';

export const mysql: RecipeInput = {
  id: 'db:mysql',
  version: '1.0.0',
  kind: 'database',
  title: 'MySQL',
  implementations: [
    ...drizzle('mysql'),
    goSql('mysql'),
    springJpa('mysql'),
    {
      id: 'nestjs-typeorm-mysql',
      target: { ecosystem: 'js', frameworks: ['nestjs'] },
      packages: { runtime: ['@nestjs/typeorm@^12', '@nestjs/config@^12', 'typeorm@^1', 'mysql2@^3'] },
      files: [{ template: 'db/nest-database.module.ts.ejs', to: 'src/database/database.module.ts' }],
      env: [MYSQL_ENV],
      patches: [
        {
          type: 'nest-module',
          file: 'src/app.module.ts',
          array: 'imports',
          symbol: 'DatabaseModule',
          from: './database/database.module',
        },
      ],
      options: { orm: 'typeorm', dialect: 'mysql' },
      nextSteps: [
        'Copy DATABASE_URL into .env and fill it in. Tables are not created automatically; use TypeORM migrations.',
      ],
      docsUrl: 'https://docs.nestjs.com/techniques/database',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'laravel-eloquent-mysql',
      target: { ecosystem: 'php', frameworks: ['laravel'] },
      requires: ['pdo_mysql'],
      env: [
        { key: 'DB_CONNECTION', placeholder: 'mysql' },
        { key: 'DB_HOST', placeholder: '127.0.0.1' },
        { key: 'DB_PORT', placeholder: '3306' },
        { key: 'DB_DATABASE', placeholder: 'laravel' },
        { key: 'DB_USERNAME', placeholder: 'root' },
        { key: 'DB_PASSWORD', secret: true },
      ],
      options: { orm: 'eloquent', dialect: 'mysql' },
      nextSteps: ['Copy the DB_ keys into .env, fill them in, then run "php artisan migrate".'],
      docsUrl: 'https://laravel.com/docs/13.x/database#configuration',
      verifiedOn: '2026-12-25',
    },
    {
      // The database gem comes from Rails' own db:system:change, see the hook.
      id: 'rails-active-record-mysql',
      target: { ecosystem: 'ruby', frameworks: ['rails'] },
      packages: { dev: [DOTENV] },
      env: [
        { key: 'DB_HOST', placeholder: '127.0.0.1' },
        { key: 'DB_PORT', placeholder: '3306' },
        { key: 'DB_USERNAME', placeholder: 'root' },
        { key: 'DB_PASSWORD', secret: true },
      ],
      options: { orm: 'active-record', dialect: 'mysql' },
      nextSteps: ['Copy the DB_ keys into .env, fill them in, then run "ruby bin/rails db:prepare".'],
      docsUrl: 'https://guides.rubyonrails.org/configuring.html#configuring-a-mysql-or-mariadb-database',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'django-orm-mysql',
      target: { ecosystem: 'python', frameworks: ['django'] },
      packages: { runtime: ['mysqlclient>=2.3,<3', 'django-environ>=0.14,<1'] },
      installHint:
        'mysqlclient needs the MySQL client library. On Debian or Ubuntu, install default-libmysqlclient-dev and pkg-config; on macOS, run "brew install mysql-client pkgconf".',
      env: [{ key: 'DATABASE_URL', placeholder: URL, secret: true }],
      options: { orm: 'django', dialect: 'mysql', url: URL },
      nextSteps: ['Copy DATABASE_URL into .env, then run "uv run python manage.py migrate".'],
      docsUrl: 'https://docs.djangoproject.com/en/6.1/ref/databases/#mysql-notes',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'fastapi-sqlalchemy-mysql',
      target: { ecosystem: 'python', frameworks: ['fastapi'] },
      packages: { runtime: ['sqlalchemy>=2,<3', 'alembic>=1.20,<2', 'pymysql[rsa]>=1.1,<2', 'python-dotenv>=1,<2'] },
      files: [{ template: 'fastapi/db-sql.py.ejs', to: 'app/db.py' }],
      env: [{ key: 'DATABASE_URL', placeholder: SQLALCHEMY_URL, secret: true }],
      options: { orm: 'sqlalchemy', dialect: 'mysql', url: SQLALCHEMY_URL },
      nextSteps: [
        'Copy DATABASE_URL into .env. Create tables with Alembic: "uv run alembic revision --autogenerate -m first", then "uv run alembic upgrade head".',
      ],
      docsUrl: 'https://docs.sqlalchemy.org/en/20/dialects/mysql.html',
      verifiedOn: '2026-12-25',
    },
  ],
  hooks: {
    ...testAddress('mysql'),
    'go-sql-mysql': openSql,
    ...springHooks.mysql,
    'rails-active-record-mysql': switchDatabase(
      'mysql',
      'mysql2',
      'The mysql2 gem needs the MySQL client library. On Debian or Ubuntu, install default-libmysqlclient-dev; on macOS, run "brew install mysql-client"; on Windows, run "ridk exec pacman -S mingw-w64-ucrt-x86_64-libmariadbclient".',
    ),
    'django-orm-mysql': djangoUrl,
    'fastapi-sqlalchemy-mysql': alembic,
  },
};
