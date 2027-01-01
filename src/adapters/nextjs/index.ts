import { basename, dirname, join } from 'node:path';
import type { AppContext, FrameworkAdapter } from '../../core/contracts/adapter.js';
import { ensureLines } from '../../core/patch/lines.js';
import { renderTemplate } from '../../core/template.js';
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

/** "src/" for apps that use it, "" for apps with app/ or pages/ at the top. */
export async function srcPrefix(ctx: AppContext): Promise<string> {
  if (await ctx.exists(join(ctx.appDir, 'src'))) return 'src/';
  const flat = (await ctx.exists(join(ctx.appDir, 'app'))) || (await ctx.exists(join(ctx.appDir, 'pages')));
  return flat ? '' : 'src/';
}

const addressFiles = async (ctx: AppContext): Promise<AddressFiles> => ({
  src: await srcPrefix(ctx),
  key: 'NEXT_PUBLIC_API_URL',
  env: 'process.env.NEXT_PUBLIC_API_URL',
});

export const nextjs: FrameworkAdapter = {
  id: 'nextjs',
  displayName: 'Next.js',
  ecosystem: 'js',
  sides: ['frontend'],
  docsUrl: 'https://nextjs.org/docs',
  testedWith: { 'create-next-app': '16' },
  clientEnvPrefix: 'NEXT_PUBLIC_',
  defaultPort: 3000,
  supportsModular: false,

  roleFor: () => 'web',
  requirements: (pm) => nodeRequirements(pm, '>=20.9'),

  async scaffold({ appDir, app }) {
    return [
      {
        kind: 'run',
        bin: 'npx',
        args: [
          '-y',
          'create-next-app@16',
          basename(appDir),
          '--ts',
          '--app',
          '--src-dir',
          '--tailwind',
          '--eslint',
          `--use-${app.packageManager}`,
          '--skip-install',
          '--disable-git',
          '--yes',
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'TypeScript, App Router, src/ folder, Tailwind CSS, ESLint',
      },
    ];
  },

  async normalize(ctx) {
    return [
      ...(await joinWorkspace(ctx)),
      // Next.js ignores every .env* file, which would hide .env.example from git.
      ensureLines(join(ctx.appDir, '.gitignore'), 'keep .env.example in git', ['!.env.example']),
      ...installOperations(ctx),
    ];
  },

  addPackages: addJsPackages,
  dev: ({ app }) => runScript(app.packageManager, 'dev', ['--port', String(app.port ?? 3000)]),
  devScript: ({ app }) => (app.port === 3000 ? 'next dev' : `next dev --port ${app.port}`),
  dependencies: jsDependencies,

  ci: jsCi,
  async detect(ctx, dir) {
    const found = await detectJs(ctx, dir, { name: 'next', title: 'Next.js', major: '16' });
    if (!found) return null;
    const port = /(?:-p|--port)[ =](\d+)/.exec(found.pkg.scripts?.['dev'] ?? '')?.[1];
    return {
      packageManager: found.packageManager,
      role: 'web',
      port: port ? Number(port) : 3000,
      portFixed: false,
      warnings: found.warnings,
    };
  },

  asClient: {
    address: async (ctx) => clientAddress(ctx, await addressFiles(ctx)),
    async use(ctx, apiUrl) {
      const src = await srcPrefix(ctx);
      const at = (path: string): string => join(ctx.appDir, ...`${src}${path}`.split('/'));
      const usesPages = !(await ctx.exists(at('app'))) && (await ctx.exists(at('pages')));
      return connectClient(ctx, apiUrl, {
        ...(await addressFiles(ctx)),
        page: async (helper) => [
          {
            path: `${src}${usesPages ? 'pages/connection-check/index.tsx' : 'app/connection-check/page.tsx'}`,
            content: await renderTemplate('connect/next-page.tsx.ejs', { helper }),
          },
        ],
      });
    },
  },
  mapPath: async (ctx, path) => (path.startsWith('src/') ? `${await srcPrefix(ctx)}${path.slice(4)}` : path),
  templateData: async (ctx) => ({ ext: '', src: await srcPrefix(ctx) }),
  generators: [],
};
