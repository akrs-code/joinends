import { join, posix } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import { type Field, NAME_FIELD, refuseFields } from '../../core/contracts/field.js';
import { fieldsOf, type GenerateRequest, type GeneratorStrategy } from '../../core/contracts/generator.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { UsageError } from '../../core/errors.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { renderTemplate } from '../../core/template.js';
import { withImports } from '../../patchers/ts-morph.js';
import { MONGOOSE_NAMES, tsField } from '../_shared/fields-js.js';
import { addJsPackages, importExtension } from '../_shared/js.js';
import { camel, kebab, pascal, plural, singular, snake } from '../_shared/names.js';
import { type Dialect, drizzleColumn, mongooseField, zodField } from './fields.js';
import { appName, mainOf, ROUTE_ANCHOR } from './index.js';

type Store = 'postgresql' | 'mysql' | 'sqlite' | 'mongo' | 'none';
type Part = 'routes' | 'service' | 'model';

function storage(ctx: AppContext): Store {
  const db = Object.entries(ctx.app.recipes).find(([id]) => id.startsWith('db:'))?.[1];
  return db === undefined ? 'none' : db.options['orm'] === 'drizzle' ? (db.options['dialect'] as Store) : 'mongo';
}

const SCHEMA = 'src/db/schema.ts';

/** Ids as in the example table of each database. */
const TABLES = {
  postgresql: {
    create: 'pgTable',
    id: 'integer().primaryKey().generatedAlwaysAsIdentity()',
    uses: 'integer',
    from: 'drizzle-orm/pg-core',
  },
  mysql: {
    create: 'mysqlTable',
    id: 'int().autoincrement().primaryKey()',
    uses: 'int',
    from: 'drizzle-orm/mysql-core',
  },
  sqlite: {
    create: 'sqliteTable',
    id: 'int().primaryKey({ autoIncrement: true })',
    uses: 'int',
    from: 'drizzle-orm/sqlite-core',
  },
};

export function addTable(
  source: string,
  dialect: Dialect,
  variable: string,
  table: string,
  fields: readonly Field[] = [NAME_FIELD],
): PatchResult {
  if (new RegExp(`\\bconst ${variable}\\b`).test(source)) return { status: 'already-applied' };
  const t = TABLES[dialect];
  const columns = fields.map((f) => drizzleColumn(f, dialect));
  const code = `export const ${variable} = ${t.create}('${table}', {\n  id: ${t.id},\n${columns.map((c) => `  ${c.line}\n`).join('')}});\n`;
  const uses = [...new Set([t.create, t.uses, ...columns.map((c) => c.uses)])].sort();
  return {
    status: 'changed',
    content: withImports(
      `${source.trimEnd()}\n\n${code}`,
      uses.map((name) => ({ name, from: t.from })),
    ),
  };
}

/** By default one folder per kind of code; with modules, one folder per feature. */
function places(req: GenerateRequest, ctx: AppContext, ext: string) {
  const single = singular(req.name);
  const own = kebab(req.kind === 'model' ? single : req.kind === 'resource' ? plural(single) : req.name);
  const modular = ctx.app.structure === 'modular';
  const feature = posix.join(
    ctx.app.modulesDir ?? 'src/modules',
    kebab(req.feature ?? (req.kind === 'model' ? plural(single) : own)),
  );
  const file = (part: Part): string => {
    const name = part === 'model' ? single : own;
    return modular
      ? posix.join(feature, `${name}.${part}.ts`)
      : `src/${part === 'model' ? 'models' : part === 'service' ? 'services' : 'routes'}/${name}.${part}.ts`;
  };
  const from = (source: string, target: string): string => {
    const path = posix.relative(posix.dirname(source), target).replace(/\.ts$/, ext);
    return path.startsWith('.') ? path : `./${path}`;
  };
  return { single, own, file, from };
}

const files: GeneratorStrategy = {
  id: 'express-files',
  tier: 3,
  covers: ['files'],
  supports: async () => true,
  async plan(req, ctx): Promise<Operation[]> {
    const ext = await importExtension(ctx);
    const p = places(req, ctx, ext);
    const store = storage(ctx);
    const sql = store !== 'none' && store !== 'mongo';
    const routes = p.file('routes');
    const fields = fieldsOf(req);
    if (req.kind === 'resource' && store === 'none' && req.fields.length > 0) {
      throw new UsageError(
        `${ctx.app.id} has no database yet, so there is nowhere to keep these fields.`,
        'Add one first, e.g. "joinends add db:postgres", or leave the fields out.',
      );
    }
    if (store === 'mongo') refuseFields(fields, MONGOOSE_NAMES, 'Mongoose uses it itself');
    const data = {
      store,
      zod: fields.map(zodField),
      mongoose: fields.map(mongooseField),
      ts: fields.map(tsField),
      required: fields.some((f) => f.required),
      cls: pascal(p.single),
      many: pascal(plural(p.single)),
      camel: camel(p.single),
      words: p.single.replaceAll('-', ' '),
      table: camel(plural(p.single)),
      route: p.own,
      router: `${camel(p.own)}Router`,
      serviceFrom: p.from(routes, p.file('service')),
      modelFrom: p.from(p.file('service'), sql ? SCHEMA : p.file('model')),
      dbFrom: p.from(routes, 'src/db/index.ts'),
      appFrom: p.from(routes, await mainOf(ctx)),
    };
    const write = async (file: string, template: string): Promise<Operation> => ({
      kind: 'write',
      path: join(ctx.appDir, ...file.split('/')),
      content: await renderTemplate(`express/${template}.ts.ejs`, data),
      ifExists: 'skip',
    });
    const model = async (): Promise<Operation[]> => {
      if (!sql) return [await write(p.file('model'), 'model')];
      const table = snake(plural(p.single));
      return [
        {
          kind: 'patch',
          path: join(ctx.appDir, ...SCHEMA.split('/')),
          label: `add the table ${table}`,
          createWith: '',
          apply: (current) => addTable(current, store, data.table, table, fields),
        },
        {
          kind: 'note',
          level: 'todo',
          text: `${req.fields.length > 0 ? 'To create the table,' : `Add the columns you need to ${SCHEMA}, then`} run "drizzle-kit push" in ${ctx.app.path}/ with your package manager.`,
        },
      ];
    };

    switch (req.kind) {
      case 'module':
        if (ctx.app.structure !== 'modular') {
          throw new UsageError(
            `${ctx.app.id} does not use the modular structure, and Express has no modules of its own.`,
            'Generate a resource instead, or create the app with --structure modular.',
          );
        }
        return [await write(routes, 'controller')];
      case 'controller':
        return [await write(routes, 'controller')];
      case 'service':
        return [
          {
            kind: 'write',
            path: join(ctx.appDir, ...p.file('service').split('/')),
            content: `export class ${pascal(p.own)}Service {}\n`,
            ifExists: 'skip',
          },
        ];
      case 'model':
        return model();
      case 'resource': {
        const operations: Operation[] = [];
        if (store === 'none') {
          operations.push({
            kind: 'note',
            level: 'todo',
            text: `${routes} answers 501 until you write its functions. Add a database first with "joinends add db:..." to get working ones.`,
          });
        } else {
          operations.push(
            ...(await addJsPackages(ctx, { runtime: ['zod@^4'], dev: [] })),
            ...(await model()),
            await write(p.file('service'), 'service'),
          );
        }
        operations.push(await write(routes, 'routes'));
        if (req.tests) {
          operations.push(
            ...(await addJsPackages(ctx, {
              runtime: [],
              dev: ['vite@^8', 'vitest@^5', 'supertest@^7', '@types/supertest@^7'],
            })),
            await write(routes.replace(/\.ts$/, '.test.ts'), 'routes.test'),
          );
        }
        return operations;
      }
    }
  },
};

const register: GeneratorStrategy = {
  id: 'express-router',
  tier: 2,
  patcher: 'ts-morph',
  covers: ['register'],
  supports: async (req) => req.kind === 'resource' || req.kind === 'controller' || req.kind === 'module',
  async plan(req, ctx) {
    const p = places(req, ctx, await importExtension(ctx));
    const main = await mainOf(ctx);
    const router = `${camel(p.own)}Router`;
    return [
      {
        kind: 'patch',
        path: join(ctx.appDir, ...main.split('/')),
        label: `use ${router}`,
        apply(current) {
          const added = insertAtAnchor(current, ROUTE_ANCHOR, `${appName(current)}.use('/${p.own}', ${router});`);
          return added.status === 'changed'
            ? {
                ...added,
                content: withImports(added.content, [{ name: router, from: p.from(main, p.file('routes')) }]),
              }
            : added;
        },
      },
    ];
  },
};

export const expressGenerators: GeneratorStrategy[] = [files, register];
