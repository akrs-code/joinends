import { join } from 'node:path';
import { appContext } from '../core/context.js';
import type { PlanContext } from '../core/contracts/adapter.js';
import type { Operation } from '../core/contracts/operations.js';
import { commandLine } from '../core/executor/executor.js';
import { MANIFEST_FILE, parseManifest } from '../core/manifest/store.js';
import { replaceManagedBlock } from '../core/patch/anchor.js';
import { ensureLines } from '../core/patch/lines.js';
import type { Registry } from '../core/registry.js';
import { ciOperations } from './ci.js';
import { composeOperation, taskFile } from './monorepo.js';

/** Keeps the shared project summary in AGENTS.md in step with joinends.json. */
export function agentsOperation(ctx: PlanContext, registry: Registry, opts: { addIfMissing: boolean }): Operation {
  return {
    kind: 'patch',
    path: join(ctx.root, 'AGENTS.md'),
    label: 'update the project summary',
    ...(opts.addIfMissing ? { createWith: '' } : {}),
    async apply(current) {
      // Read again: apps may have been added earlier in this run.
      const text = await ctx.read(join(ctx.root, MANIFEST_FILE));
      const manifest = text === null ? ctx.manifest : parseManifest(text, MANIFEST_FILE);
      const rows = manifest.apps.map((app) => {
        const adapter = registry.adapter(app.framework);
        const dev = commandLine(adapter.dev(appContext({ ...ctx, manifest }, app)));
        const db = Object.keys(app.recipes).find((id) => id.startsWith('db:'));
        const extras = [
          db ? registry.recipe(db).title : null,
          app.structure === 'modular' ? `modules in \`${app.modulesDir}/\`` : null,
        ].filter(Boolean);
        return `| ${app.id} | \`${app.path}\` | ${adapter.displayName}${extras.length ? ` (${extras.join(', ')})` : ''} | ${app.packageManager} | \`${dev}\` |`;
      });
      const { orchestrator, compose, ci } = manifest.layout;
      const shared = [
        orchestrator === 'turbo'
          ? 'Turborepo runs shared tasks from the root: `dev`, `build`, `lint` and `test`.'
          : null,
        orchestrator === 'just' || orchestrator === 'make'
          ? `\`${orchestrator} dev\` starts every app and \`${orchestrator} install\` installs their packages.`
          : null,
        ci ? 'GitHub runs the tests of every app on each push (`.github/workflows/tests.yml`).' : null,
        compose ? 'Start the database with `docker compose up -d --wait`.' : null,
      ]
        .filter(Boolean)
        .join(' ');
      const body = [
        `## Project layout`,
        '',
        '| App | Folder | Framework | Package manager | Start |',
        '| --- | --- | --- | --- | --- |',
        ...rows,
        '',
        ...(shared ? [shared, ''] : []),
        "Start every app at once with `joinends dev`, or run each command from the app's own folder. Generate code with `joinends g resource <name> --app <id>` so it is registered.",
      ];
      return replaceManagedBlock(current, body.join('\n'), opts);
    },
  };
}

export async function rootFiles(ctx: PlanContext, registry: Registry, opts: { git: boolean }): Promise<Operation[]> {
  const at = (file: string): string => join(ctx.root, file);
  const operations: Operation[] = [
    ensureLines(at('.gitignore'), 'ignore system files and secrets', [
      '.DS_Store',
      'Thumbs.db',
      '.env',
      '!.env.example',
    ]),
    {
      kind: 'write',
      path: at('.gitattributes'),
      content: '* text=auto\n*.sh text eol=lf\nbin/* text eol=lf\n',
      ifExists: 'skip',
    },
    agentsOperation(ctx, registry, { addIfMissing: true }),
    // Claude Code skips AGENTS.md files when any CLAUDE.md exists (Laravel ships one), so import it.
    { kind: 'write', path: at('CLAUDE.md'), content: '@AGENTS.md\n', ifExists: 'skip' },
  ];
  operations.push(...(await taskFile(ctx, registry)), ...composeOperation(ctx), ...(await ciOperations(ctx, registry)));
  if (opts.git)
    operations.push({ kind: 'run', bin: 'git', args: ['init', '--quiet'], cwd: ctx.root, touches: [at('.git')] });
  return operations;
}
