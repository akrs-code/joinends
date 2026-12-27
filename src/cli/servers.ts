import { connect } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { appContext } from '../core/context.js';
import type { PlanContext } from '../core/contracts/adapter.js';
import type { App } from '../core/contracts/manifest.js';
import { UserError } from '../core/errors.js';
import { type Server, startServer } from '../core/executor/process.js';
import { registry } from './registry.js';
import { interrupted } from './run.js';

export interface Runnable {
  app: App;
  cwd: string;
  command: { bin: string; args: string[]; env?: Record<string, string> };
  installed: boolean;
  install: string;
}
export type RunningApp = Runnable & Server;

export const runnable = (ctx: PlanContext, apps: App[]): Promise<Runnable[]> =>
  Promise.all(
    apps.map(async (app) => {
      const adapter = registry.adapter(app.framework);
      const at = appContext(ctx, app);
      return { app, cwd: at.appDir, command: adapter.dev(at), ...(await adapter.dependencies(at)) };
    }),
  );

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
async function problems(apps: Runnable[]): Promise<string[]> {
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

export async function refuseIfBlocked(apps: Runnable[], hint?: string): Promise<void> {
  const blocked = await problems(apps);
  if (blocked.length > 0) throw new UserError(`Nothing was started.\n${blocked.map((p) => `  ${p}`).join('\n')}`, hint);
}

/** Starts the apps, runs `work`, and stops them again, also after an error, Ctrl+C or a closed terminal. */
export async function withServers<T>(
  apps: Runnable[],
  opts: { env?: Record<string, string>; onLine(app: App, line: string): void },
  work: (servers: RunningApp[], stopped: Promise<null>) => Promise<T>,
): Promise<T> {
  // Closing the terminal or a plain kill must stop the servers too.
  const stopped = new Promise<null>((done) => {
    interrupted.addEventListener('abort', () => done(null), { once: true });
    if (interrupted.aborted) done(null);
    for (const signal of ['SIGTERM', 'SIGHUP'] as const) process.once(signal, () => done(null));
  });
  const servers = apps.map((a) => ({
    ...a,
    ...startServer(a.command.bin, a.command.args, {
      cwd: a.cwd,
      env: { ...opts.env, ...a.command.env },
      onLine: (line) => opts.onLine(a.app, line),
    }),
  }));
  const force = (): void => void servers.forEach((s) => void s.stop(true));
  process.once('exit', force);
  try {
    return await work(servers, stopped);
  } finally {
    await Promise.all(servers.map((s) => s.stop()));
    const all = Promise.all(servers.map((s) => s.ended));
    await Promise.race([all, wait(5000, null, { ref: false })]);
    force();
    await all;
    process.off('exit', force);
  }
}

/** What to tell the user about a server that ended by itself. */
export function endedBecause({ app, command }: Runnable, result: { code: number | null; missing: boolean }): string {
  if (result.missing) return `"${command.bin}" was not found, so ${app.id} did not start.`;
  // Windows reports a program that was killed with a huge number, which says nothing useful.
  return `${app.id} stopped${result.code === null || result.code > 255 ? '' : ` with exit code ${result.code}`}.`;
}
