import { appContext } from '../core/context.js';
import type { PlanContext } from '../core/contracts/adapter.js';
import type { App, Manifest } from '../core/contracts/manifest.js';
import type { OperationGroup } from '../core/contracts/operations.js';
import type { Registry } from '../core/registry.js';

export interface Connection {
  clients: App[];
  api: App;
}

/** What `init` connects: every web and mobile app to the backend. Null when it is not clear which app that is. */
export function defaultConnection(manifest: Manifest, registry: Registry): Connection | null {
  const clients = manifest.apps.filter(
    (a) => (a.role === 'web' || a.role === 'mobile') && registry.adapter(a.framework).asClient,
  );
  const apis = manifest.apps.filter((a) => a.role === 'api' && registry.adapter(a.framework).asApi);
  const api = apis.length === 1 ? apis[0] : apis.find((a) => a.id === 'backend');
  return api && clients.length > 0 ? { clients, api } : null;
}

export function connectGroups(ctx: PlanContext, registry: Registry, { clients, api }: Connection): OperationGroup[] {
  const at = appContext(ctx, api);
  const { asApi } = registry.adapter(api.framework);
  if (!asApi) return [];
  return [
    {
      id: `accept:${api.id}`,
      title: `Let ${clients.map((c) => c.id).join(' and ')} call ${api.id}`,
      plan: async () => {
        const missing = await asApi.missing?.(at);
        return missing
          ? [{ kind: 'note', level: 'todo', text: missing }]
          : asApi.accept(
              at,
              clients.map((c) => `http://localhost:${c.port}`),
            );
      },
    },
    ...clients.map(
      (client): OperationGroup => ({
        id: `connect:${client.id}`,
        title: `Connect ${client.id} to ${api.id}`,
        plan: async () =>
          (await asApi.missing?.(at))
            ? []
            : [
                ...((await registry
                  .adapter(client.framework)
                  .asClient?.use(appContext(ctx, client), await asApi.baseUrl(at))) ?? []),
              ],
      }),
    ),
  ];
}
