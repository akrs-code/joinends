import { join, posix } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import { fieldsOf, type GenerateRequest, type GeneratorStrategy } from '../../core/contracts/generator.js';
import type { Operation } from '../../core/contracts/operations.js';
import { UsageError } from '../../core/errors.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { importing } from '../../core/patch/go.js';
import { renderTemplate } from '../../core/template.js';
import { goModule } from '../_shared/go.js';
import { kebab, pascal, plural, singular, snake } from '../_shared/names.js';
import { isReservedTable } from '../_shared/sql.js';
import { fieldData } from './fields.js';
import { muxName, ROUTE_ANCHOR } from './index.js';

type Store = 'postgres' | 'mysql' | 'sqlite' | 'mongo' | 'none';

export function goStorage(ctx: AppContext): Store {
  const db = Object.entries(ctx.app.recipes).find(([id]) => id.startsWith('db:'))?.[1];
  return db === undefined ? 'none' : db.options['orm'] === 'sql' ? (db.options['dialect'] as Store) : 'mongo';
}

/** Words of the language, and names that main.go already uses. */
const TAKEN = new Set(
  'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var any bool byte error int string true false nil len make new append main init internal vendor cmp context cors database db err errors fs godotenv http log mux net os run server signal syscall time web'.split(
    ' ',
  ),
);

/** One package per feature, which is how Go code is organised. */
function places(req: GenerateRequest, ctx: AppContext) {
  const single = singular(req.name);
  const isData = req.kind === 'resource' || req.kind === 'model';
  const own = isData ? plural(single) : kebab(req.name);
  const inFeature = req.feature !== undefined && (req.kind === 'model' || req.kind === 'service');
  const pkg = (inFeature ? kebab(req.feature ?? '') : own).replaceAll('-', '');
  if (TAKEN.has(pkg))
    throw new UsageError(
      `"${pkg}" can't be the name of a package here, because Go or main.go already uses it.`,
      'Choose another name.',
    );
  const base = ctx.app.structure === 'modular' ? (ctx.app.modulesDir ?? 'internal/modules') : 'internal';
  const dir = posix.join(base, ...(req.feature && !inFeature ? [kebab(req.feature).replaceAll('-', '')] : []), pkg);
  return { single, own, pkg, dir };
}

const files: GeneratorStrategy = {
  id: 'go-files',
  tier: 3,
  covers: ['files'],
  supports: async () => true,
  async plan(req, ctx): Promise<Operation[]> {
    const p = places(req, ctx);
    const store = goStorage(ctx);
    if (req.kind === 'resource' && store === 'none' && req.fields.length > 0) {
      throw new UsageError(
        `${ctx.app.id} has no database yet, so there is nowhere to keep these fields.`,
        'Add one first, e.g. "joinends add db:postgres", or leave the fields out.',
      );
    }
    const known = fieldData(fieldsOf(req), store);
    const module = await goModule(ctx);
    const table = snake(plural(p.single));
    // Quoted only when the database keeps the word for itself.
    const quoted = !isReservedTable(table) ? table : store === 'mysql' ? `\`${table}\`` : `"${table}"`;
    const data = {
      pkg: p.pkg,
      cls: pascal(p.single),
      words: p.single.replaceAll('-', ' '),
      many: plural(p.single).replaceAll('-', ' '),
      table,
      quoted,
      inGo: quoted.replaceAll('"', '\\"'),
      route: p.own,
      store,
      module,
      ...known,
    };
    const at = (file: string): string => join(ctx.appDir, ...p.dir.split('/'), file);
    const write = async (file: string, template: string): Promise<Operation> => ({
      kind: 'write',
      path: at(file),
      content: await renderTemplate(`go/${template}.go.ejs`, data),
      ifExists: 'skip',
    });

    const model = async (): Promise<Operation[]> => {
      const date: Operation[] = known.usesDate
        ? [
            {
              kind: 'write',
              path: join(ctx.appDir, 'internal', 'web', 'date.go'),
              content: await renderTemplate('go/date.go.ejs', {}),
              ifExists: 'skip',
            },
          ]
        : [];
      if (store === 'none') return [...date, await write(`${snake(p.single)}.go`, 'model')];
      const isNew = !(await ctx.exists(at('store.go')));
      const operations = [...date, await write('store.go', 'store')];
      if (store === 'mongo' || !isNew) return operations;
      // Milliseconds too: goose refuses two migrations with the same number, and commands can run in the same second.
      const version = new Date().toISOString().replace(/\D/g, '');
      return [
        ...operations,
        {
          kind: 'write',
          path: join(ctx.appDir, 'migrations', `${version}_create_${data.table}.sql`),
          content: await renderTemplate('go/migration.sql.ejs', data),
          ifExists: 'skip',
        },
        {
          kind: 'note',
          level: 'todo',
          text: `${req.fields.length > 0 ? 'To create the table,' : `Add the columns you need to migrations/ and ${p.dir}/store.go, then`} run "go run ./cmd/migrate" in ${ctx.app.path}/.`,
        },
      ];
    };

    switch (req.kind) {
      case 'module':
      case 'controller':
        return [await write('handler.go', 'controller')];
      case 'service':
        return [
          {
            kind: 'write',
            path: at('service.go'),
            content: `package ${p.pkg}\n\ntype Service struct{}\n\nfunc NewService() *Service {\n\treturn &Service{}\n}\n`,
            ifExists: 'skip',
          },
        ];
      case 'model':
        return model();
      case 'resource':
        return [
          ...(store === 'none' ? [] : await model()),
          await write('handler.go', store === 'none' ? 'handler-empty' : 'handler'),
          ...(req.tests
            ? [await write('handler_test.go', store === 'none' ? 'handler-empty_test' : 'handler_test')]
            : []),
          ...(store === 'none'
            ? [
                {
                  kind: 'note' as const,
                  level: 'todo' as const,
                  text: `${p.dir}/handler.go answers 501 until you write its functions. Add a database first with "joinends add db:..." to get working ones.`,
                },
              ]
            : []),
        ];
    }
  },
};

const register: GeneratorStrategy = {
  id: 'go-routes',
  tier: 3,
  covers: ['register'],
  supports: async (req) => req.kind === 'resource' || req.kind === 'controller' || req.kind === 'module',
  async plan(req, ctx) {
    const p = places(req, ctx);
    const module = await goModule(ctx);
    const needsStore = req.kind === 'resource' && goStorage(ctx) !== 'none';
    return [
      {
        kind: 'patch',
        path: join(ctx.appDir, 'main.go'),
        label: `add the routes of ${p.pkg}`,
        apply: (current) =>
          importing(
            insertAtAnchor(
              current,
              ROUTE_ANCHOR,
              `${p.pkg}.Register(${muxName(current)}${needsStore ? `, ${p.pkg}.NewStore(db)` : ''})`,
            ),
            [`${module}/${p.dir}`],
          ),
      },
    ];
  },
};

export const goGenerators: GeneratorStrategy[] = [files, register];
