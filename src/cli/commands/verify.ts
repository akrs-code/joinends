import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { parseEnv, stripVTControlCharacters } from 'node:util';
import { appContext, planContext } from '../../core/context.js';
import type { PlanContext } from '../../core/contracts/adapter.js';
import type { App } from '../../core/contracts/manifest.js';
import { AbortedError, UserError } from '../../core/errors.js';
import type { Note } from '../../core/executor/executor.js';
import { loadManifest } from '../../core/manifest/store.js';
import { findLinks, type Link, origin } from '../../layouts/verify.js';
import { registry } from '../registry.js';
import { endedBecause, type RunningApp, refuseIfBlocked, runnable, withServers } from '../servers.js';
import type { Ui } from '../ui.js';

const PAGE = '/connection-check';
const KEPT_LINES = 500;
const SHOWN_LINES = 15;

type Outcome =
  { ok: true; text: string; detail?: string; warning?: string } | { ok: false; text: string; detail?: string };

/** Waits until an app answers. Nuxt answers 503 while it still builds, so that does not count. */
async function firstAnswer(url: string, deadline: number, over: AbortSignal): Promise<number | null> {
  while (Date.now() < deadline && !over.aborted) {
    const signal = AbortSignal.any([over, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]);
    const status = await fetch(url, { signal, headers: { Accept: 'text/html,application/json' } })
      .then(async (r) => {
        await r.body?.cancel();
        return r.status;
      })
      .catch(() => null);
    if (status !== null && status !== 503) return status;
    await wait(300);
  }
  return null;
}

/** The port an app says it uses, when that is not the one in joinends.json. */
export function otherPort(lines: string[], port: number | undefined): string | undefined {
  const ports = lines.flatMap((l) =>
    [...l.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/g)].map((m) => m[1]),
  );
  return ports.includes(String(port)) ? undefined : ports[0];
}

/** The end of what an app printed. Java prints the reason of a crash far above its last line. */
export function lastMessages(lines: string[]): string {
  if (lines.length === 0) return 'It printed no messages.';
  const end = lines.slice(-SHOWN_LINES);
  const reason = lines.findLast((l) => /^\s*Caused by: /.test(l));
  return [
    'Its last messages:',
    ...(reason && !end.includes(reason) ? [reason, '...'] : []),
    ...end,
    ...(lines.length > end.length ? ['Run "joinends verify --verbose" to see all of them.'] : []),
  ].join('\n');
}

/** A forgotten .env is the usual reason why a new or freshly cloned app does not start. */
export async function missingEnv(ctx: PlanContext, app: App): Promise<string | null> {
  const { appDir } = appContext(ctx, app);
  const example = await ctx.read(join(appDir, '.env.example'));
  if (example === null) return null;
  const folder = app.path === '.' ? '' : `${app.path}/`;
  const env = await ctx.read(join(appDir, '.env'));
  if (env === null) return `${folder}.env does not exist. Copy ${folder}.env.example to it and fill in the values.`;
  const has = parseEnv(env);
  const missing = Object.keys(parseEnv(example)).filter((key) => !(key in has) && !(key in process.env));
  return missing.length > 0 ? `${folder}.env does not have ${missing.join(', ')}, which .env.example lists.` : null;
}

async function checkStart(server: RunningApp, lines: string[], seconds: number, over: AbortSignal): Promise<Outcome> {
  const { app } = server;
  const own = new AbortController();
  const signal = AbortSignal.any([over, own.signal]);
  const deadline = Date.now() + seconds * 1000;
  const page = registry.adapter(app.framework).asClient || app.role === 'api' ? PAGE : '/';
  const ask = async () => {
    const status = await firstAnswer(`${origin(app)}${page}`, deadline, signal);
    // The sample page may be deleted. The home page then shows whether the frontend works.
    return status === 404 && app.role !== 'api' ? firstAnswer(origin(app), deadline, signal) : status;
  };
  const result = await Promise.race([ask(), server.ended]);
  own.abort();
  const last = lastMessages(lines);
  if (typeof result === 'object' && result !== null)
    return {
      ok: false,
      text: endedBecause(server, result),
      detail: result.missing ? 'Run "joinends doctor" to see how to install it.' : last,
    };
  if (result === null) {
    const other = otherPort(lines, app.port);
    return {
      ok: false,
      text: other
        ? `${app.id} runs on port ${other}, but joinends.json says ${app.port}`
        : `${app.id} did not answer on ${origin(app)} within ${seconds} seconds`,
      detail: last,
    };
  }
  return result >= 500
    ? { ok: false, text: `${app.id} runs, but answers with error ${result}`, detail: last }
    : { ok: true, text: `${app.id} runs on ${origin(app)}` };
}

/** Why a browser would not send JSON after this answer to its OPTIONS request, or null when it would. */
function jsonBlocked(preflight: Response, from: string): { reason: string; fix: string } | null {
  if (!preflight.ok)
    return {
      reason: `the backend answers the OPTIONS request that comes first with ${preflight.status}`,
      fix: 'Let the CORS setup of the backend answer OPTIONS requests, before anything that asks for a login.',
    };
  if (!acceptsOrigin(preflight, from))
    return {
      reason: `the answer to the OPTIONS request that comes first does not accept ${from}`,
      fix: 'Let the CORS setup of the backend answer OPTIONS requests too.',
    };
  // POST itself never needs permission, so only the header counts.
  const headers = (preflight.headers.get('access-control-allow-headers') ?? '').split(',');
  return headers.some((h) => ['*', 'content-type'].includes(h.trim().toLowerCase()))
    ? null
    : {
        reason: 'the backend does not accept the Content-Type header',
        fix: 'Add Content-Type to the allowed headers in the CORS setup of the backend.',
      };
}

/** The methods a browser would not use after these answers to its OPTIONS requests. */
function blockedMethods(preflights: Map<string, Response>, from: string): string[] {
  const blocked = [...preflights].flatMap(([method, answer]) => {
    const allowed = (answer.headers.get('access-control-allow-methods') ?? '').split(',').map((m) => m.trim());
    return answer.ok && acceptsOrigin(answer, from) && allowed.some((m) => m === '*' || m.toUpperCase() === method)
      ? []
      : [method];
  });
  // Edits use PUT or PATCH, depending on the framework, so one of the two is enough.
  return blocked.includes('PUT') && blocked.includes('PATCH') ? blocked : blocked.filter((m) => m === 'DELETE');
}

const acceptsOrigin = (r: Response, from: string): boolean =>
  ['*', from].includes(r.headers.get('access-control-allow-origin') ?? '');

/** Makes the calls the browser would make from the frontend's page, and reads the answers as a browser would. */
export async function checkCall(client: App, url: string): Promise<Outcome> {
  const from = origin(client);
  const target = `${url}${PAGE}`;
  const sameOrigin = new URL(target).origin === from;
  const request = (init: RequestInit = {}): Promise<Response> =>
    fetch(target, {
      ...init,
      headers: { Accept: 'application/json', Origin: from, ...init.headers },
      signal: AbortSignal.timeout(30_000),
    });
  try {
    const answer = await request();
    const body = await answer.text();
    const missing = answer.status === 404;
    if (!answer.ok && !missing)
      return { ok: false, text: `${client.id} calls ${target}, which answers with error ${answer.status}` };

    const good: Outcome = {
      ok: true,
      text: `${client.id} reaches ${url}`,
      ...(missing ? { detail: `${PAGE} is not there, so only the connection itself was checked` } : {}),
    };
    // A browser asks nothing about calls to the page's own address.
    if (sameOrigin && missing) return good;
    // What a browser asks before it sends JSON. Only the question is sent, so nothing is saved.
    const ask = async (method: string): Promise<Response> => {
      const reply = await request({
        method: 'OPTIONS',
        redirect: 'manual', // a browser does not follow one here
        headers: { 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'content-type' },
      });
      await reply.body?.cancel();
      return reply;
    };
    const preflight = sameOrigin ? null : await ask('POST');

    // Not every framework adds the CORS headers to a 404, but they all answer a browser's question about them.
    if (preflight && !acceptsOrigin(answer, from) && !(missing && acceptsOrigin(preflight, from)))
      return {
        ok: false,
        text: `A browser would block ${client.id}: the backend at ${url} does not accept calls from ${from}`,
        detail: `Run "joinends connect". If CORS_ORIGINS is set in the backend's .env, add ${from} there too.`,
      };
    if (!missing && !/"status"\s*:\s*"ok"/.test(body))
      return { ok: false, text: `${client.id} calls ${target}, but the answer does not come from the backend` };
    const blocked = preflight && jsonBlocked(preflight, from);
    if (blocked)
      return {
        ok: false,
        text: `${client.id} can read from ${url}, but a browser would block JSON it sends: ${blocked.reason}`,
        detail: blocked.fix,
      };
    if (!preflight) return good;
    const others = new Map<string, Response>();
    for (const method of ['PUT', 'PATCH', 'DELETE']) others.set(method, await ask(method));
    const refused = blockedMethods(others, from);
    // Only a warning, because not every backend has edits and deletes.
    return refused.length === 0
      ? good
      : {
          ...good,
          warning: `A browser would block ${new Intl.ListFormat('en-GB').format(refused)} calls from ${client.id} to ${url}. If it edits or deletes something there, allow them in the CORS setup of the backend.`,
        };
  } catch (error) {
    const cause = (error as Error & { cause?: { code?: string } }).cause?.code ?? (error as Error).message;
    return { ok: false, text: `${client.id} got no answer from ${target}`, detail: cause };
  }
}

export async function verify(ui: Ui, opts: { timeout: number }): Promise<void> {
  const { root, manifest } = await loadManifest(resolve(ui.options.cwd ?? process.cwd()));
  const ctx = planContext(root, manifest);
  const links = await findLinks(ctx, registry);
  const apps = await runnable(ctx, manifest.apps);
  const notes: Note[] = [];
  let failures = 0;
  const report = (o: Outcome): void => {
    if (!o.ok) failures++;
    ui.step(o.ok ? 'done' : 'fail', o.text, o.detail);
  };
  const finish = (): void => {
    ui.notes(notes);
    ui.result(failures === 0, notes);
    if (failures > 0) throw new UserError(`${failures} ${failures === 1 ? 'problem' : 'problems'} found.`);
  };

  if (!ui.options.dryRun) await refuseIfBlocked(apps, 'If "joinends dev" is running, stop it first.');

  if (links.length > 0) ui.group('Addresses');
  for (const link of links) {
    if (link.status === 'skipped') notes.push({ level: 'warn', text: `${link.client.id} ${link.reason}` });
    else if (link.status === 'wrong') report({ ok: false, text: link.problem, detail: link.fix });
    else if (link.status === 'proxied') ui.step('done', `${link.client.id} calls ${link.url} on its own server`);
    else {
      ui.step('done', `${link.client.id} calls ${link.url}, where ${link.api.id} should run`);
      if (link.staleExample)
        notes.push({
          level: 'warn',
          text: `${link.client.id}: .env.example still says ${link.staleExample}. Change it, because other people copy that file.`,
        });
    }
  }
  if (ui.options.dryRun) {
    finish();
    return ui.line('\nDry run: nothing was started.');
  }

  ui.group(`Starting ${apps.map((a) => a.app.id).join(' and ')}`);
  const output = new Map<string, string[]>(apps.map((a) => [a.app.id, []]));
  const over = new AbortController();
  const work = async (servers: RunningApp[]): Promise<void> => {
    const up = new Set<string>();
    await Promise.all(
      servers.map(async (server) => {
        const outcome = await checkStart(server, output.get(server.app.id) ?? [], opts.timeout, over.signal);
        const env = outcome.ok ? null : await missingEnv(ctx, server.app);
        if (over.signal.aborted) return;
        if (env) outcome.detail = `${env}\n${outcome.detail ?? ''}`.trim();
        if (outcome.ok) up.add(server.app.id);
        report(outcome);
      }),
    );
    if (over.signal.aborted) return;
    const calls = links.filter((l): l is Extract<Link, { url: string; status: 'ok' | 'proxied' }> =>
      l.status === 'ok' ? up.has(l.client.id) && up.has(l.api.id) : l.status === 'proxied' && up.has(l.client.id),
    );
    if (calls.length > 0) ui.group('Calling the backend as a browser would');
    for (const link of calls) {
      const outcome = await checkCall(link.client, link.url);
      report(outcome);
      if (outcome.ok && outcome.warning) notes.push({ level: 'warn', text: outcome.warning });
    }
  };
  const result = await withServers(
    apps,
    {
      onLine: (app, raw) => {
        const line = stripVTControlCharacters(raw).trimEnd();
        if (ui.options.verbose) ui.line(`${app.id} | ${line}`);
        const lines = output.get(app.id);
        if (!line || !lines) return;
        lines.push(line);
        if (lines.length > KEPT_LINES) lines.shift();
      },
    },
    async (servers, stopped) => {
      const ended = await Promise.race([work(servers).then(() => 'done' as const), stopped]);
      over.abort();
      return ended;
    },
  );
  if (result === null) throw new AbortedError();
  finish();
  ui.line(
    `\nEverything runs${links.some((l) => l.status === 'ok' || l.status === 'proxied') ? ' and works together' : ''}. The apps were stopped again.`,
  );
}
