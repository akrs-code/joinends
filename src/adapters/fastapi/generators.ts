import { join, posix } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import { refuseFields } from '../../core/contracts/field.js';
import { fieldsOf, type GenerateRequest, type GeneratorStrategy, refusedName } from '../../core/contracts/generator.js';
import type { Operation } from '../../core/contracts/operations.js';
import { UsageError } from '../../core/errors.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { addImport } from '../../core/patch/python.js';
import { renderTemplate } from '../../core/template.js';
import { kebab, pascal, plural, singular, snake } from '../_shared/names.js';
import { addUvPackages, PYTHON_WORDS } from '../_shared/python.js';
import { fieldData } from './fields.js';
import { type FastApiLayout, layoutOf, ROUTE_ANCHOR } from './index.js';

type Part = 'router' | 'model' | 'schema' | 'service';

const storage = (ctx: AppContext): 'sql' | 'mongo' | 'none' => {
  const db = Object.entries(ctx.app.recipes).find(([id]) => id.startsWith('db:'))?.[1];
  return db ? (db.options['orm'] === 'sqlalchemy' ? 'sql' : 'mongo') : 'none';
};

/** Names that the code of a resource uses itself. */
const TAKEN = new Set(['annotated', 'field', 'http_exception', 'query', 'session', 'value']);

/** Files and import paths. By default one folder per kind of code; with modules, one folder per feature. */
function places(req: GenerateRequest, ctx: AppContext, layout: FastApiLayout) {
  const name = snake(req.kind === 'resource' || req.kind === 'model' ? singular(req.name) : req.name);
  const modular = ctx.app.structure === 'modular';
  const modules = `${layout.dir}${(ctx.app.modulesDir ?? 'app/modules').replace(/^app\//, '')}`;
  const feature = snake(
    req.feature ??
      (req.kind === 'controller' || req.kind === 'service' || req.kind === 'module' ? req.name : plural(req.name)),
  );
  for (const word of [name, ...(modular ? [feature] : [])])
    if (PYTHON_WORDS.has(word)) throw refusedName(word, 'Python uses that word itself');
  if (req.kind === 'resource' && TAKEN.has(name)) throw refusedName(name, 'the generated code uses that name itself');
  const file = (part: Part): string =>
    modular ? posix.join(modules, feature, `${name}_${part}.py`) : `${layout.dir}${part}s/${name}.py`;
  return {
    name,
    cls: pascal(name),
    route: kebab(plural(req.name)),
    feature: posix.join(modules, feature),
    file,
    module: (part: Part) => file(part).replace(/\.py$/, '').replaceAll('/', '.'),
  };
}

const files: GeneratorStrategy = {
  id: 'fastapi-files',
  tier: 3,
  covers: ['files'],
  supports: async () => true,
  async plan(req, ctx): Promise<Operation[]> {
    const layout = await layoutOf(ctx);
    const p = places(req, ctx, layout);
    const store = storage(ctx);
    const operations: Operation[] = [];
    const write = async (file: string, content: string): Promise<void> => {
      // Python needs an __init__.py in every folder on the way.
      const folders = posix.dirname(file).split('/');
      for (let i = layout.dir ? 1 : 0; i < folders.length; i++) {
        const init = join(ctx.appDir, ...folders.slice(0, i + 1), '__init__.py');
        const planned = operations.some((o) => o.kind === 'write' && o.path === init);
        if (!planned && !(await ctx.exists(init)))
          operations.push({ kind: 'write', path: init, content: '', ifExists: 'skip' });
      }
      operations.push({ kind: 'write', path: join(ctx.appDir, ...file.split('/')), content, ifExists: 'skip' });
    };
    const fields = fieldsOf(req);
    // Pydantic keeps names that start with "model_" for itself.
    refuseFields(
      fields,
      fields.map((f) => f.name).filter((n) => n.startsWith('model-')),
      'Pydantic keeps names that start with "model_" for itself',
    );
    const known = { store, ...fieldData(fields, store) };
    const data = {
      ...p,
      ...known,
      fieldTypes: await renderTemplate('fastapi/fields.py.ejs', known),
      pkg: layout.pkg,
      table: snake(plural(p.name)),
      modelModule: p.module('model'),
      schemaModule: p.module('schema'),
    };
    const migrate = (): Operation => ({
      kind: 'note',
      level: 'todo',
      text: `${req.fields.length > 0 ? 'To create the table,' : `Add the fields you need to ${p.file('model')}, then`} run "uv run alembic revision --autogenerate -m 'add ${data.table}'" and "uv run alembic upgrade head" in ${ctx.app.path}/.`,
    });

    switch (req.kind) {
      case 'module':
        if (ctx.app.structure !== 'modular') {
          throw new UsageError(
            `${ctx.app.id} does not use the modular structure, and FastAPI has no modules of its own.`,
            'Generate a resource instead, or create the app with --structure modular.',
          );
        }
        return [
          {
            kind: 'write',
            path: join(ctx.appDir, ...p.feature.split('/'), '__init__.py'),
            content: '',
            ifExists: 'skip',
          },
        ];
      case 'service':
        await write(p.file('service'), `class ${p.cls}Service:\n    pass\n`);
        break;
      case 'controller':
        await write(
          p.file('router'),
          await renderTemplate('fastapi/controller.py.ejs', { ...data, route: kebab(req.name) }),
        );
        break;
      case 'model':
        await write(p.file('model'), await renderTemplate('fastapi/model.py.ejs', data));
        if (store === 'sql') operations.push(migrate());
        break;
      case 'resource':
        if (store === 'sql') await write(p.file('model'), await renderTemplate('fastapi/model.py.ejs', data));
        await write(p.file('schema'), await renderTemplate('fastapi/schema.py.ejs', data));
        await write(p.file('router'), await renderTemplate('fastapi/router.py.ejs', data));
        if (req.tests) {
          operations.push(
            ...(await addUvPackages(ctx, { runtime: [], dev: ['pytest>=9,<10'] })),
            ...((await ctx.exists(join(ctx.appDir, 'tests', '__init__.py')))
              ? []
              : [
                  {
                    kind: 'write' as const,
                    path: join(ctx.appDir, 'tests', '__init__.py'),
                    content: '',
                    ifExists: 'skip' as const,
                  },
                ]),
            {
              kind: 'write',
              path: join(ctx.appDir, 'tests', `test_${snake(plural(p.name))}.py`),
              content: await renderTemplate('fastapi/test.py.ejs', data),
              ifExists: 'skip',
            },
          );
        }
        if (store === 'sql') operations.push(migrate());
        if (store === 'none')
          operations.push({
            kind: 'note',
            level: 'todo',
            text: `${p.file('router')} answers 501 until you write its functions. Add a database first with "joinends add db:..." to get working ones.`,
          });
    }
    return operations;
  },
};

const register: GeneratorStrategy = {
  id: 'fastapi-router',
  tier: 3,
  covers: ['register'],
  supports: async (req) => req.kind === 'resource' || req.kind === 'controller',
  async plan(req, ctx) {
    const layout = await layoutOf(ctx);
    const p = places(req, ctx, layout);
    const alias = `${p.name}_router`;
    return [
      {
        kind: 'patch',
        path: join(ctx.appDir, ...layout.main.split('/')),
        label: `include ${alias}`,
        apply(current) {
          const app = /^(\w+)(?:: \w+)? = FastAPI\(/m.exec(current)?.[1] ?? 'app';
          const added = insertAtAnchor(current, ROUTE_ANCHOR, `${app}.include_router(${alias})`);
          return added.status === 'changed'
            ? { ...added, content: addImport(added.content, p.module('router'), `router as ${alias}`) }
            : added;
        },
      },
    ];
  },
};

export const fastapiGenerators: GeneratorStrategy[] = [files, register];
