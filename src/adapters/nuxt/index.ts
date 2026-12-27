import { basename, dirname, join } from 'node:path';
import type { AppContext, FrameworkAdapter } from '../../core/contracts/adapter.js';
import type { PatchResult } from '../../core/contracts/operations.js';
import { renderTemplate } from '../../core/template.js';
import { editConfig, objectIn } from '../../patchers/config.js';
import { jsCi } from '../_shared/ci.js';
import { type AddressFiles, clientAddress, connectClient } from '../_shared/client.js';
import {
  addJsPackages,
  detectJs,
  installOperations,
  joinWorkspace,
  jsDependencies,
  nodeRequirements,
  runScript,
} from '../_shared/js.js';

const DEFAULT_PORT = 3000;

/** Nuxt 3 keeps its code at the top of the project instead of in app/. */
const srcPrefix = async (ctx: AppContext): Promise<string> =>
  (await ctx.exists(join(ctx.appDir, 'app'))) ? 'app/' : '';

const addressFiles = async (ctx: AppContext): Promise<AddressFiles> => ({
  src: await srcPrefix(ctx),
  key: 'NUXT_PUBLIC_API_URL',
  env: 'useRuntimeConfig().public.apiUrl',
  address: { file: 'nuxt.config.ts', before: "apiUrl: '" },
  envFiles: ['.env'],
});

/** Adds the address to runtimeConfig.public, where NUXT_PUBLIC_API_URL can change it later. */
export function publicApiUrl(source: string, url: string): PatchResult {
  if (/\bapiUrl\s*:/.test(source)) return { status: 'already-applied' };
  const setting = `runtimeConfig: {\n    // NUXT_PUBLIC_API_URL replaces this value.\n    public: { apiUrl: '${url}' },\n  },`;
  if (/\bruntimeConfig\b/.test(source)) {
    return editConfig(source, 'defineNuxtConfig', `Add this to nuxt.config.ts:\n${setting}`, (options) => {
      const settings = objectIn(options, ['runtimeConfig', 'public']);
      settings?.addPropertyAssignment({ name: 'apiUrl', initializer: `'${url}'` });
      return settings !== undefined;
    });
  }
  if (!source.includes('defineNuxtConfig({\n')) {
    return {
      status: 'cannot-apply',
      reason: 'nuxt.config.ts has other settings there',
      manualStep: `Add this to nuxt.config.ts:\n${setting}`,
    };
  }
  const body = source.replace(/([^,\s{])(\s*\}\)\s*;?\s*)$/, (_all, last: string, end: string) => `${last},${end}`);
  const at = body.lastIndexOf('})');
  return { status: 'changed', content: `${body.slice(0, at)}  ${setting}\n${body.slice(at)}` };
}

export const nuxt: FrameworkAdapter = {
  id: 'nuxt',
  displayName: 'Nuxt',
  ecosystem: 'js',
  sides: ['frontend'],
  docsUrl: 'https://nuxt.com/docs/getting-started/installation',
  testedWith: { 'create-nuxt': '4' },
  clientEnvPrefix: 'NUXT_PUBLIC_',
  defaultPort: DEFAULT_PORT,
  supportsModular: false,

  roleFor: () => 'web',
  requirements: (pm) => nodeRequirements(pm, '^22.22.3 || ^24.15 || >=26'),

  async scaffold({ appDir, app }) {
    return [
      {
        kind: 'run',
        bin: 'npx',
        args: [
          '-y',
          'create-nuxt@4',
          basename(appDir),
          '--template',
          'minimal',
          '--packageManager',
          app.packageManager,
          '--no-install',
          '--no-gitInit',
          '--no-modules',
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'Nuxt, TypeScript',
        creates: [join(appDir, 'package.json')],
      },
    ];
  },

  async normalize(ctx) {
    return [
      ...(await joinWorkspace(ctx)),
      // The minimal template shows the same page on every address.
      {
        kind: 'write',
        path: join(ctx.appDir, 'app', 'pages', 'index.vue'),
        content: '<template>\n  <NuxtWelcome />\n</template>\n',
        ifExists: 'skip',
      },
      {
        kind: 'patch',
        path: join(ctx.appDir, 'app', 'app.vue'),
        label: 'show the files in app/pages',
        apply(current) {
          if (current.includes('<NuxtPage')) return { status: 'already-applied' };
          if (!current.includes('<NuxtWelcome />'))
            return {
              status: 'cannot-apply',
              reason: 'app.vue looks different than expected',
              manualStep: 'Put <NuxtPage /> in the template of app/app.vue.',
            };
          return { status: 'changed', content: current.replace('<NuxtWelcome />', '<NuxtPage />') };
        },
      },
      ...installOperations(ctx),
    ];
  },

  addPackages: addJsPackages,
  dev: ({ app }) => ({
    ...runScript(app.packageManager, 'dev', ['--port', String(app.port ?? DEFAULT_PORT)]),
    env: { NUXT_TELEMETRY_DISABLED: '1' },
  }),
  devScript: ({ app }) => (app.port === DEFAULT_PORT ? 'nuxt dev' : `nuxt dev --port ${app.port}`),
  dependencies: jsDependencies,

  ci: jsCi,
  async detect(ctx, dir) {
    const found = await detectJs(ctx, dir, { name: 'nuxt', title: 'Nuxt', major: '4', dev: true });
    if (!found) return null;
    const config = (await ctx.read(join(dir, 'nuxt.config.ts'))) ?? '';
    const port =
      /--port[ =](\d+)/.exec(found.pkg.scripts?.['dev'] ?? '')?.[1] ??
      /devServer:\s*\{[^}]*\bport:\s*(\d+)/.exec(config)?.[1];
    return {
      packageManager: found.packageManager,
      role: 'web',
      port: port ? Number(port) : DEFAULT_PORT,
      portFixed: false,
      warnings: found.warnings,
    };
  },

  asClient: {
    address: async (ctx) => clientAddress(ctx, await addressFiles(ctx)),
    async use(ctx, apiUrl) {
      const src = await srcPrefix(ctx);
      return connectClient(ctx, apiUrl, {
        ...(await addressFiles(ctx)),
        perCall: true,
        page: async (helper) => [
          {
            path: `${src}pages/connection-check.vue`,
            content: await renderTemplate('connect/vue-page.vue.ejs', { helper, up: '../' }),
          },
        ],
        settings: [
          {
            kind: 'patch',
            path: join(ctx.appDir, 'nuxt.config.ts'),
            label: 'add the address of the backend',
            apply: (current) => publicApiUrl(current, apiUrl),
          },
        ],
      });
    },
  },
  // Only server/ runs outside the browser.
  mapPath: async (_ctx, path) => (path.startsWith('src/') ? `server/${path.slice(4)}` : path),
  templateData: async () => ({ ext: '', src: 'server/', serverEnv: 'process.env.', envFrom: '' }),
  generators: [],
};
