import { join } from 'node:path';
import type { AppContext } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';
import { renderTemplate } from '../../core/template.js';

export interface ClientFiles {
  /** Folder that holds lib/, relative to the app, e.g. "src/" or "". */
  src: string;
  /** Name of the variable with the backend's address, with the framework's public prefix. */
  key?: string;
  /** How code reads that variable. */
  env: string;
  /** Import line the helper needs to read that variable. */
  imports?: string;
  /** Where the address is kept, when that is not the helper itself. `before` is the text in front of it. */
  address?: { file: string; before: string };
  /** The variable can only be read while a function runs. */
  perCall?: boolean;
  /** Changes to other files, such as settings. */
  settings?: Operation[];
  /** The page that makes the sample call. */
  page(helper: string): Promise<{ path: string; content: string }[]>;
}

/** Gives a frontend a helper that calls the backend, and a page that shows it works. */
export async function connectClient(ctx: AppContext, apiUrl: string, files: ClientFiles): Promise<Operation[]> {
  const at = (path: string): string => join(ctx.appDir, ...path.split('/'));
  const theirs = await ctx.read(at(`${files.src}lib/api.ts`));
  const helper = theirs === null || theirs.includes(`API_URL = ${files.env}`) ? 'api' : 'backend'; // keep clear of the user's own api.ts
  const file = `${files.src}lib/${helper}.ts`;
  const address = files.address ?? { file, before: `${files.env} ?? '` };
  const existing = (await ctx.read(at(address.file))) ?? '';
  const start = existing.indexOf(address.before);
  const current = start < 0 ? undefined : existing.slice(start + address.before.length).split("'")[0];
  if (current !== undefined && current !== apiUrl) {
    return [
      {
        kind: 'note',
        level: 'todo',
        text: `${ctx.app.id} already calls ${current}, so that was kept. To call ${apiUrl} instead, change it in ${address.file}${files.key ? ` and set ${files.key}` : ''}.`,
      },
    ];
  }
  return [
    {
      kind: 'write',
      path: at(file),
      content: await renderTemplate('connect/api.ts.ejs', {
        imports: files.imports ?? '',
        perCall: files.perCall ?? false,
        value: files.address ? files.env : `${files.env} ?? '${apiUrl}'`,
      }),
      ifExists: 'skip',
    },
    ...(await files.page(helper)).map(
      (p): Operation => ({ kind: 'write', path: at(p.path), content: p.content, ifExists: 'skip' }),
    ),
    ...(files.settings ?? []),
    ...(files.key
      ? [
          {
            kind: 'env' as const,
            path: at('.env.example'),
            heading: 'Backend',
            replaceExisting: false,
            entries: [{ key: files.key, placeholder: apiUrl }],
          },
        ]
      : []),
    {
      kind: 'note',
      level: 'info',
      text: `To see ${ctx.app.id} call the backend, run "joinends dev" and open http://localhost:${ctx.app.port}/connection-check`,
    },
  ];
}
