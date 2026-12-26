import { join } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import { fieldsOf, type GenerateRequest, type GeneratorStrategy } from '../../core/contracts/generator.js';
import type { Operation } from '../../core/contracts/operations.js';
import { UsageError } from '../../core/errors.js';
import { addProperties } from '../../core/patch/properties.js';
import { renderTemplate } from '../../core/template.js';
import { JAVA_CLASSES, JAVA_WORDS } from '../_shared/java.js';
import { camel, kebab, pascal, plural, singular, snake } from '../_shared/names.js';
import { isReservedTable } from '../_shared/sql.js';
import { fieldData } from './fields.js';
import { packageOf } from './index.js';

type Store = 'postgres' | 'mysql' | 'sqlite' | 'mongo' | 'none';
function storage(ctx: AppContext): Store {
  const db = Object.entries(ctx.app.recipes).find(([id]) => id.startsWith('db:'))?.[1];
  return db === undefined ? 'none' : db.options['orm'] === 'jpa' ? (db.options['dialect'] as Store) : 'mongo';
}

/** One package per feature. Spring finds the classes by itself, so nothing needs to be registered. */
export const springGenerators: GeneratorStrategy[] = [
  {
    id: 'spring-files',
    tier: 3,
    covers: ['files', 'register'],
    supports: async () => true,
    async plan(req: GenerateRequest, ctx: AppContext): Promise<Operation[]> {
      const store = storage(ctx);
      const single = singular(req.name);
      const isData = req.kind === 'resource' || req.kind === 'model';
      const own = isData ? plural(single) : kebab(req.name);
      const word = kebab(req.feature ?? own).replaceAll('-', '');
      const cls = pascal(isData ? single : req.name);
      if (JAVA_WORDS.has(word))
        throw new UsageError(`"${word}" can't be the name of a package in Java.`, 'Choose another name.');
      if (isData && JAVA_CLASSES.has(cls))
        throw new UsageError(`Java or Spring already has a class called ${cls}.`, 'Choose a more specific name.');

      const pkg = [
        await packageOf(ctx),
        ...(ctx.app.structure === 'modular' ? [ctx.app.modulesDir ?? 'modules'] : []),
        word,
      ].join('.');
      const table = snake(plural(single));
      const data = {
        pkg,
        cls,
        item: JAVA_WORDS.has(camel(single)) ? `${camel(single)}Item` : camel(single),
        many: pascal(plural(single)),
        route: own,
        table,
        tableName: isReservedTable(table) ? `\`${table}\`` : table,
        column: store === 'mysql' ? `\`${table}\`` : `"${table}"`,
        reserved: isReservedTable(table),
        store,
        ...fieldData(fieldsOf(req), store),
      };
      const write = async (name: string, template = name, tree = 'main'): Promise<Operation> => ({
        kind: 'write',
        path: join(ctx.appDir, 'src', tree, 'java', ...pkg.split('.'), `${isData ? data.cls : cls}${name}.java`),
        content: await renderTemplate(`spring/${template || 'Entity'}.java.ejs`, data),
        ifExists: 'skip',
      });
      const model = async (): Promise<Operation[]> => {
        if (store === 'none') return [await write('', 'Plain')];
        const entity = await write('');
        const isNew = entity.kind === 'write' && !(await ctx.exists(entity.path));
        const operations = [entity, await write('Repository')];
        if (store === 'mongo' || !isNew) return operations;
        // Milliseconds too: Flyway refuses two migrations with the same number, and commands can run in the same second.
        const version = new Date().toISOString().replace(/\D/g, '');
        return [
          ...operations,
          {
            kind: 'write',
            path: join(ctx.appDir, 'src', 'main', 'resources', 'db', 'migration', `V${version}__create_${table}.sql`),
            content: await renderTemplate('spring/migration.sql.ejs', data),
            ifExists: 'skip',
          },
          {
            kind: 'note',
            level: 'todo',
            text: `${req.fields.length > 0 ? '' : `Add the fields you need to ${cls}.java and the same columns to src/main/resources/db/migration/. `}Flyway creates the table when the app starts.`,
          },
        ];
      };

      switch (req.kind) {
        case 'module':
          if (ctx.app.structure !== 'modular')
            throw new UsageError(
              `${ctx.app.id} does not use the modular structure, and Spring Boot has no modules of its own.`,
              'Generate a resource instead, or create the app with --structure modular.',
            );
          return [
            {
              kind: 'write',
              path: join(ctx.appDir, 'src', 'main', 'java', ...pkg.split('.'), 'package-info.java'),
              content: `package ${pkg};\n`,
              ifExists: 'skip',
            },
          ];
        case 'controller':
          return [await write('Controller', 'EmptyController')];
        case 'service':
          return [await write('Service')];
        case 'model':
          return model();
        case 'resource':
          return [
            ...(store === 'none' ? [] : await model()),
            await write('Input'),
            ...(req.fields.some((f) => f.type === 'integer')
              ? [
                  {
                    kind: 'patch' as const,
                    path: join(ctx.appDir, 'src', 'main', 'resources', 'application.properties'),
                    label: 'refuse 1.5 where a whole number is expected',
                    createWith: '',
                    apply: (current: string) =>
                      addProperties(
                        current,
                        [['spring.jackson.deserialization.accept-float-as-int', 'false']],
                        'Without this, 1.5 becomes 1 in a field that holds whole numbers',
                      ),
                  },
                ]
              : []),
            await write('Controller', store === 'none' ? 'UnwrittenController' : 'Controller'),
            ...(req.tests
              ? [
                  await write(
                    'ControllerTests',
                    store === 'none' ? 'UnwrittenControllerTests' : 'ControllerTests',
                    'test',
                  ),
                ]
              : []),
            ...(store === 'none'
              ? [
                  {
                    kind: 'note' as const,
                    level: 'todo' as const,
                    text: `${cls}Controller answers 501 until you write its methods. Add a database first with "joinends add db:..." to get working ones.`,
                  },
                ]
              : []),
          ];
      }
    },
  },
];
