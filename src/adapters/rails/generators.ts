import { join } from 'node:path';
import { type Field, INTEGER_MAX, isWords, maxLength, refuseFields, sample } from '../../core/contracts/field.js';
import type { GenerateRequest, GeneratorStrategy } from '../../core/contracts/generator.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { UsageError } from '../../core/errors.js';
import { pascal, plural, singular, snake } from '../_shared/names.js';
import { needsInstall, railsCommand } from './index.js';

/** The file that shows whether this was generated before. `rails generate` refuses with exit code 0. */
function target(req: GenerateRequest): { args: string[]; file: string } {
  const one = snake(singular(req.name));
  const many = snake(plural(req.name));
  if (req.kind === 'resource')
    return { args: ['scaffold', pascal(one)], file: `app/controllers/${many}_controller.rb` };
  if (req.kind === 'model') return { args: ['model', pascal(one)], file: `app/models/${one}.rb` };
  return { args: ['controller', pascal(req.name), 'index'], file: `app/controllers/${snake(req.name)}_controller.rb` };
}

/** Fields the way Rails writes them. The "!" adds NOT NULL, which MongoDB does not have. */
const columns = (fields: readonly Field[], mongoid: boolean): string[] =>
  fields.map((f) => `${snake(f.name)}:${f.type === 'number' ? 'float' : f.type}${f.required && !mongoid ? '!' : ''}`);

function validation(field: Field): string {
  const rules = isWords(field)
    ? [...(field.required ? ['presence: true'] : []), `length: { maximum: ${maxLength(field)} }`]
    : field.type === 'integer'
      ? [`numericality: { only_integer: true, in: -${INTEGER_MAX}..${INTEGER_MAX} }`]
      : field.type === 'number'
        ? ['numericality: true']
        : field.type === 'boolean'
          ? ['inclusion: [ true, false ]']
          : ['presence: true'];
  const needed = field.required || isWords(field) || field.type === 'integer' || field.type === 'number';
  return needed
    ? `  validates :${snake(field.name)}, ${rules.join(', ')}${field.required ? '' : ', allow_nil: true'}\n`
    : '';
}

export function addValidations(source: string, fields: readonly Field[]): PatchResult {
  const lines = fields.map(validation).join('');
  if (lines === '' || source.includes('validates :')) return { status: 'already-applied' };
  const end = source.lastIndexOf('\nend');
  if (end < 0)
    return {
      status: 'cannot-apply',
      reason: 'it looks different than expected',
      manualStep: `Add these lines:\n${lines.trimEnd()}`,
    };
  const body = source.slice(0, end + 1);
  return {
    status: 'changed',
    content: `${body}${/^class .*\n$/m.test(body) && body.trimEnd().includes('\n') ? '\n' : ''}${lines}${source.slice(end + 1)}`,
  };
}

const rubyBody = (fields: readonly Field[]): string =>
  fields.map((f) => `${snake(f.name)}: ${JSON.stringify(sample(f))}`).join(', ');

/** `rails generate` writes the files and adds the routes. */
const railsGenerate: GeneratorStrategy = {
  id: 'rails-generate',
  tier: 1,
  covers: ['files', 'register'],
  supports: async () => true,
  async plan(req, ctx): Promise<Operation[]> {
    if (req.feature) throw new UsageError('Rails keeps each kind of code in one folder, so --feature does not apply.');
    if (req.kind === 'module')
      throw new UsageError('Rails has no modules of the kind joinends generates.', 'Generate a resource instead.');
    if (req.kind === 'service') {
      const name = snake(req.name);
      return [
        {
          kind: 'write',
          path: join(ctx.appDir, 'app', 'services', `${name}_service.rb`),
          content: `class ${pascal(req.name)}Service\n  def call\n  end\nend\n`,
          ifExists: 'skip',
        },
      ];
    }
    if (await needsInstall(ctx))
      throw new UsageError(
        `The gems of ${ctx.app.id} are not installed yet.`,
        `Run "bundle install" in ${ctx.app.path}/ first.`,
      );
    const { args, file } = target(req);
    if (await ctx.exists(join(ctx.appDir, ...file.split('/'))))
      return [
        { kind: 'note', level: 'info', text: `${ctx.app.path}/${file} already exists, so nothing was generated.` },
      ];
    const mongoid = Object.values(ctx.app.recipes).some((r) => r.options['orm'] === 'mongoid');
    refuseFields(req.fields, ['created-at', 'updated-at'], 'the model gets that field already');
    const command = railsCommand([
      'generate',
      ...args,
      ...columns(req.fields, mongoid),
      ...(req.tests ? [] : ['--no-test-framework']),
    ]);
    const migrates = req.kind !== 'controller' && !mongoid;
    const model = pascal(singular(req.name));
    return [
      {
        kind: 'run',
        ...command,
        cwd: ctx.appDir,
        touches: ['app', 'config/routes.rb', 'db', 'test'].map((p) => join(ctx.appDir, ...p.split('/'))),
        previewArgs: [...command.args, '--pretend'],
        creates: [join(ctx.appDir, ...file.split('/'))],
      },
      ...(req.fields.length > 0
        ? [
            {
              kind: 'patch' as const,
              path: join(ctx.appDir, 'app', 'models', `${snake(singular(req.name))}.rb`),
              label: 'check the fields',
              apply: (current: string) => addValidations(current, req.fields),
            },
          ]
        : []),
      ...(mongoid && req.kind === 'resource' && req.tests
        ? [
            {
              kind: 'patch' as const,
              path: join(ctx.appDir, 'test', 'controllers', `${snake(plural(req.name))}_controller_test.rb`),
              label: 'create the test record without a fixture',
              apply: (current: string): PatchResult =>
                /= \w+\(:one\)/.test(current)
                  ? {
                      status: 'changed',
                      content: current.replace(
                        /= \w+\(:one\)/,
                        `= ${model}.create!${req.fields.length > 0 ? `(${rubyBody(req.fields)})` : ''}`,
                      ),
                    }
                  : { status: 'already-applied' },
            },
          ]
        : []),
      ...(migrates
        ? [
            {
              kind: 'note' as const,
              level: 'todo' as const,
              text: `${req.fields.length > 0 ? 'To create the table,' : `Add the columns you need to the new file in ${ctx.app.path}/db/migrate, then`} run "ruby bin/rails db:prepare db:migrate" in ${ctx.app.path}/.`,
            },
          ]
        : []),
    ];
  },
};

export const railsGenerators: GeneratorStrategy[] = [railsGenerate];
