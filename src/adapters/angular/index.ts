import { basename, dirname, join } from 'node:path';
import type { FrameworkAdapter } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { renderTemplate } from '../../core/template.js';
import { addToArray } from '../../patchers/arrays.js';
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

const DEFAULT_PORT = 4200;
const ENVIRONMENT = 'src/environments/environment.ts';
const DEVELOPMENT = 'src/environments/environment.development.ts';

const ADDRESS: AddressFiles = {
  src: 'src/',
  env: 'environment.apiUrl',
  address: { file: DEVELOPMENT, before: "apiUrl: '" },
};

/** Angular has no .env files. This is what `ng generate environments` sets up, which needs installed packages. */
export function useEnvironments(source: string): PatchResult {
  if (source.includes(DEVELOPMENT)) return { status: 'already-applied' };
  const development = /^( *)"development": \{\n(?= *"optimization")/m.exec(source);
  if (!development) {
    return {
      status: 'cannot-apply',
      reason: 'angular.json looks different than expected',
      manualStep: `Under build > configurations > development, add:\n"fileReplacements": [{ "replace": "${ENVIRONMENT}", "with": "${DEVELOPMENT}" }]`,
    };
  }
  const at = development.index + development[0].length;
  const pad = `${development[1]}  `;
  const lines = [
    `"fileReplacements": [`,
    '  {',
    `    "replace": "${ENVIRONMENT}",`,
    `    "with": "${DEVELOPMENT}"`,
    '  }',
    '],',
  ].map((l) => `${pad}${l}\n`);
  return { status: 'changed', content: source.slice(0, at) + lines.join('') + source.slice(at) };
}

/** Adds a value to both environment files. In the browser, everything in them is public. */
export function environmentValue(
  appDir: string,
  key: string,
  development: string,
  production: string,
  comment: string,
): Operation[] {
  const at = (file: string): string => join(appDir, ...file.split('/'));
  const add = (file: string, value: string, note: string): Operation => ({
    kind: 'patch',
    path: at(file),
    label: `add ${key}`,
    createWith: 'export const environment = {\n};\n',
    apply(current) {
      if (new RegExp(`\\b${key}:`).test(current)) return { status: 'already-applied' };
      const end = current.lastIndexOf('};');
      if (end < 0)
        return {
          status: 'cannot-apply',
          reason: 'it looks different than expected',
          manualStep: `Add ${key}: '${value}' to the environment object.`,
        };
      const before = current.slice(0, end).trimEnd();
      return {
        status: 'changed',
        content: `${before}${/[{,]$/.test(before) ? '' : ','}\n${note ? `  // ${note}\n` : ''}  ${key}: '${value}',\n${current.slice(end)}`,
      };
    },
  });
  return [
    add(ENVIRONMENT, production, comment),
    add(DEVELOPMENT, development, ''),
    {
      kind: 'patch',
      path: at('angular.json'),
      label: 'use environment.development.ts during development',
      apply: useEnvironments,
    },
  ];
}

export const angular: FrameworkAdapter = {
  id: 'angular',
  displayName: 'Angular',
  ecosystem: 'js',
  sides: ['frontend'],
  docsUrl: 'https://angular.dev/installation',
  testedWith: { '@angular/cli': '22' },
  clientOnly: true,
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
          '@angular/cli@22',
          'new',
          basename(appDir),
          '--defaults',
          '--style',
          'css',
          '--ssr',
          'false',
          '--package-manager',
          app.packageManager,
          '--skip-git',
          '--skip-install',
          '--no-interactive',
        ],
        cwd: dirname(appDir),
        touches: [appDir],
        env: { NG_CLI_ANALYTICS: 'false' },
        expect: 'Angular, TypeScript, Angular Router, Vitest',
        creates: [join(appDir, 'package.json')],
      },
    ];
  },

  async normalize(ctx) {
    return [...(await joinWorkspace(ctx)), ...installOperations(ctx)];
  },

  addPackages: addJsPackages,
  // Otherwise Angular may stop to ask whether it can collect usage data.
  dev: ({ app }) => ({
    ...runScript(app.packageManager, 'start', ['--port', String(app.port ?? DEFAULT_PORT)]),
    env: { NG_CLI_ANALYTICS: 'false' },
  }),
  devScript: ({ app }) => `ng serve --port ${app.port ?? DEFAULT_PORT}`,
  dependencies: jsDependencies,

  ci: jsCi,
  async detect(ctx, dir) {
    const config = await ctx.read(join(dir, 'angular.json'));
    const found =
      config === null ? null : await detectJs(ctx, dir, { name: '@angular/core', title: 'Angular', major: '22' });
    if (!found) return null;
    const port =
      /"port":\s*(\d+)/.exec(config ?? '')?.[1] ?? /--port[ =](\d+)/.exec(found.pkg.scripts?.['start'] ?? '')?.[1];
    return {
      packageManager: found.packageManager,
      role: 'web',
      port: port ? Number(port) : DEFAULT_PORT,
      portFixed: false,
      warnings: found.warnings,
    };
  },

  asClient: {
    address: (ctx) => clientAddress(ctx, ADDRESS),
    use: (ctx, apiUrl) =>
      connectClient(ctx, apiUrl, {
        ...ADDRESS,
        imports: "import { environment } from '../environments/environment';",
        page: async (helper) => [
          {
            path: 'src/app/connection-check.ts',
            content: await renderTemplate('connect/angular-page.ts.ejs', { helper }),
          },
        ],
        settings: [
          ...environmentValue(
            ctx.appDir,
            'apiUrl',
            apiUrl,
            apiUrl,
            "Set this to your backend's public address before you deploy.",
          ),
          {
            kind: 'patch',
            path: join(ctx.appDir, 'src', 'app', 'app.routes.ts'),
            label: 'add the route /connection-check',
            createWith: '',
            apply: (current) =>
              addToArray(
                current,
                'routes',
                "{ path: 'connection-check', loadComponent: () => import('./connection-check').then((m) => m.ConnectionCheck) }",
                'connection-check',
              ),
          },
        ],
      }),
  },
  templateData: async () => ({ ext: '', src: 'src/', env: '' }),
  generators: [],
};
