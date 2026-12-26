import { join } from 'node:path';
import ejs from 'ejs';
import type { AppContext, FrameworkAdapter } from '../core/contracts/adapter.js';
import type { Operation } from '../core/contracts/operations.js';
import type { PatchSpec, Recipe, RecipeImplementation } from '../core/contracts/recipe.js';
import { UsageError } from '../core/errors.js';
import { manifestOperation } from '../core/manifest/store.js';
import { insertAtAnchor } from '../core/patch/anchor.js';
import { ensureLines } from '../core/patch/lines.js';
import { renderTemplate } from '../core/template.js';
import { nestModulePatcher } from '../patchers/ts-morph.js';
import { fillLogin, servers } from './db/local.js';

/** Turns a recipe into operations. Paths in recipes are relative to the app. */
export async function planRecipe(
  recipe: Recipe,
  impl: RecipeImplementation,
  adapter: FrameworkAdapter,
  ctx: AppContext,
  opts: { replaceEnv: boolean },
): Promise<Operation[]> {
  if (recipe.kind === 'database') {
    const other = Object.keys(ctx.app.recipes).find((id) => id.startsWith('db:') && id !== recipe.id);
    if (other) {
      throw new UsageError(
        `${ctx.app.id} already uses ${other}.`,
        'Switching databases is not automated. Undo the first one with "joinends rollback", or change the files by hand.',
      );
    }
  }

  const inApp = (path: string): string => join(ctx.appDir, ...path.split('/'));
  const local = ctx.manifest.layout.compose && servers[recipe.id] !== undefined;
  const fill = (key: string, value: string): string => (local ? fillLogin(recipe.id, key, value) : value);
  const { url: rawUrl = '', ...options } = impl.options;
  const url = fill('', rawUrl);
  const values = await adapter.templateData(ctx);
  // Server code reads variables from process.env, unless the framework has its own module for them.
  const envImport = (...keys: string[]): string =>
    values['envFrom'] ? `import { ${keys.join(', ')} } from '${values['envFrom']}';\n` : '';
  const data = { serverEnv: 'process.env.', ...values, envImport, app: ctx.app, options: { ...options, url } };
  const operations: Operation[] = (await adapter.addPackages(ctx, impl.packages)).map((o) =>
    o.kind === 'run' && impl.installHint ? { ...o, failureHint: impl.installHint } : o,
  );

  for (const file of impl.files) {
    const to = (await adapter.mapPath?.(ctx, file.to)) ?? file.to;
    operations.push({
      kind: 'write',
      path: inApp(to),
      content: await renderTemplate(file.template, data),
      ifExists: 'skip',
    });
  }
  if (impl.options['dbFile']) {
    operations.push(ensureLines(inApp('.gitignore'), 'ignore the local database file', [`${impl.options['dbFile']}*`]));
  }
  for (const spec of impl.patches) operations.push(await planPatch(spec, adapter, ctx, inApp(spec.file)));
  if (impl.env.length > 0) {
    operations.push({
      kind: 'env',
      path: inApp('.env.example'),
      heading: recipe.title,
      replaceExisting: opts.replaceEnv,
      entries: impl.env.map((v) => ({
        key: v.exposure === 'client' ? `${adapter.clientEnvPrefix ?? ''}${v.key}` : v.key,
        placeholder: fill(v.key, v.placeholder),
        ...(v.comment ? { comment: v.comment } : {}),
      })),
    });
  }
  operations.push(
    ...(adapter.listEnv?.(
      ctx.appDir,
      impl.env.map((v) => (v.exposure === 'client' ? `${adapter.clientEnvPrefix ?? ''}${v.key}` : v.key)),
    ) ?? []),
  );
  operations.push(...((await recipe.hooks?.[impl.id]?.(ctx, url)) ?? []));
  operations.push(
    manifestOperation(ctx.root, `record ${recipe.id} for ${ctx.app.id}`, (m) => {
      const app = m.apps.find((a) => a.id === ctx.app.id);
      if (app) app.recipes[recipe.id] = { version: recipe.version, implementation: impl.id, options };
    }),
    ...impl.nextSteps.map(
      (text): Operation => ({ kind: 'note', level: 'todo', text: `${ctx.app.id}: ${ejs.render(text, data)}` }),
    ),
    { kind: 'note', level: 'info', text: `${recipe.title} docs:`, url: impl.docsUrl },
  );
  return operations;
}

async function planPatch(
  spec: PatchSpec,
  adapter: FrameworkAdapter,
  ctx: AppContext,
  path: string,
): Promise<Operation> {
  if (spec.type === 'anchor') {
    return {
      kind: 'patch',
      path,
      label: spec.insert,
      apply: (current) => insertAtAnchor(current, spec.anchor, spec.insert),
    };
  }
  const { ext = '' } = await adapter.templateData(ctx);
  return {
    kind: 'patch',
    path,
    label: `add ${spec.symbol} to ${spec.array}`,
    apply: (current) =>
      nestModulePatcher.apply(current, {
        array: spec.array,
        expression: spec.symbol,
        imports: [{ name: spec.symbol, from: `${spec.from}${ext}` }],
      }),
  };
}
