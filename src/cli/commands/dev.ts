import { resolve } from 'node:path';
import { styleText } from 'node:util';
import { planContext } from '../../core/context.js';
import { UserError } from '../../core/errors.js';
import { commandLine } from '../../core/executor/executor.js';
import { loadManifest, selectApp } from '../../core/manifest/store.js';
import { endedBecause, refuseIfBlocked, runnable, withServers } from '../servers.js';
import type { Ui } from '../ui.js';

const COLORS = ['cyan', 'magenta', 'yellow', 'green', 'blue'] as const;

export async function dev(ui: Ui, ids: string[]): Promise<void> {
  const { root, manifest } = await loadManifest(resolve(ui.options.cwd ?? process.cwd()));
  const chosen = ids.length > 0 ? [...new Set(ids)].map((id) => selectApp(manifest, id)) : manifest.apps;
  const apps = await runnable(planContext(root, manifest), chosen);

  if (ui.options.dryRun) {
    for (const { app, command } of apps)
      ui.line(`  ${app.id}: in ${app.path}, run "${commandLine(command)}"  ->  http://localhost:${app.port}`);
    return ui.line('\nDry run: nothing was started.');
  }
  await refuseIfBlocked(apps);

  const width = Math.max(...apps.map((a) => a.app.id.length));
  ui.line(`Starting ${apps.map((a) => a.app.id).join(' and ')}. Press Ctrl+C to stop.`);
  for (const { app } of apps) ui.line(`  ${app.id.padEnd(width)}  http://localhost:${app.port}`);
  ui.line();

  const tags = new Map(
    apps.map(({ app }, i) => [app.id, styleText(COLORS[i % COLORS.length] ?? 'cyan', app.id.padEnd(width))]),
  );
  const first = await withServers(
    apps,
    {
      env: process.stdout.isTTY ? { FORCE_COLOR: '1' } : {},
      onLine: (app, line) => ui.line(`${tags.get(app.id)} | ${line}`),
    },
    (servers, stopped) =>
      Promise.race([stopped, ...servers.map(async (server) => ({ server, result: await server.ended }))]),
  );

  if (first === null) return ui.line('\nStopped.');
  throw new UserError(
    `${endedBecause(first.server, first.result)}${apps.length > 1 ? ' The other apps were stopped too.' : ''}`,
    first.result.missing ? 'Run "joinends doctor" to see how to install it.' : 'Its last messages are above.',
  );
}
