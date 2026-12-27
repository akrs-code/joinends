import { basename, dirname, join } from 'node:path';
import type { FrameworkAdapter } from '../../core/contracts/adapter.js';
import { ensureLines } from '../../core/patch/lines.js';
import { renderTemplate } from '../../core/template.js';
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

export const react: FrameworkAdapter = {
  id: 'react',
  displayName: 'React (Vite)',
  ecosystem: 'js',
  sides: ['frontend'],
  docsUrl: 'https://vite.dev/guide/',
  testedWith: { 'create-vite': '9' },
  clientEnvPrefix: 'VITE_',
  clientOnly: true,
  defaultPort: VITE_PORT,
  supportsModular: false,

  roleFor: () => 'web',
  requirements: (pm) => nodeRequirements(pm, '^20.19 || >=22.12'),

  async scaffold({ appDir }) {
    return [
      {
        kind: 'run',
        bin: 'npx',
        args: [
          '-y',
          'create-vite@9',
          basename(appDir),
          '--template',
          'react-ts',
          '--no-interactive',
          '--eslint',
          '--no-immediate',
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'React, TypeScript, ESLint',
        creates: [join(appDir, 'package.json')],
      },
    ];
  },

  async normalize(ctx) {
    return [
      ...(await joinWorkspace(ctx)),
      // Vite ignores only *.local, so a plain .env would be committed.
      ensureLines(join(ctx.appDir, '.gitignore'), 'keep .env out of git', ['.env', '.env.*', '!.env.example']),
      ...vitePort(ctx, 'plugins: [react()],'),
      ...installOperations(ctx),
    ];
  },

  addPackages: addJsPackages,
  dev: viteDev,
  dependencies: jsDependencies,
  ci: jsCi,
  detect: (ctx, dir) => detectVite(ctx, dir, 'react', { page: 'index.html' }),

  asClient: {
    address: (ctx) => clientAddress(ctx, ADDRESS),
    use: (ctx, apiUrl) =>
      connectClient(ctx, apiUrl, {
        ...ADDRESS,
        // Its own page, because a new Vite app has no router.
        page: async (helper) => [
          { path: 'connection-check.html', content: await renderTemplate('connect/react-page.html.ejs', {}) },
          { path: 'src/connection-check.tsx', content: await renderTemplate('connect/react-entry.tsx.ejs', {}) },
          { path: 'src/ConnectionCheck.tsx', content: await renderTemplate('connect/react-page.tsx.ejs', { helper }) },
        ],
      }),
  },
  templateData: async () => ({ ext: '', src: 'src/', env: 'import.meta.env.VITE_' }),
  generators: [],
};
