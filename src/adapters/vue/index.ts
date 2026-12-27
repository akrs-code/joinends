import { basename, dirname, join } from 'node:path';
import type { FrameworkAdapter } from '../../core/contracts/adapter.js';
import { ensureLines } from '../../core/patch/lines.js';
import { renderTemplate } from '../../core/template.js';
import { addToArray } from '../../patchers/arrays.js';
import { jsCi } from '../_shared/ci.js';
import { type AddressFiles, clientAddress, connectClient } from '../_shared/client.js';
import { addJsPackages, installOperations, joinWorkspace, jsDependencies, nodeRequirements } from '../_shared/js.js';
import { detectVite, VITE_ENV_FILES, VITE_PORT, viteDev, vitePort } from '../_shared/vite.js';

const ADDRESS: AddressFiles = {
  src: 'src/',
  key: 'VITE_API_URL',
  env: 'import.meta.env.VITE_API_URL',
  envFiles: VITE_ENV_FILES,
};

export const vue: FrameworkAdapter = {
  id: 'vue',
  displayName: 'Vue',
  ecosystem: 'js',
  sides: ['frontend'],
  docsUrl: 'https://vuejs.org/guide/quick-start.html',
  testedWith: { 'create-vue': '3' },
  clientEnvPrefix: 'VITE_',
  clientOnly: true,
  defaultPort: VITE_PORT,
  supportsModular: false,

  roleFor: () => 'web',
  requirements: (pm) => nodeRequirements(pm, '^22.18 || >=24.12'),

  async scaffold({ appDir }) {
    return [
      {
        kind: 'run',
        bin: 'npx',
        args: ['-y', 'create-vue@3', basename(appDir), '--ts', '--router', '--eslint'],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'Vue, TypeScript, Vue Router, ESLint',
        creates: [join(appDir, 'package.json')],
      },
    ];
  },

  async normalize(ctx) {
    return [
      ...(await joinWorkspace(ctx)),
      ensureLines(join(ctx.appDir, '.gitignore'), 'keep .env out of git', ['.env', '.env.*', '!.env.example']),
      ...vitePort(ctx, 'plugins: ['),
      ...installOperations(ctx),
    ];
  },

  addPackages: addJsPackages,
  dev: viteDev,
  dependencies: jsDependencies,
  ci: jsCi,
  detect: (ctx, dir) => detectVite(ctx, dir, 'vue', { page: 'index.html' }),

  asClient: {
    address: (ctx) => clientAddress(ctx, ADDRESS),
    use: (ctx, apiUrl) =>
      connectClient(ctx, apiUrl, {
        ...ADDRESS,
        page: async (helper) => [
          {
            path: 'src/views/ConnectionCheck.vue',
            content: await renderTemplate('connect/vue-page.vue.ejs', { helper, up: '../' }),
          },
        ],
        settings: [
          {
            kind: 'patch',
            path: join(ctx.appDir, 'src', 'router', 'index.ts'),
            label: 'add the route /connection-check',
            createWith: '',
            apply: (current) =>
              addToArray(
                current,
                'routes',
                "{ path: '/connection-check', component: () => import('../views/ConnectionCheck.vue') }",
                'connection-check',
              ),
          },
        ],
      }),
  },
  templateData: async () => ({ ext: '', src: 'src/', env: 'import.meta.env.VITE_' }),
  generators: [],
};
