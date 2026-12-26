import { join } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import { type Field, isWords, maxLength, refuseFields, sample } from '../../core/contracts/field.js';
import { fieldsOf, type GenerateRequest, type GeneratorStrategy } from '../../core/contracts/generator.js';
import type { Operation } from '../../core/contracts/operations.js';
import { addImport, addToList } from '../../core/patch/python.js';
import { applyAll, edited } from '../../core/patch/result.js';
import { renderTemplate } from '../../core/template.js';
import { kebab, pascal, plural, singular, snake } from '../_shared/names.js';
import { pythonPackages } from '../_shared/python.js';
import { addRoute, configFile } from './index.js';

function names(req: GenerateRequest) {
  const one = singular(req.name);
  const ownApp = req.kind === 'resource' || req.kind === 'module' || req.kind === 'model';
  return {
    model: pascal(one),
    file: snake(one),
    /** The Django app that holds the code. */
    feature: snake(req.feature ?? (req.kind === 'module' ? req.name : ownApp ? plural(req.name) : req.name)),
    route: kebab(plural(req.name)),
  };
}

function modelField(field: Field): string {
  const type = {
    string: 'CharField',
    text: 'TextField',
    integer: 'IntegerField',
    number: 'FloatField',
    boolean: 'BooleanField',
    date: 'DateField',
    datetime: 'DateTimeField',
  }[field.type];
  const settings = [
    ...(isWords(field) ? [`max_length=${maxLength(field)}`] : []),
    ...(field.required ? [] : ['null=True', 'blank=True']),
  ];
  return `${snake(field.name)} = models.${type}(${settings.join(', ')})`;
}

const pythonValue = (value: string | number | boolean): string =>
  typeof value === 'boolean' ? (value ? 'True' : 'False') : JSON.stringify(value);

function fieldData(fields: readonly Field[]) {
  const title = fields.find((f) => f.type === 'string' && f.required);
  const first = title ?? fields.find((f) => isWords(f) || f.type === 'integer' || f.type === 'number') ?? fields[0];
  return {
    fields: fields.map(modelField),
    title: title ? `self.${snake(title.name)}` : 'f"{self._meta.verbose_name} {self.pk}"',
    keys: fields.map((f) => `"${snake(f.name)}"`).join(', '),
    body: `{${fields.map((f) => `"${snake(f.name)}": ${pythonValue(sample(f))}`).join(', ')}}`,
    checked: first ? { key: snake(first.name), value: pythonValue(sample(first)) } : undefined,
    required: fields.some((f) => f.required),
  };
}

/** `startapp` writes files that hold only a comment. Those can be filled in; anything else is added to. */
const appendCode = (
  current: string,
  marker: RegExp,
  stub: string,
  code: string,
  imports: [string, string?][],
  gap = '\n\n\n',
) => {
  if (marker.test(current)) return edited(current, current);
  const body = current
    .replace(stub, '')
    .replace(/^from django\.shortcuts import render\n/m, (l) => (current.includes('render(') ? l : ''));
  const text = `${body.trimEnd()}${/register\(/.test(body) || gap !== '\n' ? gap : '\n\n'}${code.trim()}\n`;
  return edited(
    current,
    imports
      .reduce((s, [module, name]) => addImport(s, module, name), text)
      .replace(/^\n+/, '')
      .replace(/\n{4,}/g, '\n\n\n'),
  );
};

async function startApp(ctx: AppContext, feature: string): Promise<Operation[]> {
  if (await ctx.exists(join(ctx.appDir, feature, 'apps.py'))) return [];
  return [
    {
      kind: 'run',
      bin: 'uv',
      args: ['run', 'python', 'manage.py', 'startapp', feature],
      cwd: ctx.appDir,
      touches: [join(ctx.appDir, feature)],
      creates: [join(ctx.appDir, feature, 'apps.py')],
      expect: `the Django app ${feature}/`,
    },
  ];
}

const files: GeneratorStrategy = {
  id: 'django-files',
  tier: 1,
  covers: ['files'],
  supports: async () => true,
  async plan(req, ctx) {
    const fields = fieldsOf(req);
    refuseFields(fields, ['created-at'], 'the model gets that field already');
    refuseFields(
      fields,
      [
        'check',
        'refresh-from-db',
        'unique-error-message',
        'date-error-message',
        'get-deferred-fields',
        'arefresh-from-db',
        'adelete',
        'asave',
        'save-base',
      ],
      'Django uses it itself',
    );
    const n = { ...names(req), ...fieldData(fields) };
    const at = (file: string): string => join(ctx.appDir, n.feature, file);
    const operations = await startApp(ctx, n.feature);
    const mongodb = (await pythonPackages(ctx, ctx.appDir)).has('django-mongodb-backend');
    const model = async (): Promise<Operation[]> => [
      {
        kind: 'patch',
        path: at('models.py'),
        label: `add ${n.model}`,
        apply: (current) =>
          appendCode(current, new RegExp(`^class ${n.model}\\b`, 'm'), '# Create your models here.', code.model, [
            ['django.db', 'models'],
          ]),
      },
      {
        kind: 'patch',
        path: at('admin.py'),
        label: `show ${n.model} in the admin site`,
        apply: (current) =>
          appendCode(
            current,
            new RegExp(`register\\(${n.model}\\b`),
            '# Register your models here.',
            `admin.site.register(${n.model})`,
            [
              ['django.contrib', 'admin'],
              ['.models', n.model],
            ],
            '\n',
          ),
      },
    ];
    const code = { model: await renderTemplate('django/model.py.ejs', n) };

    switch (req.kind) {
      case 'module':
        break;
      case 'model':
        operations.push(...(await model()));
        break;
      case 'service':
        operations.push({
          kind: 'write',
          path: at(`${snake(req.name)}_service.py`),
          content: `class ${pascal(req.name)}Service:\n    pass\n`,
          ifExists: 'skip',
        });
        break;
      case 'controller':
        operations.push({
          kind: 'write',
          path: at(`${snake(req.name)}_view.py`),
          content: await renderTemplate('django/view.py.ejs', { name: pascal(req.name) }),
          ifExists: 'skip',
        });
        break;
      case 'resource': {
        const view = await renderTemplate('django/viewset.py.ejs', n);
        operations.push(
          ...(await model()),
          {
            kind: 'patch',
            path: at('serializers.py'),
            label: `add ${n.model}Serializer`,
            createWith: '',
            apply: async (current) =>
              appendCode(
                current,
                new RegExp(`^class ${n.model}Serializer\\b`, 'm'),
                '',
                await renderTemplate('django/serializer.py.ejs', { ...n, mongodb }),
                [
                  ['rest_framework', 'serializers'],
                  ['.models', n.model],
                ],
              ),
          },
          {
            kind: 'patch',
            path: at('views.py'),
            label: `add ${n.model}ViewSet`,
            apply: (current) =>
              appendCode(current, new RegExp(`^class ${n.model}ViewSet\\b`, 'm'), '# Create your views here.', view, [
                ['rest_framework', 'viewsets'],
                ['.models', n.model],
                ['.serializers', `${n.model}Serializer`],
              ]),
          },
          ...(req.tests
            ? [
                {
                  kind: 'patch' as const,
                  path: at('tests.py'),
                  label: `test /${n.route}/`,
                  apply: async (current: string) =>
                    appendCode(
                      current,
                      new RegExp(`^class ${n.model}ApiTests\\b`, 'm'),
                      '# Create your tests here.',
                      await renderTemplate('django/tests.py.ejs', n),
                      [
                        ['django.test', 'TestCase'],
                        ['.models', n.model],
                      ],
                    ),
                },
              ]
            : []),
        );
      }
    }
    if (req.kind === 'model' || req.kind === 'resource') {
      operations.push({
        kind: 'note',
        level: 'todo',
        text: `${req.fields.length > 0 ? 'To create the table,' : `Add the fields you need to ${n.feature}/models.py, then`} run "uv run python manage.py makemigrations" and "uv run python manage.py migrate" in ${ctx.app.path}/.`,
      });
    }
    return operations;
  },
};

const register: GeneratorStrategy = {
  id: 'django-register',
  tier: 2,
  patcher: 'python-lists',
  covers: ['register'],
  supports: async () => true,
  async plan(req, ctx) {
    const n = names(req);
    const operations: Operation[] = [
      {
        kind: 'patch',
        path: await configFile(ctx, 'settings.py'),
        label: `add ${n.feature} to INSTALLED_APPS`,
        apply: (current) =>
          applyAll(current, [
            (s) =>
              new RegExp(`["']${n.feature}\\.apps\\.`).test(s)
                ? { status: 'already-applied' }
                : addToList(s, 'INSTALLED_APPS', `"${n.feature}"`),
          ]),
      },
    ];
    if (req.kind === 'resource') {
      const cls = `${n.model}ViewSet`;
      operations.push(
        {
          kind: 'patch',
          path: join(ctx.appDir, n.feature, 'urls.py'),
          label: `route /${n.route}/`,
          createWith:
            'from rest_framework.routers import DefaultRouter\n\nrouter = DefaultRouter()\n\nurlpatterns = router.urls\n',
          apply(current) {
            const line = `router.register("${n.route}", ${cls})`;
            if (current.includes(line)) return { status: 'already-applied' };
            if (!current.includes('\nurlpatterns = router.urls'))
              return {
                status: 'cannot-apply',
                reason: 'it does not use a router the way joinends writes it',
                manualStep: `Register ${cls} at "${n.route}".`,
              };
            const next = current.replace(
              /\n+urlpatterns = router\.urls/,
              () => `\n${line}\n\nurlpatterns = router.urls`,
            );
            return { status: 'changed', content: addImport(next, '.views', cls) };
          },
        },
        {
          kind: 'patch',
          path: await configFile(ctx, 'urls.py'),
          label: `include ${n.feature}.urls`,
          apply: (current) =>
            addRoute(current, `path("", include("${n.feature}.urls"))`, [{ module: 'django.urls', name: 'include' }]),
        },
      );
    }
    if (req.kind === 'controller') {
      const cls = `${pascal(req.name)}View`;
      operations.push({
        kind: 'patch',
        path: await configFile(ctx, 'urls.py'),
        label: `route /${kebab(req.name)}/`,
        apply: (current) =>
          addRoute(current, `path("${kebab(req.name)}/", ${cls}.as_view())`, [
            { module: `${n.feature}.${snake(req.name)}_view`, name: cls },
          ]),
      });
    }
    return operations;
  },
};

export const djangoGenerators: GeneratorStrategy[] = [files, register];
