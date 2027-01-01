import { join } from 'node:path';
import { goModule, goTidy } from '../../adapters/_shared/go.js';
import { importExtension } from '../../adapters/_shared/js.js';
import { environmentValue } from '../../adapters/angular/index.js';
import { configFile } from '../../adapters/django/index.js';
import { layoutOf } from '../../adapters/fastapi/index.js';
import { srcPrefix } from '../../adapters/nextjs/index.js';
import { DOTENV } from '../../adapters/rails/index.js';
import { PROPERTIES } from '../../adapters/spring/index.js';
import type { AppContext } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import type { RecipeInput } from '../../core/contracts/recipe.js';
import { fixedFile } from '../../core/patch/fixed-file.js';
import { addProperties } from '../../core/patch/properties.js';
import { renderTemplate } from '../../core/template.js';
import {
  angularConfig,
  djangoSettings,
  expressApp,
  fastapiMain,
  goFail,
  goMain,
  importFirst,
  laravelApp,
  nestModule,
  nextConfig,
  nuxtConfig,
  svelteConfig,
  vueMain,
} from './sentry-patches.js';

const GUIDES = 'https://docs.sentry.io/platforms';
const verifiedOn = '2026-12-26';
/** A DSN only allows sending reports, so it may be public. */
const dsn = { key: 'SENTRY_DSN', comment: 'From your Sentry project: Settings > Client Keys (DSN). Not a secret.' };
const sourceMaps = (guide: string): string =>
  `The browser code in reports is minified until you upload source maps: ${GUIDES}/${guide}/sourcemaps/`;
const copy = (key: string): string => `Copy ${key} into .env. Errors that nothing catches are then reported.`;

const change = (ctx: AppContext, file: string, label: string, apply: (current: string) => PatchResult): Operation => ({
  kind: 'patch',
  path: join(ctx.appDir, ...file.split('/')),
  label,
  apply,
});
const REPORT = 'report errors to Sentry';
/** For files that the framework looks for by name, so your own code may be in them. */
const inFixedFile = async (ctx: AppContext, template: string, file: string, how: string): Promise<Operation> =>
  fixedFile(ctx, file, await renderTemplate(`sentry/${template}.ejs`, {}), {
    label: REPORT,
    has: '@sentry/',
    step: `Errors there are not reported until you add this to your own code${how}:`,
  });
/** The first of these files that exists. A new project gets the first one. */
async function pick(ctx: AppContext, files: string[]): Promise<string> {
  for (const file of files) if (await ctx.exists(join(ctx.appDir, ...file.split('/')))) return file;
  return files[0] ?? '';
}

export const sentry: RecipeInput = {
  id: 'sentry',
  version: '1.0.0',
  kind: 'integration',
  title: 'Sentry',
  implementations: [
    {
      id: 'nextjs-sentry',
      target: { ecosystem: 'js', frameworks: ['nextjs'] },
      packages: { runtime: ['@sentry/nextjs@^11'], allowBuilds: ['@sentry/cli'] },
      files: [{ template: 'sentry/next-server.ts.ejs', to: 'src/sentry.server.config.ts' }],
      env: [{ ...dsn, exposure: 'client' }],
      nextSteps: [copy('NEXT_PUBLIC_SENTRY_DSN'), sourceMaps('javascript/guides/nextjs')],
      docsUrl: `${GUIDES}/javascript/guides/nextjs/manual-setup/`,
      verifiedOn,
    },
    {
      id: 'react-sentry',
      target: { ecosystem: 'js', frameworks: ['react'] },
      packages: { runtime: ['@sentry/react@^11'] },
      env: [{ ...dsn, exposure: 'client' }],
      nextSteps: [copy('VITE_SENTRY_DSN'), sourceMaps('javascript/guides/react')],
      docsUrl: `${GUIDES}/javascript/guides/react/`,
      verifiedOn,
    },
    {
      id: 'vue-sentry',
      target: { ecosystem: 'js', frameworks: ['vue'] },
      packages: { runtime: ['@sentry/vue@^11'] },
      files: [{ template: 'sentry/vue.ts.ejs', to: 'src/integrations/sentry/index.ts' }],
      env: [{ ...dsn, exposure: 'client' }],
      nextSteps: [copy('VITE_SENTRY_DSN'), sourceMaps('javascript/guides/vue')],
      docsUrl: `${GUIDES}/javascript/guides/vue/`,
      verifiedOn,
    },
    {
      id: 'angular-sentry',
      target: { ecosystem: 'js', frameworks: ['angular'] },
      packages: { runtime: ['@sentry/angular@^11'] },
      files: [{ template: 'sentry/angular.ts.ejs', to: 'src/integrations/sentry/index.ts' }],
      nextSteps: [
        'Set sentryDsn in the two files in src/environments. Errors that nothing catches are then reported.',
        sourceMaps('javascript/guides/angular'),
      ],
      docsUrl: `${GUIDES}/javascript/guides/angular/manual-setup/`,
      verifiedOn,
    },
    {
      id: 'nuxt-sentry',
      target: { ecosystem: 'js', frameworks: ['nuxt'] },
      packages: { runtime: ['@sentry/nuxt@^11'], allowBuilds: ['@sentry/cli'] },
      files: [
        { template: 'sentry/nuxt-client.ts.ejs', to: 'sentry.client.config.ts' },
        { template: 'sentry/nuxt-server.ts.ejs', to: 'sentry.server.config.ts' },
      ],
      env: [{ ...dsn, exposure: 'client' }],
      nextSteps: [copy('NUXT_PUBLIC_SENTRY_DSN'), sourceMaps('javascript/guides/nuxt')],
      docsUrl: `${GUIDES}/javascript/guides/nuxt/manual-setup/`,
      verifiedOn,
    },
    {
      id: 'sveltekit-sentry',
      target: { ecosystem: 'js', frameworks: ['sveltekit'] },
      packages: { runtime: ['@sentry/sveltekit@^11'], allowBuilds: ['@sentry/cli'] },
      env: [{ ...dsn, exposure: 'client' }],
      nextSteps: [copy('PUBLIC_SENTRY_DSN'), sourceMaps('javascript/guides/sveltekit')],
      docsUrl: `${GUIDES}/javascript/guides/sveltekit/manual-setup/`,
      verifiedOn,
    },
    {
      id: 'expo-sentry',
      target: { ecosystem: 'js', frameworks: ['expo'] },
      // The version that Expo 58 is tested with.
      packages: { runtime: ['@sentry/react-native@~8.28.1'], allowBuilds: ['@sentry/cli'] },
      files: [{ template: 'sentry/expo.ts.ejs', to: 'src/integrations/sentry/index.ts' }],
      env: [{ ...dsn, exposure: 'client' }],
      nextSteps: [
        copy('EXPO_PUBLIC_SENTRY_DSN'),
        `To see your own code in the reports of a published app, set up source maps: ${GUIDES}/react-native/manual-setup/expo/`,
      ],
      docsUrl: `${GUIDES}/react-native/manual-setup/expo/`,
      verifiedOn,
    },
    {
      id: 'nestjs-sentry',
      target: { ecosystem: 'js', frameworks: ['nestjs'] },
      packages: { runtime: ['@sentry/nestjs@^11'] },
      files: [{ template: 'sentry/nest-instrument.ts.ejs', to: 'src/instrument.ts' }],
      env: [dsn],
      nextSteps: [copy('SENTRY_DSN')],
      docsUrl: `${GUIDES}/javascript/guides/nestjs/`,
      verifiedOn,
    },
    {
      id: 'express-sentry',
      target: { ecosystem: 'js', frameworks: ['express'] },
      packages: { runtime: ['@sentry/node@^11'] },
      files: [{ template: 'sentry/express-instrument.ts.ejs', to: 'src/instrument.ts' }],
      env: [dsn],
      nextSteps: [copy('SENTRY_DSN')],
      docsUrl: `${GUIDES}/javascript/guides/express/`,
      verifiedOn,
    },
    {
      id: 'laravel-sentry',
      target: { ecosystem: 'php', frameworks: ['laravel'] },
      packages: { runtime: ['sentry/sentry-laravel:^4.32'] },
      files: [{ template: 'sentry/laravel-config.php.ejs', to: 'config/sentry.php' }],
      env: [{ ...dsn, key: 'SENTRY_LARAVEL_DSN' }],
      nextSteps: [copy('SENTRY_LARAVEL_DSN')],
      docsUrl: `${GUIDES}/php/guides/laravel/`,
      verifiedOn,
    },
    {
      id: 'rails-sentry',
      target: { ecosystem: 'ruby', frameworks: ['rails'] },
      packages: { runtime: ['sentry-ruby:~> 7.3', 'sentry-rails:~> 7.3'], dev: [DOTENV] },
      files: [{ template: 'sentry/rails.rb.ejs', to: 'config/initializers/sentry.rb' }],
      env: [dsn],
      nextSteps: [copy('SENTRY_DSN')],
      docsUrl: `${GUIDES}/ruby/guides/rails/`,
      verifiedOn,
    },
    {
      id: 'django-sentry',
      target: { ecosystem: 'python', frameworks: ['django'] },
      packages: { runtime: ['sentry-sdk>=3.1,<4', 'django-environ>=0.14,<1'] },
      env: [dsn],
      nextSteps: [copy('SENTRY_DSN')],
      docsUrl: `${GUIDES}/python/integrations/django/`,
      verifiedOn,
    },
    {
      id: 'fastapi-sentry',
      target: { ecosystem: 'python', frameworks: ['fastapi'] },
      packages: { runtime: ['sentry-sdk>=3.1,<4', 'python-dotenv>=1,<2'] },
      files: [
        { template: 'django/empty.py.ejs', to: 'app/integrations/__init__.py' },
        { template: 'sentry/fastapi.py.ejs', to: 'app/integrations/sentry.py' },
      ],
      env: [dsn],
      nextSteps: [copy('SENTRY_DSN')],
      docsUrl: `${GUIDES}/python/integrations/fastapi/`,
      verifiedOn,
    },
    {
      id: 'go-sentry',
      target: { ecosystem: 'go', frameworks: ['go'] },
      packages: { runtime: ['github.com/getsentry/sentry-go@latest'] },
      files: [{ template: 'sentry/go.go.ejs', to: 'internal/integrations/sentry/sentry.go' }],
      env: [dsn],
      nextSteps: ['Copy SENTRY_DSN into .env. Panics, and errors that go through web.Fail, are then reported.'],
      docsUrl: `${GUIDES}/go/guides/http/`,
      verifiedOn,
    },
    {
      id: 'spring-sentry',
      target: { ecosystem: 'java', frameworks: ['spring'] },
      packages: { runtime: ['io.sentry:sentry-spring-boot-4:8.69.1'] },
      env: [dsn],
      nextSteps: [copy('SENTRY_DSN')],
      docsUrl: `${GUIDES}/java/guides/spring-boot/`,
      verifiedOn,
    },
  ],
  hooks: {
    'nextjs-sentry': async (ctx) => [
      ...(await Promise.all(
        (
          [
            ['next-client.ts', 'instrumentation-client.ts', ''],
            ['next-instrumentation.ts', 'instrumentation.ts', ', with the import inside your own register()'],
            ['next-error.tsx', 'app/global-error.tsx', ', where only captureException matters'],
          ] as const
        ).map(async ([template, file, how]) => inFixedFile(ctx, template, `${await srcPrefix(ctx)}${file}`, how)),
      )),
      change(ctx, await pick(ctx, ['next.config.ts', 'next.config.mjs', 'next.config.js']), 'add Sentry', nextConfig),
    ],
    'react-sentry': async (ctx) => [
      {
        kind: 'write',
        path: join(ctx.appDir, 'src', 'integrations', 'sentry', 'index.ts'),
        content: await renderTemplate('sentry/browser.ts.ejs', { sdk: '@sentry/react', env: 'import.meta.env.VITE_' }),
        ifExists: 'skip',
      },
      change(ctx, await pick(ctx, ['src/main.tsx', 'src/main.jsx']), REPORT, (s) =>
        importFirst(s, './integrations/sentry'),
      ),
    ],
    'vue-sentry': async (ctx) => [change(ctx, await pick(ctx, ['src/main.ts', 'src/main.js']), REPORT, vueMain)],
    'angular-sentry': async (ctx) => [
      ...environmentValue(ctx.appDir, 'sentryDsn', '', '', dsn.comment),
      change(ctx, 'src/main.ts', REPORT, (s) => importFirst(s, './integrations/sentry')),
      change(ctx, 'src/app/app.config.ts', REPORT, angularConfig),
    ],
    'nuxt-sentry': async (ctx) => [change(ctx, 'nuxt.config.ts', 'add Sentry', nuxtConfig)],
    // Not in "files", because those go to src/lib/server. Sentry's guide starts it in instrumentation.server.ts,
    // but SvelteKit refuses to build that file with adapter-auto, which new projects have.
    'sveltekit-sentry': async (ctx) => [
      change(ctx, await pick(ctx, ['vite.config.ts', 'vite.config.js']), 'add Sentry', svelteConfig),
      await inFixedFile(
        ctx,
        'svelte-client.ts',
        'src/hooks.client.ts',
        ' (your own handleError goes inside handleErrorWithSentry())',
      ),
      await inFixedFile(
        ctx,
        'svelte-server.ts',
        'src/hooks.server.ts',
        " (join your own handle with sequence() from '@sveltejs/kit/hooks', and put your own handleError inside handleErrorWithSentry())",
      ),
    ],
    'expo-sentry': async (ctx) => [
      change(ctx, await pick(ctx, ['src/app/_layout.tsx', 'app/_layout.tsx']), REPORT, (s) =>
        importFirst(s, '../integrations/sentry'),
      ),
    ],
    'nestjs-sentry': async (ctx) => {
      const ext = await importExtension(ctx);
      return [
        change(ctx, 'src/main.ts', REPORT, (s) => importFirst(s, `./instrument${ext}`)),
        change(ctx, 'src/app.module.ts', REPORT, nestModule),
      ];
    },
    'express-sentry': async (ctx) => {
      const ext = await importExtension(ctx);
      return [
        change(ctx, 'src/index.ts', REPORT, (s) => importFirst(s, `./instrument${ext}`)),
        change(ctx, await pick(ctx, ['src/app.ts', 'src/index.ts']), REPORT, expressApp),
      ];
    },
    'laravel-sentry': async (ctx) => [change(ctx, 'bootstrap/app.php', REPORT, laravelApp)],
    'django-sentry': async (ctx) => [
      { kind: 'patch', path: await configFile(ctx, 'settings.py'), label: REPORT, apply: djangoSettings },
    ],
    'fastapi-sentry': async (ctx) => {
      const { main, pkg } = await layoutOf(ctx);
      return [change(ctx, main, REPORT, (s) => fastapiMain(s, pkg))];
    },
    'go-sentry': async (ctx) => {
      const module = await goModule(ctx);
      return [
        change(ctx, 'main.go', REPORT, (s) => goMain(s, module)),
        change(ctx, 'internal/web/web.go', REPORT, (s) => goFail(s, module)),
        goTidy(ctx),
      ];
    },
    'spring-sentry': async (ctx) => [
      change(ctx, PROPERTIES, REPORT, (s) =>
        addProperties(
          s,
          [
            ['sentry.dsn', '${SENTRY_DSN:}'],
            ['sentry.data-collection.user-info', 'false'],
          ],
          'Error reports. Without a DSN, this does nothing.',
        ),
      ),
    ],
  },
};
