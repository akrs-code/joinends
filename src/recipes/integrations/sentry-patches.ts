import { readEnvFile } from '../../adapters/django/index.js';
import { SETUP_ANCHOR } from '../../adapters/go/index.js';
import type { PatchResult } from '../../core/contracts/operations.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { addGoImports, importing } from '../../core/patch/go.js';
import { addImport } from '../../core/patch/python.js';
import { applyAll, edited } from '../../core/patch/result.js';
import { addToArray } from '../../patchers/arrays.js';
import { addToSetting, editConfig, objectIn } from '../../patchers/config.js';
import { nestModulePatcher, withImports } from '../../patchers/ts-morph.js';

/** Changes that make each framework report its errors. All of them take the text of a file and return the new one. */

/** Puts an import above all others. Sentry has to start before the code it watches. */
export function importFirst(source: string, from: string): PatchResult {
  if (new RegExp(`import ['"]${from.replaceAll('.', '\\.')}['"]`).test(source)) return { status: 'already-applied' };
  const semicolon = /^import .*;[ \t]*$/m.test(source) ? ';' : '';
  // "use client" and the like have to stay the first line.
  const directive = /^(?:(['"])use \w+\1;?\n+)*/.exec(source)?.[0] ?? '';
  return { status: 'changed', content: `${directive}import '${from}'${semicolon}\n${source.slice(directive.length)}` };
}

export function vueMain(source: string): PatchResult {
  if (source.includes('startSentry(')) return { status: 'already-applied' };
  const created = /^(?:const|let) (\w+) = create(?:SSR)?App\(.*\)(;?)[ \t]*\n/m.exec(source);
  if (!created)
    return {
      status: 'cannot-apply',
      reason: 'the line that creates the app was not found',
      manualStep:
        'Import startSentry from ./integrations/sentry in main.ts and call startSentry(app) right after createApp().',
    };
  const semicolon = created[2] ?? '';
  const lines = source.replace(created[0], () => `${created[0]}startSentry(${created[1]})${semicolon}\n`).split('\n');
  const last = lines.findLastIndex((l) => /^import .* from /.test(l));
  lines.splice(last + 1, 0, `import { startSentry } from './integrations/sentry'${semicolon}`);
  return { status: 'changed', content: lines.join('\n') };
}

export function angularConfig(source: string): PatchResult {
  const result = addToArray(
    source,
    'providers',
    '{ provide: ErrorHandler, useValue: createErrorHandler() }',
    'createErrorHandler(',
  );
  if (result.status !== 'changed') return result;
  return {
    status: 'changed',
    content: withImports(result.content, [
      { name: 'ErrorHandler', from: '@angular/core' },
      { name: 'createErrorHandler', from: '@sentry/angular' },
    ]),
  };
}

export function nextConfig(source: string): PatchResult {
  if (source.includes('withSentryConfig')) return { status: 'already-applied' };
  const exported = /^export default (\w+)(;?)[ \t]*$/m.exec(source);
  if (!exported)
    return {
      status: 'cannot-apply',
      reason: 'the settings are not exported by name',
      manualStep:
        "Import withSentryConfig from '@sentry/nextjs/config' and export withSentryConfig(yourConfig, { silent: !process.env.CI }) instead of your config.",
    };
  const quote = /^import .*'/m.test(source) ? "'" : '"';
  const next = source.replace(
    exported[0],
    () => `export default withSentryConfig(${exported[1]}, { silent: !process.env.CI })${exported[2]}`,
  );
  return {
    status: 'changed',
    content: `import { withSentryConfig } from ${quote}@sentry/nextjs/config${quote}${exported[2]}\n${next}`,
  };
}

export const nuxtConfig = (source: string): PatchResult =>
  editConfig(
    source,
    'defineNuxtConfig',
    "Add '@sentry/nuxt/module' to modules, and sentryDsn: '' to runtimeConfig.public.",
    (options) => {
      const settings = objectIn(options, ['runtimeConfig', 'public']);
      if (!settings) return false;
      if (!settings.getProperty('sentryDsn')) settings.addPropertyAssignment({ name: 'sentryDsn', initializer: "''" });
      return addToSetting(options, 'modules', "'@sentry/nuxt/module'");
    },
  );

/** The plugin also picks the code that fits SvelteKit 3. Without it, the browser fails to start. */
export function svelteConfig(source: string): PatchResult {
  if (source.includes('sentrySvelteKit(')) return { status: 'already-applied' };
  const plugin = 'sentrySvelteKit({ autoUploadSourceMaps: false })';
  const from = '@sentry/sveltekit/vite';
  const result = editConfig(
    source,
    'defineConfig',
    `Import sentrySvelteKit from '${from}' and put ${plugin} first in plugins.`,
    (options) => addToSetting(options, 'plugins', plugin, true),
  );
  return result.status === 'changed'
    ? { status: 'changed', content: withImports(result.content, [{ name: 'sentrySvelteKit', from }]) }
    : result;
}

export const nestModule = (source: string): PatchResult =>
  applyAll(source, [
    (s) =>
      nestModulePatcher.apply(s, {
        array: 'imports',
        expression: 'SentryModule.forRoot()',
        imports: [{ name: 'SentryModule', from: '@sentry/nestjs/setup' }],
      }) as PatchResult,
    (s) =>
      nestModulePatcher.apply(s, {
        array: 'providers',
        expression: '{ provide: APP_FILTER, useClass: SentryGlobalFilter }',
        imports: [
          { name: 'APP_FILTER', from: '@nestjs/core' },
          { name: 'SentryGlobalFilter', from: '@sentry/nestjs/setup' },
        ],
      }) as PatchResult,
  ]);

/** Reports what the app's own error handler answers with a 500. */
export function expressApp(source: string): PatchResult {
  if (source.includes('@sentry/node')) return { status: 'already-applied' };
  const line = /^([ \t]*)if \(status >= 500\) console\.error\((\w+)\);[ \t]*$/m.exec(source);
  if (!line)
    return {
      status: 'cannot-apply',
      reason: 'the error handler looks different than expected',
      manualStep:
        "Import captureException from '@sentry/node' and call captureException(error) in your error handler, for errors that are not the caller's fault.",
    };
  const [all, indent = '', name = ''] = line;
  const next = source.replace(
    all,
    () =>
      `${indent}if (status >= 500) {\n${indent}  console.error(${name});\n${indent}  captureException(${name});\n${indent}}`,
  );
  return { status: 'changed', content: `import { captureException } from '@sentry/node';\n${next}` };
}

export function laravelApp(source: string): PatchResult {
  if (source.includes('Integration::handles(')) return { status: 'already-applied' };
  const handler = /->withExceptions\(function \(Exceptions \$exceptions\)[^{]*\{\n(?:[ \t]*\/\/[ \t]*\n)?/.exec(source);
  if (!handler)
    return {
      status: 'cannot-apply',
      reason: 'withExceptions() looks different than expected',
      manualStep: 'In withExceptions(), call \\Sentry\\Laravel\\Integration::handles($exceptions);',
    };
  const body = handler[0].replace(/[ \t]*\/\/[ \t]*\n$/, '');
  const next = source.replace(handler[0], () => `${body}        Integration::handles($exceptions);\n`);
  const uses = [...next.matchAll(/^use [\w\\]+;\n/gm)].at(-1);
  if (!uses)
    return {
      status: 'changed',
      content: next.replace('Integration::handles(', '\\Sentry\\Laravel\\Integration::handles('),
    };
  const at = uses.index + uses[0].length;
  return { status: 'changed', content: `${next.slice(0, at)}use Sentry\\Laravel\\Integration;\n${next.slice(at)}` };
}

export const djangoSettings = (source: string): PatchResult =>
  applyAll(source, [
    readEnvFile,
    (s) =>
      s.includes('sentry_sdk.init(')
        ? { status: 'already-applied' }
        : {
            status: 'changed',
            content: `${s.trimEnd()}\n\n\n# Error reports. Without a DSN, this does nothing. Reports leave out who the user is and what they sent.\nsentry_sdk.init(\n    dsn=os.environ.get("SENTRY_DSN"),\n    data_collection={"user_info": False, "http_bodies": []},\n)\n`,
          },
    (s) => edited(s, addImport(addImport(s, 'sentry_sdk'), 'os')),
  ]);

export function fastapiMain(source: string, pkg: string): PatchResult {
  if (source.includes('start_sentry(')) return { status: 'already-applied' };
  const created = /^\w+(?:: \w+)? = FastAPI\(/m.exec(source);
  if (!created)
    return {
      status: 'cannot-apply',
      reason: 'the line that creates the FastAPI app was not found',
      manualStep: `Import start_sentry from ${pkg}integrations.sentry and call start_sentry() before you create the app.`,
    };
  const next = `${source.slice(0, created.index)}start_sentry()\n\n${source.slice(created.index)}`;
  return { status: 'changed', content: addImport(next, `${pkg}integrations.sentry`, 'start_sentry') };
}

const wrapped = 'sentry.Handler(';
export function goMain(source: string, module: string): PatchResult {
  const start = 'stopSentry, err := sentry.Start()\nif err != nil {\n\treturn err\n}\ndefer stopSentry()';
  const result = applyAll(source, [
    (s) => (s.includes('sentry.Start()') ? { status: 'already-applied' } : insertAtAnchor(s, SETUP_ANCHOR, start)),
    (s) => {
      if (s.includes(wrapped)) return { status: 'already-applied' };
      const next = s
        .replace(
          /(\bHandler:\s*)(.+),\n/,
          (_all, before: string, handler: string) => `${before}${wrapped}${handler}),\n`,
        )
        .replace(
          /(\bListenAndServe\([^\n,]*, )(.+)\)(?=[;\n)])/,
          (_all, before: string, handler: string) => `${before}${wrapped}${handler}))`,
        );
      return next === s
        ? {
            status: 'cannot-apply',
            reason: 'the place that starts the server was not found',
            manualStep: `Call sentry.Start() when the app starts, and give your server ${wrapped}yourHandler).`,
          }
        : { status: 'changed', content: next };
    },
  ]);
  return importing(result, [`${module}/internal/integrations/sentry`]);
}

/** Go code returns errors instead of panicking, so they are reported where the app answers with a 500. */
export function goFail(source: string, module: string): PatchResult {
  if (source.includes('sentry.Capture(')) return { status: 'already-applied' };
  const line = /^func Fail\(.*\{\n([ \t]*)log\.Printf\(.*\n/m.exec(source);
  if (!line)
    return {
      status: 'cannot-apply',
      reason: 'web.Fail looks different than expected',
      manualStep: 'Call sentry.Capture(r, err) where your app answers with a 500.',
    };
  return {
    status: 'changed',
    content: addGoImports(
      source.replace(line[0], () => `${line[0]}${line[1]}sentry.Capture(r, err)\n`),
      [`${module}/internal/integrations/sentry`],
    ),
  };
}
