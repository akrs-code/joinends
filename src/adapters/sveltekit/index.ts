import { basename, dirname, join } from 'node:path';
import type { FrameworkAdapter } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { ensureLines } from '../../core/patch/lines.js';
import { renderTemplate } from '../../core/template.js';
import { jsCi } from '../_shared/ci.js';
import { type AddressFiles, clientAddress, connectClient } from '../_shared/client.js';
import { addJsPackages, installOperations, joinWorkspace, jsDependencies, nodeRequirements } from '../_shared/js.js';
import { detectVite, VITE_ENV_FILES, VITE_PORT, viteDev, vitePort } from '../_shared/vite.js';

const ENV_FILE =
  "import { defineEnvVars } from '@sveltejs/kit/env';\n\nexport const variables = defineEnvVars({\n});\n";

/** SvelteKit only passes on variables that src/env.ts lists. They stay optional, so a build works without .env. */
export function listVariable(source: string, key: string): PatchResult {
  if (new RegExp(`\\b${key}\\b`).test(source)) return { status: 'already-applied' };
  const entry = `\t${key}: { ${key.startsWith('PUBLIC_') ? 'public: true, ' : ''}schema: (value) => value }`;
  const start = source.indexOf('defineEnvVars({');
  const end = source.lastIndexOf('});');
  if (start < 0 || end < start)
    return {
      status: 'cannot-apply',
      reason: 'src/env.ts looks different than expected',
      manualStep: `Add this to defineEnvVars():\n${entry.trim()}`,
    };
  const before = source.slice(0, end).trimEnd();
  return { status: 'changed', content: `${before}${/[{,]$/.test(before) ? '' : ','}\n${entry}\n${source.slice(end)}` };
}

export const listVariables = (appDir: string, keys: string[]): Operation[] =>
  keys.map((key) => ({
    kind: 'patch',
    path: join(appDir, 'src', 'env.ts'),
    label: `list ${key}`,
    createWith: ENV_FILE,
    apply: (current) => listVariable(current, key),
  }));

const ADDRESS: AddressFiles = { src: 'src/', key: 'PUBLIC_API_URL', env: 'PUBLIC_API_URL', envFiles: VITE_ENV_FILES };

export const sveltekit: FrameworkAdapter = {
  id: 'sveltekit',
  displayName: 'SvelteKit',
  ecosystem: 'js',
  sides: ['frontend'],
  docsUrl: 'https://svelte.dev/docs/kit',
  testedWith: { sv: '1', '@sveltejs/kit': '3' },
  clientEnvPrefix: 'PUBLIC_',
  defaultPort: VITE_PORT,
  supportsModular: false,

  roleFor: () => 'web',
  requirements: (pm) => nodeRequirements(pm, '^22.18 || >=24.12'),

  async scaffold({ appDir }) {
    return [
      {
        kind: 'run',
        bin: 'npx',
        args: [
          '-y',
          'sv@1',
          'create',
          basename(appDir),
          '--template',
          'minimal',
          '--types',
          'ts',
          '--add',
          'eslint',
          '--no-install',
          '--no-dir-check',
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'SvelteKit, TypeScript, ESLint',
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
  detect: (ctx, dir) =>
    detectVite(ctx, dir, '@sveltejs/kit', { page: 'src/routes', framework: { title: 'SvelteKit', major: '3' } }),

  asClient: {
    address: (ctx) => clientAddress(ctx, ADDRESS),
    use: (ctx, apiUrl) =>
      connectClient(ctx, apiUrl, {
        ...ADDRESS,
        imports: "import { PUBLIC_API_URL } from '$app/env/public';",
        page: async (helper) => [
          {
            path: 'src/routes/connection-check/+page.svelte',
            content: await renderTemplate('connect/svelte-page.svelte.ejs', { helper }),
          },
        ],
        settings: listVariables(ctx.appDir, ['PUBLIC_API_URL']),
      }),
  },
  // Files in src/lib/server can never end up in the browser.
  mapPath: async (_ctx, path) => (path.startsWith('src/') ? `src/lib/server/${path.slice(4)}` : path),
  listEnv: listVariables,
  templateData: async () => ({ ext: '', src: 'src/lib/server/', serverEnv: '', envFrom: '$app/env/private' }),
  generators: [],
};
