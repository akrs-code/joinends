import { join } from 'node:path';
import { DOTENV } from '../../adapters/rails/index.js';
import type { PatchResult } from '../../core/contracts/operations.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { goMongo, openMongo } from './go.js';
import { springHooks, springMongo } from './java.js';
import { mongoose } from './node.js';
import { djangoMongo } from './python.js';

const URL = 'mongodb://localhost:27017/app';
const SERVER = 'mongodb://localhost:27017';

export function laravelConnection(source: string): PatchResult {
  if (/^\s*'mongodb' => \[/m.test(source)) return { status: 'already-applied' };
  const code = `        'mongodb' => [\n            'driver' => 'mongodb',\n            'dsn' => env('DB_URI', '${SERVER}'),\n            'database' => env('DB_DATABASE', 'app'),\n        ],\n`;
  const start = "    'connections' => [\n";
  if (!source.includes(start))
    return {
      status: 'cannot-apply',
      reason: 'config/database.php looks different than expected',
      manualStep: `Add this to "connections":\n${code.trimEnd()}`,
    };
  return { status: 'changed', content: source.replace(start, () => `${start}\n${code}`) };
}

export const mongodb: RecipeInput = {
  id: 'db:mongodb',
  version: '1.0.0',
  kind: 'database',
  title: 'MongoDB',
  implementations: [
    ...mongoose(URL),
    goMongo(URL),
    springMongo(URL),
    {
      id: 'nestjs-mongoose',
      target: { ecosystem: 'js', frameworks: ['nestjs'] },
      packages: { runtime: ['@nestjs/mongoose@^12', '@nestjs/config@^12', 'mongoose@^9'] },
      files: [{ template: 'db/nest-mongoose.module.ts.ejs', to: 'src/database/database.module.ts' }],
      env: [{ key: 'MONGODB_URI', placeholder: URL, secret: true }],
      patches: [
        {
          type: 'nest-module',
          file: 'src/app.module.ts',
          array: 'imports',
          symbol: 'DatabaseModule',
          from: './database/database.module',
        },
      ],
      options: { orm: 'mongoose', dialect: 'mongodb' },
      nextSteps: ['Copy MONGODB_URI into .env and fill it in.'],
      docsUrl: 'https://docs.nestjs.com/techniques/mongodb',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'laravel-mongodb',
      target: { ecosystem: 'php', frameworks: ['laravel'] },
      requires: ['mongodb'],
      installHint:
        'The MongoDB packages need a recent version of the PHP extension "mongodb" (2.5 or newer). See https://www.php.net/manual/en/mongodb.installation.php',
      packages: { runtime: ['mongodb/laravel-mongodb:^5.13'] },
      env: [
        { key: 'DB_CONNECTION', placeholder: 'mongodb' },
        { key: 'DB_URI', placeholder: SERVER, secret: true },
        { key: 'DB_DATABASE', placeholder: 'app' },
        // Laravel's defaults for these need an SQL database.
        { key: 'SESSION_DRIVER', placeholder: 'file' },
        { key: 'CACHE_STORE', placeholder: 'file' },
        { key: 'QUEUE_CONNECTION', placeholder: 'sync' },
      ],
      options: { orm: 'laravel-mongodb', dialect: 'mongodb' },
      nextSteps: [
        'Copy the DB_, SESSION_DRIVER, CACHE_STORE and QUEUE_CONNECTION keys into .env. In app/Models/User.php, extend MongoDB\\Laravel\\Auth\\User.',
      ],
      docsUrl: 'https://www.mongodb.com/docs/drivers/php/laravel-mongodb/current/quick-start/configure-mongodb/',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'rails-mongoid',
      target: { ecosystem: 'ruby', frameworks: ['rails'] },
      packages: { runtime: ['mongoid:~> 9.1'], dev: [DOTENV] },
      files: [
        { template: 'rails/mongoid.yml.ejs', to: 'config/mongoid.yml' },
        { template: 'rails/mongoid.rb.ejs', to: 'config/initializers/mongoid.rb' },
      ],
      env: [{ key: 'MONGODB_URI', placeholder: URL, secret: true }],
      options: { orm: 'mongoid', dialect: 'mongodb' },
      nextSteps: [
        'Copy MONGODB_URI into .env. Models you generate from now on use Mongoid. Active Record stays with SQLite, because Rails uses it for its own cache and job queue.',
      ],
      docsUrl: 'https://www.mongodb.com/docs/mongoid/current/configuration/',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'django-mongodb-backend',
      target: { ecosystem: 'python', frameworks: ['django'] },
      packages: { runtime: ['django-mongodb-backend>=6.1,<6.2', 'django-environ>=0.14,<1'] },
      files: [
        { template: 'django/mongo-apps.py.ejs', to: 'config/apps.py' },
        { template: 'django/empty.py.ejs', to: 'mongo_migrations/__init__.py' },
        { template: 'django/empty.py.ejs', to: 'mongo_migrations/admin/__init__.py' },
        { template: 'django/empty.py.ejs', to: 'mongo_migrations/auth/__init__.py' },
        { template: 'django/empty.py.ejs', to: 'mongo_migrations/contenttypes/__init__.py' },
      ],
      env: [
        { key: 'MONGODB_URI', placeholder: SERVER, secret: true },
        { key: 'MONGODB_DATABASE', placeholder: 'app' },
      ],
      options: { orm: 'django-mongodb', dialect: 'mongodb', url: SERVER },
      nextSteps: [
        'Copy the MONGODB_ keys into .env. Then run "uv run python manage.py makemigrations admin auth contenttypes" once, and "uv run python manage.py migrate".',
      ],
      docsUrl: 'https://django-mongodb-backend.readthedocs.io/en/latest/intro/configure/',
      verifiedOn: '2026-12-25',
    },
    {
      id: 'fastapi-pymongo',
      target: { ecosystem: 'python', frameworks: ['fastapi'] },
      packages: { runtime: ['pymongo>=4.20,<5', 'python-dotenv>=1,<2'] },
      files: [{ template: 'fastapi/db-mongo.py.ejs', to: 'app/db.py' }],
      env: [{ key: 'MONGODB_URI', placeholder: URL, secret: true }],
      options: { orm: 'pymongo', dialect: 'mongodb', url: URL },
      nextSteps: ['Copy MONGODB_URI into .env. Import "database" from <%= pkg %>db to use it.'],
      docsUrl: 'https://www.mongodb.com/docs/languages/python/pymongo-driver/current/',
      verifiedOn: '2026-12-25',
    },
  ],
  hooks: {
    'go-mongo-driver': openMongo,
    ...springHooks.mongodb,
    'laravel-mongodb': async (ctx) => [
      {
        kind: 'patch',
        path: join(ctx.appDir, 'config', 'database.php'),
        label: 'add the mongodb connection',
        apply: laravelConnection,
      },
    ],
    'django-mongodb-backend': djangoMongo,
  },
};
