import { basename, dirname, join } from 'node:path';
import type { FrameworkAdapter } from '../../core/contracts/adapter.js';
import type { PatchResult } from '../../core/contracts/operations.js';
import { ensureLines } from '../../core/patch/lines.js';
import { addOrigins, originsInEnv } from '../../core/patch/origins.js';
import { renderTemplate } from '../../core/template.js';
import { nestModulePatcher } from '../../patchers/ts-morph.js';
import { jsCi } from '../_shared/ci.js';
import {
  addJsPackages,
  detectJs,
  importExtension,
  installOperations,
  joinWorkspace,
  jsDependencies,
  nodeRequirements,
  runScript,
} from '../_shared/js.js';
import { nestGenerators } from './generators.js';

export function enableCors(source: string, origins: string[]): PatchResult {
  const extended = addOrigins(source, origins);
  if (extended !== null)
    return extended === source ? { status: 'already-applied' } : { status: 'changed', content: extended };
  const setup = `enableCors({ origin: (process.env.CORS_ORIGINS ?? '${origins.join(',')}').split(',').map((o) => o.trim()) });`;
  const manualStep = `Allow the frontend to call this app. In your bootstrap function, use:\napp.${setup}`;
  if (/enableCors|\bcors\s*:/.test(source))
    return { status: 'cannot-apply', reason: 'CORS is already set up there', manualStep };
  const created = /^([ \t]*)const (\w+) = await NestFactory\.create\b[^;]*;\n/m.exec(source);
  if (!created) return { status: 'cannot-apply', reason: 'main.ts looks different than expected', manualStep };
  return {
    status: 'changed',
    content: source.replace(created[0], () => `${created[0]}${created[1]}${created[2]}.${setup}\n`),
  };
}

export const nestjs: FrameworkAdapter = {
  id: 'nestjs',
  displayName: 'NestJS',
  ecosystem: 'js',
  sides: ['backend'],
  docsUrl: 'https://docs.nestjs.com',
  testedWith: { '@nestjs/cli': '12' },
  defaultPort: 3001,
  supportsModular: true,
  modulesDir: 'src/modules',

  roleFor: () => 'api',
  requirements: (pm) => nodeRequirements(pm, '>=20.19'),

  async scaffold({ appDir, app }) {
    const name = basename(appDir);
    return [
      {
        kind: 'run',
        bin: 'npx',
        args: [
          '-y',
          '@nestjs/cli@12',
          'new',
          name,
          '--directory',
          name,
          '-p',
          app.packageManager,
          '--skip-git',
          '--skip-install',
          '--no-observe',
          '--no-interactive',
          '--skills',
          'none',
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'TypeScript (ESM), Vitest, Oxlint',
      },
    ];
  },

  async normalize(ctx) {
    const port = ctx.app.port ?? 3001;
    return [
      ...(await joinWorkspace(ctx)),
      // --skip-git also skips .gitignore.
      ensureLines(join(ctx.appDir, '.gitignore'), 'ignore build output and secrets', [
        'node_modules/',
        'dist/',
        'coverage/',
        '*.log',
        '.env',
        '.env.*',
        '!.env.example',
        '.DS_Store',
      ]),
      {
        kind: 'patch',
        path: join(ctx.appDir, 'src', 'main.ts'),
        label: `listen on port ${port}`,
        apply(current) {
          if (current.includes(`?? ${port}`)) return { status: 'already-applied' };
          if (!current.includes('process.env.PORT ?? 3000')) {
            return {
              status: 'cannot-apply',
              reason: 'main.ts looks different than expected',
              manualStep: `Set the default port to ${port} in app.listen().`,
            };
          }
          return {
            status: 'changed',
            content: current.replace('process.env.PORT ?? 3000', `process.env.PORT ?? ${port}`),
          };
        },
      },
      ...installOperations(ctx),
    ];
  },

  addPackages: addJsPackages,
  dev: ({ app }) => ({ ...runScript(app.packageManager, 'start:dev'), env: { PORT: String(app.port ?? 3001) } }),
  devScript: () => 'nest start --watch',
  dependencies: jsDependencies,

  ci: jsCi,
  async detect(ctx, dir) {
    const found = await detectJs(ctx, dir, { name: '@nestjs/core', title: 'NestJS', major: '12' });
    if (!found) return null;
    const main = (await ctx.read(join(dir, 'src', 'main.ts'))) ?? '';
    const listen = /\.listen\(([^)]*)\)/.exec(main)?.[1] ?? '';
    const port = /\d{2,5}/.exec(listen)?.[0];
    return {
      packageManager: found.packageManager,
      role: 'api',
      port: port ? Number(port) : 3000,
      portFixed: !listen.includes('process.env.PORT'),
      warnings: found.warnings,
    };
  },

  asApi: {
    async baseUrl(ctx) {
      const main = (await ctx.read(join(ctx.appDir, 'src', 'main.ts'))) ?? '';
      const prefix = /setGlobalPrefix\(\s*['"`]\/?([^'"`]+?)\/?['"`]/.exec(main)?.[1];
      return `http://localhost:${ctx.app.port ?? 3001}${prefix ? `/${prefix}` : ''}`;
    },
    async accept(ctx, origins) {
      const ext = await importExtension(ctx);
      const at = (...parts: string[]): string => join(ctx.appDir, 'src', ...parts);
      return [
        {
          kind: 'write',
          path: at('connection-check', 'connection-check.controller.ts'),
          content: await renderTemplate('connect/nest-controller.ts.ejs', {}),
          ifExists: 'skip',
        },
        {
          kind: 'write',
          path: at('connection-check', 'connection-check.module.ts'),
          content: await renderTemplate('connect/nest-module.ts.ejs', { ext }),
          ifExists: 'skip',
        },
        {
          kind: 'patch',
          path: at('app.module.ts'),
          label: 'add ConnectionCheckModule to imports',
          apply: (current) =>
            nestModulePatcher.apply(current, {
              array: 'imports',
              expression: 'ConnectionCheckModule',
              imports: [{ name: 'ConnectionCheckModule', from: `./connection-check/connection-check.module${ext}` }],
            }),
        },
        {
          kind: 'patch',
          path: at('main.ts'),
          label: `let ${origins.join(' and ')} call it`,
          apply: (current) => enableCors(current, origins),
        },
        originsInEnv(join(ctx.appDir, '.env.example'), origins),
      ];
    },
  },
  templateData: async (ctx) => ({ ext: await importExtension(ctx) }),
  generators: nestGenerators,
};
