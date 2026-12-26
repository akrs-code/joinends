import { join } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { addProperties } from '../../core/patch/properties.js';

type Implementation = RecipeInput['implementations'][number];
const BOOT = 'org.springframework.boot:spring-boot-starter';

const DRIVERS = {
  postgres: {
    url: 'jdbc:postgresql://localhost:5432/DATABASE',
    user: 'postgres',
    packages: ['org.flywaydb:flyway-database-postgresql', 'org.postgresql:postgresql@runtime'],
  },
  mysql: {
    url: 'jdbc:mysql://127.0.0.1:3306/DATABASE',
    user: 'root',
    packages: ['org.flywaydb:flyway-mysql', 'com.mysql:mysql-connector-j@runtime'],
  },
  // Hibernate keeps its SQLite support in a separate package.
  sqlite: {
    url: 'jdbc:sqlite:local.db',
    user: '',
    packages: ['org.hibernate.orm:hibernate-community-dialects', 'org.xerial:sqlite-jdbc@runtime'],
  },
} as const;

/** Spring Data JPA, with Flyway for migrations. */
export function springJpa(dialect: keyof typeof DRIVERS): Implementation {
  const d = DRIVERS[dialect];
  return {
    id: `spring-jpa-${dialect}`,
    target: { ecosystem: 'java', frameworks: ['spring'] },
    packages: { runtime: [`${BOOT}-data-jpa`, `${BOOT}-flyway`, ...d.packages] },
    env: [
      { key: 'DATABASE_URL', placeholder: d.url },
      ...(d.user
        ? [
            { key: 'DATABASE_USERNAME', placeholder: d.user },
            { key: 'DATABASE_PASSWORD', secret: true },
          ]
        : []),
    ],
    options: { orm: 'jpa', dialect, ...(dialect === 'sqlite' ? { dbFile: 'local.db' } : {}) },
    nextSteps: [
      `Copy the DATABASE_ ${d.user ? 'keys' : 'key'} into .env${d.user ? ' and fill them in' : ''}. Flyway runs the files in src/main/resources/db/migration when the app starts.`,
    ],
    docsUrl: 'https://docs.spring.io/spring-boot/reference/data/sql.html',
    verifiedOn: '2026-12-26',
  };
}

export const springMongo = (url: string): Implementation => ({
  id: 'spring-data-mongodb',
  target: { ecosystem: 'java', frameworks: ['spring'] },
  packages: { runtime: [`${BOOT}-data-mongodb`] },
  env: [{ key: 'MONGODB_URI', placeholder: url, secret: true }],
  options: { orm: 'spring-data-mongodb', dialect: 'mongodb' },
  nextSteps: ['Copy MONGODB_URI into .env.'],
  docsUrl: 'https://docs.spring.io/spring-boot/reference/data/nosql.html#data.nosql.mongodb',
  verifiedOn: '2026-12-26',
});

const settings =
  (values: [string, string][]) =>
  async (ctx: AppContext): Promise<Operation[]> => [
    {
      kind: 'patch',
      path: join(ctx.appDir, 'src', 'main', 'resources', 'application.properties'),
      label: 'use the database in .env',
      createWith: '',
      apply: (current) => addProperties(current, values, 'Database'),
    },
  ];
const login: [string, string][] = [
  ['spring.datasource.username', '${DATABASE_USERNAME}'],
  ['spring.datasource.password', '${DATABASE_PASSWORD}'],
];
const jpa = (extra: [string, string][]): [string, string][] => [
  ['spring.datasource.url', '${DATABASE_URL}'],
  ...extra,
  ['spring.jpa.open-in-view', 'false'],
];

export const springHooks = {
  postgres: { 'spring-jpa-postgres': settings([...jpa(login), ['spring.jpa.hibernate.ddl-auto', 'validate']]) },
  mysql: { 'spring-jpa-mysql': settings([...jpa(login), ['spring.jpa.hibernate.ddl-auto', 'validate']]) },
  // SQLite has one integer type, which Hibernate's check takes for the wrong one.
  sqlite: { 'spring-jpa-sqlite': settings([...jpa([]), ['spring.jpa.hibernate.ddl-auto', 'none']]) },
  mongodb: { 'spring-data-mongodb': settings([['spring.mongodb.uri', '${MONGODB_URI}']]) },
};
