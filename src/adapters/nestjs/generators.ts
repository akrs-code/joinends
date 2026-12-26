import { join, posix } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import { refuseFields } from '../../core/contracts/field.js';
import type { GenerateRequest, GeneratorStrategy } from '../../core/contracts/generator.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { renderTemplate } from '../../core/template.js';
import { type NestModuleEdit, nestModulePatcher, withImports } from '../../patchers/ts-morph.js';
import { MONGOOSE_NAMES } from '../_shared/fields-js.js';
import { addJsPackages, importExtension, localBin, packageFiles } from '../_shared/js.js';
import { kebab, pascal, plural, singular, snake } from '../_shared/names.js';
import { fieldData } from './fields.js';

/** Folder of a feature, relative to src/, which is what the Nest CLI expects. */
function featurePath(ctx: AppContext, feature: string): string {
  const base = ctx.app.structure === 'modular' ? (ctx.app.modulesDir ?? 'src/modules').replace(/^src\/?/, '') : '';
  return posix.join(base, kebab(feature));
}

const ormOf = (ctx: AppContext): string | undefined =>
  Object.entries(ctx.app.recipes).find(([id]) => id.startsWith('db:'))?.[1].options['orm'];
const usesOrm = (ctx: AppContext): boolean => ['typeorm', 'mongoose'].includes(ormOf(ctx) ?? '');

interface Target {
  schematic: string;
  /** Path given to the Nest CLI. */
  path: string;
  flat: boolean;
  /** Main file, relative to src/. */
  file: string;
}

function target(req: GenerateRequest, ctx: AppContext): Target {
  const name = kebab(req.name);
  if (req.kind === 'resource' || req.kind === 'module') {
    const path = req.feature ? posix.join(featurePath(ctx, req.feature), name) : featurePath(ctx, name);
    return { schematic: req.kind, path, flat: false, file: posix.join(path, `${name}.module.ts`) };
  }
  const path = posix.join(featurePath(ctx, req.feature ?? name), name);
  return { schematic: req.kind, path, flat: true, file: `${path}.${req.kind}.ts` };
}

const nestCli: GeneratorStrategy = {
  id: 'nest-cli',
  tier: 1,
  covers: ['files', 'register'],
  supports: async (req) => req.kind !== 'model',
  async plan(req, ctx): Promise<Operation[]> {
    const t = target(req, ctx);
    const main = join(ctx.appDir, 'src', t.file);
    if (await ctx.exists(main))
      return [{ kind: 'note', level: 'info', text: `src/${t.file} already exists, so nothing was generated.` }];

    const args = ['generate', t.schematic, t.path];
    if (t.flat) args.push('--flat');
    if (req.kind === 'resource') args.push('--type', 'rest', '--crud');
    if (req.kind !== 'module') args.push(req.tests ? '--spec' : '--no-spec');
    const command = localBin(ctx.app.packageManager, 'nest', args);
    return [
      // The resource schematic installs this itself, with the wrong package manager in some cases.
      ...(req.kind === 'resource' ? await addJsPackages(ctx, { runtime: ['@nestjs/mapped-types'], dev: [] }) : []),
      {
        kind: 'run',
        ...command,
        cwd: ctx.appDir,
        touches: [join(ctx.appDir, 'src'), ...packageFiles(ctx)],
        previewArgs: [...command.args, '--dry-run'],
      },
      ...(req.kind === 'resource' && req.fields.length > 0 ? await fillResource(req, ctx, t.path) : []),
    ];
  },
};

async function templateData(req: GenerateRequest, ctx: AppContext) {
  const orm = ormOf(ctx);
  const single = singular(req.name);
  const dialect = Object.entries(ctx.app.recipes).find(([id]) => id.startsWith('db:'))?.[1].options['dialect'] ?? '';
  if (orm === 'mongoose') refuseFields(req.fields, MONGOOSE_NAMES, 'Mongoose uses it itself');
  return {
    orm: orm ?? 'none',
    dialect,
    cls: pascal(single),
    single,
    table: snake(plural(single)),
    ext: await importExtension(ctx),
    ...fieldData(req.fields, dialect),
  };
}

/** Replaces the placeholders that the Nest CLI wrote a moment ago with code for these fields. */
async function fillResource(req: GenerateRequest, ctx: AppContext, folder: string): Promise<Operation[]> {
  const own = kebab(req.name);
  const data = { ...(await templateData(req, ctx)), own, many: pascal(req.name) };
  const { single, cls, orm, ext } = data;
  const at = (file: string): string => join(ctx.appDir, 'src', ...folder.split('/'), file);
  const fill = async (file: string, template: string): Promise<Operation> => ({
    kind: 'write',
    path: at(file),
    content: await renderTemplate(`nest/${template}.ts.ejs`, data),
    ifExists: 'replace',
  });
  const operations: Operation[] = [
    ...(await addJsPackages(ctx, { runtime: ['class-validator@^0.15', 'class-transformer@^0.5'], dev: [] })),
    await fill(`dto/create-${single}.dto.ts`, 'create-dto'),
    await fill(`dto/update-${single}.dto.ts`, 'update-dto'),
    await fill(`entities/${single}.entity.ts`, 'entity'),
  ];
  if (!usesOrm(ctx)) {
    operations.push(
      { kind: 'patch', path: at(`${own}.controller.ts`), label: 'check every body', apply: checkBodies },
      {
        kind: 'note',
        level: 'todo',
        text: `src/${folder}/${own}.service.ts still has the placeholder answers of the Nest CLI, because this app has no database. Add one first with "joinends add db:..." to get working ones.`,
      },
    );
    return operations;
  }
  operations.push(await fill(`${own}.service.ts`, 'service'), await fill(`${own}.controller.ts`, 'controller'));
  if (req.tests)
    operations.push(
      await fill(`${own}.service.spec.ts`, 'service.spec'),
      await fill(`${own}.controller.spec.ts`, 'controller.spec'),
    );
  operations.push({
    kind: 'patch',
    path: at(`${own}.module.ts`),
    label: `register the ${cls} entity`,
    apply: (current) => nestModulePatcher.apply(current, forFeature(orm, cls, `./entities/${single}.entity${ext}`)),
  });
  if (orm === 'typeorm') operations.push(...(await migrationSteps(ctx, `add-${own}`)));
  return operations;
}

const VALIDATE = '@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))';
function checkBodies(source: string): PatchResult {
  if (source.includes('ValidationPipe')) return { status: 'already-applied' };
  if (!source.includes('\n@Controller('))
    return {
      status: 'cannot-apply',
      reason: 'it looks different than expected',
      manualStep: `Add ${VALIDATE} above @Controller().`,
    };
  return {
    status: 'changed',
    content: withImports(
      source.replace('\n@Controller(', () => `\n${VALIDATE}\n@Controller(`),
      ['UsePipes', 'ValidationPipe'].map((name) => ({ name, from: '@nestjs/common' })),
    ),
  };
}

/** TypeORM compares the entities with the database and writes the migration itself. */
async function migrationSteps(ctx: AppContext, name: string): Promise<Operation[]> {
  const run = (args: string[]): string => {
    const command = localBin(ctx.app.packageManager, 'typeorm', args);
    return `"${[command.bin, ...command.args].join(' ')}"`;
  };
  const source = 'dist/database/data-source.js';
  const dialect = Object.entries(ctx.app.recipes).find(([id]) => id.startsWith('db:'))?.[1].options['dialect'];
  return [
    {
      kind: 'write',
      path: join(ctx.appDir, 'src', 'database', 'data-source.ts'),
      content: await renderTemplate('nest/data-source.ts.ejs', { dialect }),
      ifExists: 'skip',
    },
    {
      kind: 'note',
      level: 'todo',
      text: `To create the table, run these in ${ctx.app.path}/, with the database running:\n1. the "build" script\n2. ${run(['migration:generate', '-d', source, `src/database/migrations/${name}`])}\n3. the "build" script again\n4. ${run(['migration:run', '-d', source])}`,
    },
  ];
}

function forFeature(orm: string | undefined, cls: string, from: string): NestModuleEdit {
  return orm === 'mongoose'
    ? {
        array: 'imports',
        expression: `MongooseModule.forFeature([{ name: ${cls}.name, schema: ${cls}Schema }])`,
        imports: [
          { name: 'MongooseModule', from: '@nestjs/mongoose' },
          { name: cls, from },
          { name: `${cls}Schema`, from },
        ],
      }
    : {
        array: 'imports',
        expression: `TypeOrmModule.forFeature([${cls}])`,
        imports: [
          { name: 'TypeOrmModule', from: '@nestjs/typeorm' },
          { name: cls, from },
        ],
      };
}

/** Path of the entity file, relative to src/. */
const entityPath = (req: GenerateRequest, ctx: AppContext): string =>
  posix.join(
    featurePath(ctx, req.feature ?? plural(singular(req.name))),
    'entities',
    `${singular(req.name)}.entity.ts`,
  );

function entitySource(req: GenerateRequest, ctx: AppContext): string {
  const name = singular(req.name);
  const cls = pascal(name);
  const orm = ormOf(ctx);
  const lines =
    orm === 'mongoose'
      ? [
          `import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';`,
          `import type { HydratedDocument } from 'mongoose';`,
          '',
          '@Schema({ timestamps: true })',
          `export class ${cls} {`,
          '  @Prop({ required: true })',
          '  name: string;',
          '}',
          '',
          `export type ${cls}Document = HydratedDocument<${cls}>;`,
          `export const ${cls}Schema = SchemaFactory.createForClass(${cls});`,
        ]
      : orm === 'typeorm'
        ? [
            `import { Entity, PrimaryGeneratedColumn } from 'typeorm';`,
            '',
            `@Entity('${plural(name).replaceAll('-', '_')}')`,
            `export class ${cls} {`,
            '  @PrimaryGeneratedColumn()',
            '  id: number;',
            '}',
          ]
        : [`export class ${cls} {`, '  id: number;', '}'];
  return `${lines.join('\n')}\n`;
}

/**
 * "nest generate resource" leaves an empty class in the entity file. The ORM can't use it,
 * so "empty" files are filled in and files with other code are left to the user.
 */
async function entityState(req: GenerateRequest, ctx: AppContext): Promise<'missing' | 'empty' | 'ready' | 'custom'> {
  const file = join(ctx.appDir, 'src', entityPath(req, ctx));
  if (!(await ctx.exists(file))) return 'missing';
  const source = (await ctx.read(file)) ?? '';
  const cls = pascal(singular(req.name));
  if (new RegExp(`^\\s*export class ${cls} \\{\\s*\\}\\s*$`).test(source)) return 'empty';
  if (ormOf(ctx) === 'mongoose') return source.includes(`${cls}Schema`) ? 'ready' : 'custom';
  if (ormOf(ctx) === 'typeorm') return source.includes('@Entity(') ? 'ready' : 'custom';
  return 'ready';
}

/** The Nest CLI has no entity generator that knows about the ORM. */
const entityTemplate: GeneratorStrategy = {
  id: 'nest-entity',
  tier: 3,
  covers: ['files'],
  supports: async (req) => req.kind === 'model',
  async plan(req, ctx) {
    const path = join(ctx.appDir, 'src', entityPath(req, ctx));
    const content =
      req.fields.length > 0
        ? await renderTemplate('nest/entity.ts.ejs', await templateData(req, ctx))
        : entitySource(req, ctx);
    if ((await entityState(req, ctx)) !== 'empty') return [{ kind: 'write', path, content, ifExists: 'skip' }];
    return [
      {
        kind: 'patch',
        path,
        label: `turn the empty class into a ${ormOf(ctx) ?? 'plain'} entity`,
        apply: () => ({ status: 'changed', content }),
      },
    ];
  },
};

const entityRegistration: GeneratorStrategy = {
  id: 'nest-entity-registration',
  tier: 2,
  patcher: 'ts-morph',
  covers: ['register'],
  supports: async (req, ctx) => req.kind === 'model' && usesOrm(ctx),
  async plan(req, ctx) {
    const name = singular(req.name);
    const cls = pascal(name);
    const feature = kebab(req.feature ?? plural(name));
    const folder = featurePath(ctx, feature);
    const path = join(ctx.appDir, 'src', folder, `${feature}.module.ts`);
    if (!(await ctx.exists(path))) {
      return [
        {
          kind: 'note',
          level: 'todo',
          text: `src/${folder} has no module yet, so ${cls} is not registered. Run "joinends g module ${feature} --app ${ctx.app.id}", then this command again.`,
        },
      ];
    }
    if ((await entityState(req, ctx)) === 'custom') {
      const needs = ormOf(ctx) === 'mongoose' ? `an exported ${cls}Schema` : 'the @Entity() decorator';
      return [
        {
          kind: 'note',
          level: 'todo',
          text: `src/${entityPath(req, ctx)} has your own code but not ${needs}. Add it, then run this command again to register ${cls}.`,
        },
      ];
    }
    const ext = await importExtension(ctx);
    return [
      {
        kind: 'patch',
        path,
        label: `register the ${cls} entity`,
        apply: (current) =>
          nestModulePatcher.apply(current, forFeature(ormOf(ctx), cls, `./entities/${name}.entity${ext}`)),
      },
    ];
  },
};

export const nestGenerators: GeneratorStrategy[] = [nestCli, entityRegistration, entityTemplate];
