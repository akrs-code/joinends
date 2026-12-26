import { basename, join } from 'node:path';
import type { FrameworkAdapter } from '../../core/contracts/adapter.js';
import type { Operation, PatchResult } from '../../core/contracts/operations.js';
import { insertAtAnchor } from '../../core/patch/anchor.js';
import { importing, wrapHandler } from '../../core/patch/go.js';
import { ensureLines } from '../../core/patch/lines.js';
import { addOrigins, originsInEnv } from '../../core/patch/origins.js';
import { edited } from '../../core/patch/result.js';
import { renderTemplate } from '../../core/template.js';
import { goCi } from '../_shared/ci.js';
import { addGoPackages, goDependencies, goFiles, goModule, goRequirements, goTidy } from '../_shared/go.js';
import { goGenerators } from './generators.js';

const DEFAULT_PORT = 8080;
export const ROUTE_ANCHOR = 'joinends:routes';
export const SETUP_ANCHOR = 'joinends:setup';
const CREATED = /^[ \t]*(\w+) := http\.NewServeMux\(\)\n/m;

/** The variable that holds the router. */
export const muxName = (source: string): string => CREATED.exec(source)?.[1] ?? 'mux';

/** Go matches the most specific route first, so new routes can go right below the line that creates the router. */
export function addAnchor(source: string): PatchResult {
  if (source.includes(ROUTE_ANCHOR)) return { status: 'already-applied' };
  const created = CREATED.exec(source);
  const marker = `// Generated routes are added above this line. ${ROUTE_ANCHOR}`;
  if (!created)
    return {
      status: 'cannot-apply',
      reason: 'the line that creates the router was not found',
      manualStep: `Put this line where you add routes:\n${marker}`,
    };
  const indent = /^[ \t]*/.exec(created[0])?.[0] ?? '\t';
  return { status: 'changed', content: source.replace(created[0], () => `${created[0]}${indent}${marker}\n`) };
}

export const go: FrameworkAdapter = {
  id: 'go',
  displayName: 'Go',
  ecosystem: 'go',
  sides: ['backend'],
  docsUrl: 'https://go.dev/doc/articles/wiki/',
  testedWith: { go: '1.27' },
  defaultPort: DEFAULT_PORT,
  supportsModular: true,
  modulesDir: 'internal/modules',

  roleFor: () => 'api',
  requirements: goRequirements,

  // Go has no project generator. "go mod init" makes the module; the server uses Go's own net/http.
  async scaffold(ctx) {
    const { appDir, app } = ctx;
    const module = `example.com/${
      basename(appDir)
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[._-]+|[._-]+$/g, '') || 'app'
    }`;
    const data = { module, port: app.port ?? DEFAULT_PORT, routes: ROUTE_ANCHOR, setup: SETUP_ANCHOR };
    const file = async (path: string, template: string): Promise<Operation> => ({
      kind: 'write',
      path: join(appDir, ...path.split('/')),
      content: await renderTemplate(`go/${template}.ejs`, data),
      ifExists: 'skip',
    });
    return [
      await file('main.go', 'main.go'),
      await file('internal/web/web.go', 'web.go'),
      {
        kind: 'run',
        bin: 'go',
        args: ['mod', 'init', module],
        cwd: appDir,
        touches: goFiles(ctx),
        expect: 'go.mod',
        creates: [join(appDir, 'go.mod')],
      },
      goTidy(ctx),
    ];
  },

  async normalize(ctx) {
    return [
      ensureLines(join(ctx.appDir, '.gitignore'), 'ignore build output and secrets', [
        '/bin/',
        '*.exe',
        '*.test',
        '*.out',
        '.env',
        '.env.*',
        '!.env.example',
        '.DS_Store',
      ]),
    ];
  },

  addPackages: addGoPackages,
  dev: ({ app }) => ({ bin: 'go', args: ['run', '.'], env: { PORT: String(app.port ?? DEFAULT_PORT) } }),
  dependencies: goDependencies,

  ci: goCi,
  async detect(ctx, dir) {
    const main = await ctx.read(join(dir, 'main.go'));
    if (!main || !CREATED.test(main) || !(await ctx.exists(join(dir, 'go.mod')))) return null;
    const port = /\bPORT"\), "(\d+)"/.exec(main)?.[1] ?? /"[\w.]*:(\d{2,5})"/.exec(main)?.[1];
    return {
      packageManager: 'go',
      role: 'api',
      port: port ? Number(port) : DEFAULT_PORT,
      portFixed: !main.includes('"PORT"'),
      warnings: [],
    };
  },
  adopt: async (ctx) => [
    {
      kind: 'patch',
      path: join(ctx.appDir, 'main.go'),
      label: `add the ${ROUTE_ANCHOR} marker for generated routes`,
      apply: addAnchor,
    },
    {
      kind: 'write',
      path: join(ctx.appDir, 'internal', 'web', 'web.go'),
      content: await renderTemplate('go/web.go.ejs', {}),
      ifExists: 'skip',
    },
  ],

  asApi: {
    baseUrl: async ({ app }) => `http://localhost:${app.port ?? DEFAULT_PORT}`,
    async accept(ctx, origins) {
      const main = join(ctx.appDir, 'main.go');
      const cors = join(ctx.appDir, 'cors.go');
      const web = `${await goModule(ctx)}/internal/web`;
      return [
        ...(await addGoPackages(ctx, { runtime: ['github.com/rs/cors@v1'], dev: [] })),
        {
          kind: 'write',
          path: join(ctx.appDir, 'internal', 'web', 'web.go'),
          content: await renderTemplate('go/web.go.ejs', {}),
          ifExists: 'skip',
        },
        {
          kind: 'patch',
          path: cors,
          label: `let ${origins.join(' and ')} call it`,
          createWith: await renderTemplate('go/cors.go.ejs', { origins: '' }),
          apply(current) {
            const next = addOrigins(current, origins);
            return next === null
              ? {
                  status: 'cannot-apply',
                  reason: 'cors.go looks different than expected',
                  manualStep: `Allow ${origins.join(' and ')} there.`,
                }
              : edited(current, next);
          },
        },
        {
          kind: 'patch',
          path: main,
          label: 'use the list of allowed frontends',
          apply: (current) => wrapHandler(current, 'allowOrigins', muxName(current)),
        },
        { kind: 'patch', path: main, label: `add the ${ROUTE_ANCHOR} marker for generated routes`, apply: addAnchor },
        {
          kind: 'patch',
          path: main,
          label: 'add /connection-check',
          apply(current) {
            if (current.includes('/connection-check')) return { status: 'already-applied' };
            const route = `${muxName(current)}.HandleFunc("GET /connection-check", func(w http.ResponseWriter, _ *http.Request) {\n\tweb.JSON(w, http.StatusOK, map[string]string{"status": "ok"})\n})`;
            return importing(insertAtAnchor(current, ROUTE_ANCHOR, route), [web]);
          },
        },
        originsInEnv(join(ctx.appDir, '.env.example'), origins),
        goTidy(ctx),
      ];
    },
  },
  templateData: async (ctx) => ({ module: await goModule(ctx) }),
  generators: goGenerators,
};
