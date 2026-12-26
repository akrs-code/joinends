import { join } from 'node:path';
import { goModule, goTidy } from '../../adapters/_shared/go.js';
import type { AppContext } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { importing } from '../../core/patch/go.js';

type Implementation = RecipeInput['implementations'][number];

const DRIVERS = {
  postgres: {
    package: 'github.com/jackc/pgx/v5/stdlib',
    get: 'github.com/jackc/pgx/v5@v5',
    driver: 'pgx',
    url: 'postgresql://USER:PASSWORD@localhost:5432/DATABASE',
    docs: 'https://github.com/jackc/pgx/wiki/Getting-started-with-pgx-through-database-sql',
  },
  mysql: {
    package: 'github.com/go-sql-driver/mysql',
    get: 'github.com/go-sql-driver/mysql@v1',
    driver: 'mysql',
    url: 'USER:PASSWORD@tcp(127.0.0.1:3306)/DATABASE?parseTime=true',
    docs: 'https://github.com/go-sql-driver/mysql#dsn-data-source-name',
  },
  // This driver needs no C compiler, which Windows does not have by default.
  sqlite: {
    package: 'modernc.org/sqlite',
    get: 'modernc.org/sqlite@v1',
    driver: 'sqlite',
    url: 'file:local.db?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)',
    docs: 'https://pkg.go.dev/modernc.org/sqlite',
  },
} as const;

/** Go's own database/sql, with goose for migrations. */
export function goSql(dialect: keyof typeof DRIVERS): Implementation {
  const d = DRIVERS[dialect];
  return {
    id: `go-sql-${dialect}`,
    target: { ecosystem: 'go', frameworks: ['go'] },
    packages: { runtime: [d.get, 'github.com/pressly/goose/v3@v3', 'github.com/joho/godotenv@v1'] },
    files: [
      { template: 'go/database-sql.go.ejs', to: 'internal/database/database.go' },
      { template: 'go/migrate.go.ejs', to: 'cmd/migrate/main.go' },
    ],
    env: [{ key: 'DATABASE_URL', placeholder: d.url, secret: dialect !== 'sqlite' }],
    options: {
      orm: 'sql',
      dialect,
      driver: d.driver,
      driverPackage: d.package,
      ...(dialect === 'sqlite' ? { dbFile: 'local.db' } : {}),
    },
    nextSteps: [
      'Copy DATABASE_URL into .env. After you generate a resource, create its table with "go run ./cmd/migrate".',
    ],
    docsUrl: d.docs,
    verifiedOn: '2026-12-26',
  };
}

export const goMongo = (url: string): Implementation => ({
  id: 'go-mongo-driver',
  target: { ecosystem: 'go', frameworks: ['go'] },
  packages: { runtime: ['go.mongodb.org/mongo-driver/v2@v2'] },
  files: [{ template: 'go/database-mongo.go.ejs', to: 'internal/database/database.go' }],
  env: [{ key: 'MONGODB_URI', placeholder: url, secret: true }],
  options: { orm: 'mongo-driver', dialect: 'mongodb' },
  nextSteps: ['Copy MONGODB_URI into .env.'],
  docsUrl: 'https://www.mongodb.com/docs/drivers/go/current/',
  verifiedOn: '2026-12-26',
});

/** Opens the connection when the app starts. Generated routes get it as "db". */
const openIn =
  (close: string, extra: string[] = []) =>
  async (ctx: AppContext): Promise<Operation[]> => {
    const module = await goModule(ctx);
    return [
      {
        kind: 'patch',
        path: join(ctx.appDir, 'main.go'),
        label: 'connect to the database',
        apply(current) {
          if (current.includes('database.Open()')) return { status: 'already-applied' };
          return importing(
            insertAtAnchor(
              current,
              'joinends:setup',
              `db, err := database.Open()\nif err != nil {\n\treturn err\n}\ndefer ${close}`,
            ),
            [`${module}/internal/database`, ...extra],
          );
        },
      },
      goTidy(ctx),
    ];
  };
export const openSql = openIn('db.Close()');
export const openMongo = openIn('db.Client().Disconnect(context.Background())', ['context']);
