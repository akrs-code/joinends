import { connect } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { styleText } from 'node:util';
import { appContext, planContext } from '../../core/context.js';
import type { App } from '../../core/contracts/manifest.js';
import { UserError } from '../../core/errors.js';
import { commandLine } from '../../core/executor/executor.js';
import { startServer } from '../../core/executor/process.js';
import { loadManifest, selectApp } from '../../core/manifest/store.js';
import { registry } from '../registry.js';
import { interrupted } from '../run.js';
import type { Ui } from '../ui.js';

const COLORS = ['cyan', 'magenta', 'yellow', 'green', 'blue'] as const;

const answers = (host: string, port: number): Promise<boolean> =>
  new Promise((done) => {
    const socket = connect({ host, port, timeout: 1000 });
    const end = (result: boolean) => () => {
      socket.destroy();
      done(result);
    };
    socket.once('connect', end(true)).once('error', end(false)).once('timeout', end(false));
  });
const inUse = async (port: number): Promise<boolean> =>
  (await Promise.all([answers('127.0.0.1', port), answers('::1', port)])).includes(true);

/** Checks everything first, so one missing thing does not leave the other servers running. */
async function problems(apps: { app: App; installed: boolean; install: string }[]): Promise<string[]> {
  const found: string[] = [];
  for (const { app, installed, install } of apps) {
    if (!installed)
      found.push(
        `${app.id}: its packages are not installed. Run "${install}" in ${app.path === '.' ? 'the project folder' : `${app.path}/`}.`,
      );
    if (app.port === undefined) continue;
    const twin = apps.find((a) => a.app !== app && a.app.port === app.port);
    if (twin)
      found.push(
        `${app.id} and ${twin.app.id} both use port ${app.port}. Change "port" for one of them in joinends.json.`,
      );
    else if (await inUse(app.port))
      found.push(
        `${app.id}: port ${app.port} is already in use. Stop the program that uses it, or change "port" in joinends.json.`,
      );
  }
  return [...new Set(found)];
}

export async function dev(ui: Ui, ids: string[]): Promise<void> {
  const { root, manifest } = await loadManifest(resolve(ui.options.cwd ?? process.cwd()));
  const chosen = ids.length > 0 ? [...new Set(ids)].map((id) => selectApp(manifest, id)) : manifest.apps;
  const ctx = planContext(root, manifest);
  const apps = await Promise.all(
    chosen.map(async (app) => {
      const adapter = registry.adapter(app.framework);
      const at = appContext(ctx, app);
      return { app, cwd: at.appDir, command: adapter.dev(at), ...(await adapter.dependencies(at)) };
    }),
  );

  if (ui.options.dryRun) {
    for (const { app, command } of apps)
      ui.line(`  ${app.id}: in ${app.path}, run "${commandLine(command)}"  ->  http://localhost:${app.port}`);
    return ui.line('\nDry run: nothing was started.');
  }
  const blocked = await problems(apps);
  if (blocked.length > 0) throw new UserError(`Nothing was started.\n${blocked.map((p) => `  ${p}`).join('\n')}`);

  const width = Math.max(...apps.map((a) => a.app.id.length));
  const color = process.stdout.isTTY ? { FORCE_COLOR: '1' } : {};
  ui.line(`Starting ${apps.map((a) => a.app.id).join(' and ')}. Press Ctrl+C to stop.`);
  for (const { app } of apps) ui.line(`  ${app.id.padEnd(width)}  http://localhost:${app.port}`);
  ui.line();

  const servers = apps.map(({ app, cwd, command }, i) => {
    const tag = styleText(COLORS[i % COLORS.length] ?? 'cyan', app.id.padEnd(width));
    const server = startServer(command.bin, command.args, {
      cwd,
      env: { ...color, ...command.env },
      onLine: (line) => ui.line(`${tag} | ${line}`),
    });
    return { app, command, ...server };
  });

  // Closing the terminal or a plain kill must stop the servers too.
  const stopped = new Promise<null>((done) => {
    interrupted.addEventListener('abort', () => done(null), { once: true });
    if (interrupted.aborted) done(null);
    for (const signal of ['SIGTERM', 'SIGHUP'] as const) process.once(signal, () => done(null));
  });
  const force = (): void => void servers.forEach((s) => void s.stop(true));
  process.once('exit', force);

  const first = await Promise.race([stopped, ...servers.map(async (s) => ({ ...s, result: await s.ended }))]);
  await Promise.all(servers.map((s) => s.stop()));
  const all = Promise.all(servers.map((s) => s.ended));
  await Promise.race([all, wait(5000, null, { ref: false })]);
  force();
  await all;
  process.off('exit', force);

  if (first === null) return ui.line('\nStopped.');
  // Windows reports a program that was killed with a huge number, which says nothing useful.
  const others = servers.length > 1 ? ' The other apps were stopped too.' : '';
  if (first.result.missing)
    throw new UserError(
      `"${first.command.bin}" was not found, so ${first.app.id} did not start.${others}`,
      'Run "joinends doctor" to see how to install it.',
    );
  throw new UserError(
    `${first.app.id} stopped${first.result.code === null || first.result.code > 255 ? '' : ` with exit code ${first.result.code}`}.${others}`,
    'Its last messages are above.',
  );
}
