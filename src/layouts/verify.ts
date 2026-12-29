import { appContext } from '../core/context.js';
import type { PlanContext } from '../core/contracts/adapter.js';
import type { App } from '../core/contracts/manifest.js';
import type { Registry } from '../core/registry.js';
import { defaultConnection } from './connect.js';

/** What one frontend calls, compared with where the backends run according to joinends.json. */
export type Link = { client: App } & (
  | { status: 'ok'; url: string; api: App; staleExample?: string }
  /** A path on the frontend itself, which its development server passes on. */
  | { status: 'proxied'; url: string }
  | { status: 'wrong'; url: string; problem: string; fix: string }
  /** There is nothing to check, and that is fine. */
  | { status: 'skipped'; reason: string }
);

export const origin = (app: App): string => `http://localhost:${app.port}`;

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);
/** Port and path of an address on this computer, or null for any other address. */
function localPlace(url: string): { port: string; path: string } | null {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !LOCAL.has(parsed.hostname)) return null;
  return {
    port: parsed.port || (parsed.protocol === 'https:' ? '443' : '80'),
    path: parsed.pathname.replace(/\/+$/, ''),
  };
}

export async function findLinks(ctx: PlanContext, registry: Registry): Promise<Link[]> {
  const { apps } = ctx.manifest;
  const apis = await Promise.all(
    apps.flatMap((app) => {
      const { asApi } = registry.adapter(app.framework);
      return asApi && (app.role === 'api' || app.role === 'fullstack')
        ? [asApi.baseUrl(appContext(ctx, app)).then((url) => ({ app, url, place: localPlace(url) }))]
        : [];
    }),
  );
  const usual = defaultConnection(ctx.manifest, registry)?.api;
  const links: Link[] = [];
  for (const client of apps) {
    const { asClient } = registry.adapter(client.framework);
    if (!asClient || apis.length === 0) continue;
    const address = await asClient.address(appContext(ctx, client));
    if (!address) {
      // An app with its own pages does not need another frontend, so that is not a mistake.
      if (!apis.some((a) => a.app.role === 'api')) continue;
      links.push({ client, status: 'skipped', reason: 'is not connected to a backend. "joinends connect" does that.' });
      continue;
    }
    const { url, from, key, example } = address;
    if (url.startsWith('/') && !url.startsWith('//')) {
      links.push({ client, status: 'proxied', url: `${origin(client)}${url}` });
      continue;
    }
    const place = localPlace(url);
    if (!place && /^https?:\/\//.test(url) && URL.canParse(url)) {
      links.push({
        client,
        status: 'skipped',
        reason: `calls ${url} (${from}), which is not on this computer, so that was not checked.`,
      });
      continue;
    }
    const samePort = apis.find((a) => place && a.place?.port === place.port);
    // The usual path is the one for a separate API. An app with its own pages may answer on any.
    if (samePort && (samePort.app.role === 'fullstack' || samePort.place?.path === place?.path)) {
      const old = example === undefined ? null : localPlace(example);
      const stale =
        old &&
        !apis.some((a) => a.place?.port === old.port && (a.app.role === 'fullstack' || a.place.path === old.path));
      links.push({
        client,
        status: 'ok',
        url,
        api: samePort.app,
        ...(stale && example ? { staleExample: example } : {}),
      });
      continue;
    }
    const wanted = samePort ? [samePort] : usual ? apis.filter((a) => a.app === usual) : apis;
    const variable = from === 'your shell' || from.startsWith('.env');
    const where = from === 'your shell' || client.path === '.' ? from : `${client.path}/${from}`;
    links.push({
      client,
      status: 'wrong',
      url,
      problem: `${client.id} calls ${url || 'an empty address'}, but ${wanted.map((a) => `${a.app.id} is at ${a.url}`).join(' and ')}`,
      fix: `Change ${variable ? key : 'the address'} in ${where}${wanted.length === 1 ? ` to ${wanted[0]?.url}` : ''}.`,
    });
  }
  return links;
}
