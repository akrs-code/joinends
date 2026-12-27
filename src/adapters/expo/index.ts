import { basename, dirname, join } from 'node:path';
import type { AppContext, FrameworkAdapter } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';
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

const DEFAULT_PORT = 8081;

/** "src/" for apps that use it, "" for apps with app/ at the top. */
async function srcPrefix(ctx: AppContext): Promise<string> {
  if (await ctx.exists(join(ctx.appDir, 'src'))) return 'src/';
  return (await ctx.exists(join(ctx.appDir, 'app'))) ? '' : 'src/';
}

const addressFiles = async (ctx: AppContext): Promise<AddressFiles> => ({
  src: await srcPrefix(ctx),
  key: 'EXPO_PUBLIC_API_URL',
  env: 'process.env.EXPO_PUBLIC_API_URL',
});

const syncSkills = async (ctx: AppContext): Promise<Operation[]> => [
  {
    kind: 'run',
    bin: 'npx',
    args: ['-y', '@expo/agent-cli@1', 'skills:sync', '--agent', 'claude-code', '--no-followups'],
    cwd: ctx.appDir,
    touches: ['.claude', '.agents', 'AGENTS.md', 'package.json'].map((p) => join(ctx.appDir, p)),
    expect: 'links the skills that ship with the installed Expo packages',
  },
  {
    kind: 'note',
    level: 'info',
    text: 'Expo links the skills that come with your installed packages. A new app may have none yet. Run "joinends skill update" after you add packages.',
  },
];

/** The template's tab bar only opens screens it lists. Apps with another layout find the screen by its path. */
async function addTab(ctx: AppContext, src: string): Promise<Operation[]> {
  const tab = (file: string, close: string, code: string): Operation => ({
    kind: 'patch',
    path: join(ctx.appDir, ...`${src}components/${file}`.split('/')),
    label: 'add a tab for the sample screen',
    apply(current) {
      if (current.includes('connection-check')) return { status: 'already-applied' };
      // After the tab for "explore", which the template lists last.
      const last = current.indexOf(close, current.indexOf('name="explore"'));
      if (!current.includes('name="explore"') || last < 0)
        return {
          status: 'cannot-apply',
          reason: 'the tabs were changed',
          manualStep: `To open the sample screen from the tab bar, add:\n${code.trim()}`,
        };
      const at = last + close.length;
      return { status: 'changed', content: `${current.slice(0, at)}\n${code}${current.slice(at)}` };
    },
  });
  if (!(await ctx.exists(join(ctx.appDir, ...`${src}components/app-tabs.tsx`.split('/'))))) return [];
  return [
    tab(
      'app-tabs.tsx',
      '</NativeTabs.Trigger>',
      '      <NativeTabs.Trigger name="connection-check">\n        <NativeTabs.Trigger.Label>Connection</NativeTabs.Trigger.Label>\n      </NativeTabs.Trigger>',
    ),
    tab(
      'app-tabs.web.tsx',
      '</TabTrigger>',
      '          <TabTrigger name="connection-check" href="/connection-check" asChild>\n            <TabButton>Connection</TabButton>\n          </TabTrigger>',
    ),
  ];
}

export const expo: FrameworkAdapter = {
  id: 'expo',
  displayName: 'Expo (React Native)',
  ecosystem: 'js',
  sides: ['frontend'],
  docsUrl: 'https://docs.expo.dev',
  testedWith: { 'create-expo-app': '5', expo: '58' },
  clientEnvPrefix: 'EXPO_PUBLIC_',
  clientOnly: true,
  defaultPort: DEFAULT_PORT,
  supportsModular: false,

  roleFor: () => 'mobile',
  requirements: (pm) => nodeRequirements(pm, '>=20.19'),

  async scaffold({ appDir }) {
    return [
      {
        kind: 'run',
        bin: 'npx',
        args: ['-y', 'create-expo-app@5', basename(appDir), '--template', 'default', '--no-install', '--yes'],
        cwd: dirname(appDir),
        touches: [appDir],
        expect: 'TypeScript, Expo Router',
        creates: [join(appDir, 'package.json')],
      },
    ];
  },

  async normalize(ctx) {
    const git = join(ctx.appDir, '.git');
    return [
      // create-expo-app makes a repository of its own, which would hide the app from the project's one.
      ...((await ctx.exists(git)) ? [{ kind: 'remove' as const, path: git, reason: 'the project has its own' }] : []),
      ...(await joinWorkspace(ctx)),
      ensureLines(join(ctx.appDir, '.gitignore'), 'keep .env out of git', ['.env', '!.env.example']),
      // React Native cannot load packages through Yarn's Plug'n'Play.
      ...(ctx.app.packageManager === 'yarn'
        ? [ensureLines(join(ctx.appDir, '.yarnrc.yml'), 'use node_modules', ['nodeLinker: node-modules'])]
        : []),
      ...installOperations(ctx),
    ];
  },

  addPackages: addJsPackages,
  dev: ({ app }) => runScript(app.packageManager, 'start', ['--port', String(app.port ?? DEFAULT_PORT)]),
  devScript: ({ app }) => `expo start --port ${app.port ?? DEFAULT_PORT}`,
  dependencies: jsDependencies,

  // Writes expo-env.d.ts, which Expo keeps out of git.
  ci: (ctx) => jsCi(ctx, { beforeTypes: 'expo customize tsconfig.json' }),
  async detect(ctx, dir) {
    const found = await detectJs(ctx, dir, { name: 'expo', title: 'Expo', major: '58' });
    if (!found) return null;
    const port = /--port[ =](\d+)/.exec(found.pkg.scripts?.['start'] ?? '')?.[1];
    const router = found.pkg.dependencies?.['expo-router'] !== undefined;
    return {
      packageManager: found.packageManager,
      role: 'mobile',
      port: port ? Number(port) : DEFAULT_PORT,
      portFixed: false,
      warnings: [
        ...found.warnings,
        ...(router
          ? []
          : ['does not use Expo Router, so the sample page from "joinends connect" will not show up as a screen.']),
      ],
    };
  },

  asClient: {
    address: async (ctx) => clientAddress(ctx, await addressFiles(ctx)),
    async use(ctx, apiUrl) {
      const src = await srcPrefix(ctx);
      return [
        ...(await connectClient(ctx, apiUrl, {
          ...(await addressFiles(ctx)),
          page: async (helper) => [
            {
              path: `${src}app/connection-check.tsx`,
              content: await renderTemplate('connect/expo-screen.tsx.ejs', { helper, up: '../' }),
            },
          ],
        })),
        ...(await addTab(ctx, src)),
        {
          kind: 'note',
          level: 'info',
          text: `On a phone, "localhost" means the phone. To call the backend from one, set EXPO_PUBLIC_API_URL in ${ctx.app.path === '.' ? '' : `${ctx.app.path}/`}.env to your computer's address on the network, and start the backend so that it accepts connections from the network.`,
        },
      ];
    },
  },
  nativeSkills: { 'expo-agent-cli': { add: syncSkills, update: syncSkills } },
  mapPath: async (ctx, path) => (path.startsWith('src/') ? `${await srcPrefix(ctx)}${path.slice(4)}` : path),
  templateData: async (ctx) => ({ ext: '', src: await srcPrefix(ctx), env: 'process.env.EXPO_PUBLIC_' }),
  generators: [],
};
