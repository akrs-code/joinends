import { join } from 'node:path';
import type { Recipe, RecipeInput } from '../../core/contracts/recipe.js';

type Implementation = RecipeInput['implementations'][number];

/**
 * mysql2 refuses MySQL's default login over a connection without TLS unless this is set.
 * Not "localhost": MySQL clients read that as a socket file, which a server in Docker does not have.
 */
export const MYSQL_ENV = {
  key: 'DATABASE_URL',
  placeholder: 'mysql://USER:PASSWORD@127.0.0.1:3306/DATABASE?allowPublicKeyRetrieval=true',
  comment: 'allowPublicKeyRetrieval is for a database on this computer. For one elsewhere, remove it and use TLS.',
  secret: true,
};

/** The Node.js frameworks whose server code all uses the same database files. NestJS has its own modules for this. */
const FRAMEWORKS = ['nextjs', 'nuxt', 'sveltekit', 'express'];

const DRIVERS = {
  postgresql: {
    file: 'postgres',
    url: 'postgresql://USER:PASSWORD@localhost:5432/DATABASE',
    runtime: ['pg@^8'],
    dev: ['@types/pg@^8'],
    docs: 'postgresql-new',
  },
  mysql: { file: 'mysql', url: MYSQL_ENV.placeholder, runtime: ['mysql2@^3'], dev: [], docs: 'mysql-new' },
  sqlite: { file: 'sqlite', url: 'file:local.db', runtime: ['@libsql/client@^0.18'], dev: [], docs: 'sqlite-new' },
} as const;

/** The database file fails to load without an address, so tests get one that is never used. */
export const testAddress = (dialect: keyof typeof DRIVERS): NonNullable<Recipe['hooks']> => {
  const address = dialect === 'sqlite' ? 'file::memory:' : `${dialect}://localhost/test`;
  return {
    async [`express-drizzle-${DRIVERS[dialect].file}`](ctx) {
      const path = join(ctx.appDir, 'vitest.config.ts');
      if ((await ctx.exists(join(ctx.appDir, 'package.json'))) && !(await ctx.exists(path))) return [];
      const start = "test: { include: ['src/**/*.test.ts']";
      return [
        {
          kind: 'patch',
          path,
          label: 'keep tests away from your database',
          apply(current) {
            if (current.includes('DATABASE_URL')) return { status: 'already-applied' };
            if (!current.includes(start))
              return {
                status: 'cannot-apply',
                reason: 'vitest.config.ts looks different than expected',
                manualStep: `Add this to "test":\nenv: { DATABASE_URL: '${address}' }`,
              };
            return {
              status: 'changed',
              content: current.replace(start, () => `${start}, env: { DATABASE_URL: '${address}' }`),
            };
          },
        },
      ];
    },
  };
};

/** Drizzle, for every framework in the list above. */
export function drizzle(dialect: keyof typeof DRIVERS): Implementation[] {
  const { file, url, runtime, dev, docs } = DRIVERS[dialect];
  return FRAMEWORKS.map((framework) => ({
    id: `${framework}-drizzle-${file}`,
    target: { ecosystem: 'js', frameworks: [framework] },
    packages: { runtime: ['drizzle-orm@^0.45', ...runtime, 'dotenv@^18'], dev: ['drizzle-kit@^0.31', ...dev] },
    files: [
      { template: 'db/drizzle.config.ts.ejs', to: 'drizzle.config.ts' },
      { template: `db/drizzle-schema-${file}.ts.ejs`, to: 'src/db/schema.ts' },
      { template: `db/drizzle-client-${file}.ts.ejs`, to: 'src/db/index.ts' },
    ],
    env: [dialect === 'mysql' ? MYSQL_ENV : { key: 'DATABASE_URL', placeholder: url, secret: dialect !== 'sqlite' }],
    options: { orm: 'drizzle', dialect, ...(dialect === 'sqlite' ? { dbFile: 'local.db' } : {}) },
    nextSteps: [
      'Copy DATABASE_URL into .env, edit <%= src %>db/schema.ts, then run "drizzle-kit push" with your package manager.',
    ],
    docsUrl: `https://orm.drizzle.team/docs/get-started/${docs}`,
    verifiedOn: '2026-12-26',
  }));
}

export function mongoose(url: string): Implementation[] {
  return FRAMEWORKS.map((framework) => ({
    id: `${framework}-mongoose`,
    target: { ecosystem: 'js', frameworks: [framework] },
    packages: { runtime: ['mongoose@^9'] },
    files: [
      { template: 'db/mongoose-client.ts.ejs', to: 'src/db/index.ts' },
      // Express has a generator for models.
      ...(framework === 'express' ? [] : [{ template: 'db/mongoose-model.ts.ejs', to: 'src/db/example.ts' }]),
    ],
    env: [{ key: 'MONGODB_URI', placeholder: url, secret: true }],
    options: { orm: 'mongoose', dialect: 'mongodb' },
    nextSteps: [
      'Copy MONGODB_URI into .env. In server code, call "await connectDatabase()" from <%= src %>db before you use a model.',
    ],
    docsUrl:
      framework === 'nextjs'
        ? 'https://mongoosejs.com/docs/nextjs.html'
        : 'https://mongoosejs.com/docs/connections.html',
    verifiedOn: '2026-12-26',
  }));
}
