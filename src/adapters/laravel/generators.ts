import { join, posix } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import { refuseFields } from '../../core/contracts/field.js';
import { type GenerateRequest, type GeneratorStrategy, refusedName } from '../../core/contracts/generator.js';
import type { Operation } from '../../core/contracts/operations.js';
import { UsageError } from '../../core/errors.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { renderTemplate } from '../../core/template.js';
import { camel, pascal, plural, singular, snake } from '../_shared/names.js';
import { PHP_WORDS } from '../_shared/php.js';
import { fieldData } from './fields.js';

export const ROUTE_ANCHOR = 'joinends:routes';
export const routeFile = (ctx: AppContext): string => (ctx.app.role === 'api' ? 'routes/api.php' : 'routes/web.php');

/** Class names in Artisan's slash form, e.g. "App/Modules/Orders/Models/Order". */
function classes(req: GenerateRequest, ctx: AppContext) {
  const one = pascal(singular(req.name));
  if (req.kind === 'model' || req.kind === 'resource') {
    if (PHP_WORDS.has(one.toLowerCase())) throw refusedName(one, 'PHP keeps that word for itself');
    if (['Controller', 'Model'].includes(one)) throw refusedName(one, 'Laravel has a class with that name');
  }
  const module = pascal(plural(req.feature ?? req.name));
  const root = ctx.app.structure === 'modular' ? `App/Modules/${module}` : 'App';
  return {
    model: `${root}/Models/${one}`,
    controller: `${root}/Http/Controllers/${one}Controller`,
    service: `${root}/Services/${one}Service`,
    provider: `${root}/${module}ServiceProvider`,
  };
}

const fileOf = (ctx: AppContext, cls: string): string =>
  join(ctx.appDir, ...`${cls.replace(/^App\//, 'app/')}.php`.split('/'));

interface Tools {
  make(cls: string, args: string[], expect: string): Promise<Operation[]>;
  mongo: boolean;
  style: string;
}

/** Artisan makes the files, and the fields then replace their empty bodies. A file that was there before is kept. */
async function withFields(
  req: GenerateRequest,
  ctx: AppContext,
  c: ReturnType<typeof classes>,
  { make, mongo, style }: Tools,
): Promise<Operation[]> {
  refuseFields(req.fields, ['created-at', 'updated-at'], 'the model gets that field already');
  refuseFields(
    req.fields,
    [
      'table',
      'casts',
      'incrementing',
      'timestamps',
      'appends',
      'touches',
      'guarded',
      'visible',
      'relations',
      'exists',
      'observables',
      'was-recently-created',
      'primary-key',
      'key-type',
      'per-page',
      'with-count',
    ],
    'Laravel uses it itself',
  );
  const space = (cls: string): string => posix.dirname(cls).replaceAll('/', '\\');
  const requests = c.controller.replace(/Controllers\/\w+$/, 'Requests');
  const cls = posix.basename(c.model);
  const test = `Tests/Feature/${c.controller.replace(/^App\//, '')}Test`;
  const uses = [
    `${c.model}`,
    ...(space(c.controller) === 'App\\Http\\Controllers' ? [] : ['App/Http/Controllers/Controller']),
    `${requests}/Store${cls}Request`,
    `${requests}/Update${cls}Request`,
  ];
  const data = {
    ...fieldData(req.fields),
    mongo,
    cls,
    item: camel(cls),
    table: snake(plural(singular(req.name))),
    route: plural(req.name),
    modelSpace: space(c.model),
    controllerSpace: space(c.controller),
    requestSpace: requests.replaceAll('/', '\\'),
    testSpace: space(test),
    controllerImports: uses
      .sort()
      .map((u) => `use ${u.replaceAll('/', '\\')};`)
      .join('\n'),
  };
  const fill = async (path: string, template: string, extra: object = {}): Promise<Operation> => ({
    kind: 'write',
    path,
    content: await renderTemplate(`laravel/${template}.php.ejs`, { ...data, ...extra }),
    ifExists: 'replace',
  });
  const isNew = (operations: Operation[]): boolean => operations.some((o) => o.kind === 'run');

  const operations = await make(c.model, ['make:model', c.model], 'model');
  if (isNew(operations)) {
    operations.push(await fill(fileOf(ctx, c.model), 'model'));
    if (!mongo) {
      const stamp = new Date().toISOString().slice(0, 19).replace('T', '_').replaceAll('-', '_').replaceAll(':', '');
      operations.push(
        await fill(join(ctx.appDir, 'database', 'migrations', `${stamp}_create_${data.table}_table.php`), 'migration'),
        {
          kind: 'note',
          level: 'todo',
          text: `To create the table, run "php artisan migrate" in ${ctx.app.path}/.`,
        },
      );
    }
  } else {
    operations.push({
      kind: 'note',
      level: 'warn',
      text: `The fields were not added to ${cls}, because that model was there before.`,
    });
  }
  if (req.kind !== 'resource') return operations;

  const controller = await make(
    c.controller,
    ['make:controller', c.controller, style, `--model=${c.model}`, '--requests'],
    'controller and 2 form requests',
  );
  operations.push(...controller);
  if (!isNew(controller)) return operations;
  for (const action of ['Store', 'Update'])
    operations.push(await fill(fileOf(ctx, `${requests}/${action}${cls}Request`), 'request', { action }));
  if (ctx.app.role !== 'api') {
    operations.push({
      kind: 'note',
      level: 'todo',
      text: `The model and its validation are ready. ${cls}Controller is still empty, because its pages are yours to design.`,
    });
    return operations;
  }
  operations.push(await fill(fileOf(ctx, c.controller), 'controller'));
  if (req.tests)
    operations.push({
      ...(await fill(join(ctx.appDir, ...`${test.replace('Tests/', 'tests/')}.php`.split('/')), 'test')),
      ifExists: 'skip',
    } as Operation);
  return operations;
}

const artisan: GeneratorStrategy = {
  id: 'artisan',
  tier: 1,
  covers: ['files'],
  supports: async () => true,
  async plan(req, ctx): Promise<Operation[]> {
    if (!(await ctx.exists(join(ctx.appDir, 'vendor'))) && (await ctx.exists(ctx.appDir))) {
      throw new UsageError(
        `${ctx.app.path}/ has no vendor folder yet.`,
        `Run "composer install" in ${ctx.app.path}/ first.`,
      );
    }
    const c = classes(req, ctx);
    const style = ctx.app.role === 'api' ? '--api' : '--resource';
    const make = async (cls: string, args: string[], expect: string): Promise<Operation[]> => {
      const file = fileOf(ctx, cls);
      if (await ctx.exists(file)) {
        const shown = posix.join(ctx.app.path, `${cls.replace(/^App\//, 'app/')}.php`);
        return [{ kind: 'note', level: 'info', text: `${shown} already exists, so it was not generated again.` }];
      }
      return [
        {
          kind: 'run',
          bin: 'php',
          args: ['artisan', ...args, '--no-interaction'],
          cwd: ctx.appDir,
          touches: ['app', 'database', 'tests', 'bootstrap/providers.php'].map((p) => join(ctx.appDir, p)),
          creates: [file],
          expect,
        },
      ];
    };
    const mongo = Object.values(ctx.app.recipes).some((r) => r.options['orm'] === 'laravel-mongodb');
    if (req.fields.length > 0) return withFields(req, ctx, c, { make, mongo, style });
    const makeModel = async (): Promise<Operation[]> => {
      const operations = await make(c.model, ['make:model', c.model, '--migration'], 'model and migration');
      if (!mongo || operations.every((o) => o.kind === 'note')) return operations;
      const from = 'use Illuminate\\Database\\Eloquent\\Model;';
      const to = 'use MongoDB\\Laravel\\Eloquent\\Model;';
      return [
        ...operations,
        {
          kind: 'patch',
          path: fileOf(ctx, c.model),
          label: 'extend the MongoDB model',
          apply: (current) =>
            current.includes(from)
              ? { status: 'changed', content: current.replace(from, () => to) }
              : { status: 'cannot-apply', reason: 'its Model import looks different', manualStep: to },
        },
      ];
    };
    const test = req.tests ? ['--test'] : [];

    switch (req.kind) {
      case 'model':
        return makeModel();
      case 'service':
        return make(c.service, ['make:class', c.service], 'plain service class');
      case 'controller':
        return make(c.controller, ['make:controller', c.controller, style, ...test], 'controller');
      case 'module':
        if (ctx.app.structure !== 'modular') {
          throw new UsageError(
            `${ctx.app.id} does not use the modular structure, and Laravel has no modules of its own.`,
            'Generate a resource instead, or create the app with --structure modular.',
          );
        }
        return make(
          c.provider,
          ['make:provider', c.provider],
          'module service provider, registered in bootstrap/providers.php',
        );
      case 'resource':
        return [
          ...(await makeModel()),
          ...(await make(
            c.controller,
            ['make:controller', c.controller, style, `--model=${c.model}`, '--requests', ...test],
            'controller and 2 form requests',
          )),
        ];
    }
  },
};

const routeAnchor: GeneratorStrategy = {
  id: 'laravel-route',
  tier: 3,
  covers: ['register'],
  supports: async (req) => req.kind === 'resource',
  async plan(req, ctx) {
    const controller = classes(req, ctx).controller.replaceAll('/', '\\');
    const method = ctx.app.role === 'api' ? 'apiResource' : 'resource';
    const line = `Route::${method}('${plural(req.name)}', \\${controller}::class);`;
    return [
      {
        kind: 'patch',
        path: join(ctx.appDir, ...routeFile(ctx).split('/')),
        label: line,
        apply: (current) => insertAtAnchor(current, ROUTE_ANCHOR, line),
      },
    ];
  },
};

export const laravelGenerators: GeneratorStrategy[] = [artisan, routeAnchor];
