import { join } from 'node:path';
import { parseEnv } from 'node:util';
import type { AppContext, ClientAddress } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';
import { renderTemplate } from '../../core/template.js';

/** Where a frontend keeps the backend's address. */
export interface AddressFiles {
  /** Folder that holds lib/, relative to the app, e.g. "src/" or "". */
  src: string;
  /** Name of the variable with the backend's address, with the framework's public prefix. */
  key?: string;
  /** How code reads that variable. */
  env: string;
  /** Where the address is kept, when that is not the helper itself. `before` is the text in front of it. */
  address?: { file: string; before: string };
  /** The files the development server reads variables from. The first one that has the variable wins. */
  envFiles?: readonly string[];
}

export interface ClientFiles extends AddressFiles {
  /** Import line the helper needs to read that variable. */
  imports?: string;
  /** The variable can only be read while a function runs. */
  perCall?: boolean;
  /** Changes to other files, such as settings. */
  settings?: Operation[];
  /** The page that makes the sample call. */
  page(helper: string): Promise<{ path: string; content: string }[]>;
}

const NODE_ENV_FILES = ['.env.development.local', '.env.local', '.env.development', '.env'] as const;
const at = (ctx: AppContext, path: string): string => join(ctx.appDir, ...path.split('/'));
const addressIn = (files: AddressFiles, helper: string): { file: string; before: string } =>
  files.address ?? { file: `${files.src}lib/${helper}.ts`, before: `${files.env} ?? '` };

/** The address joinends wrote into a file, or what the user made of it. */
async function writtenAddress(ctx: AppContext, { file, before }: { file: string; before: string }) {
  const source = (await ctx.read(at(ctx, file))) ?? '';
  const start = source.indexOf(before);
  return start < 0 ? undefined : source.slice(start + before.length).split("'")[0];
}

/** The address a connected frontend calls during development: its variable first, then the default in its code. */
export async function clientAddress(ctx: AppContext, files: AddressFiles): Promise<ClientAddress | null> {
  const { key, envFiles = NODE_ENV_FILES } = files;
  for (const helper of ['backend', 'api']) {
    const place = addressIn(files, helper);
    const written = await writtenAddress(ctx, place);
    if (written === undefined) continue;
    if (key === undefined) return { url: written, from: place.file };
    const value = async (file: string) => parseEnv((await ctx.read(at(ctx, file))) ?? '')[key];
    const example = await value('.env.example');
    const rest = { key, ...(example === undefined ? {} : { example }) };
    const shell = process.env[key];
    if (shell !== undefined) return { url: shell, from: 'your shell', ...rest };
    for (const file of envFiles) {
      const url = await value(file);
      if (url !== undefined) return { url, from: file, ...rest };
    }
    return { url: written, from: place.file, ...rest };
  }
  return null;
}

/** Gives a frontend a helper that calls the backend, and a page that shows it works. */
export async function connectClient(ctx: AppContext, apiUrl: string, files: ClientFiles): Promise<Operation[]> {
  const theirs = await ctx.read(at(ctx, `${files.src}lib/api.ts`));
  const helper = theirs === null || theirs.includes(`API_URL = ${files.env}`) ? 'api' : 'backend'; // keep clear of the user's own api.ts
  const file = `${files.src}lib/${helper}.ts`;
  const address = addressIn(files, helper);
  const current = await writtenAddress(ctx, address);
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
      path: at(ctx, file),
      content: await renderTemplate('connect/api.ts.ejs', {
        imports: files.imports ?? '',
        perCall: files.perCall ?? false,
        value: files.address ? files.env : `${files.env} ?? '${apiUrl}'`,
      }),
      ifExists: 'skip',
    },
    ...(await files.page(helper)).map(
      (p): Operation => ({ kind: 'write', path: at(ctx, p.path), content: p.content, ifExists: 'skip' }),
    ),
    ...(files.settings ?? []),
    ...(files.key
      ? [
          {
            kind: 'env' as const,
            path: at(ctx, '.env.example'),
            heading: 'Backend',
            replaceExisting: false,
            entries: [{ key: files.key, placeholder: apiUrl }],
          },
        ]
      : []),
    {
      kind: 'note',
      level: 'info',
      text: `To check that ${ctx.app.id} reaches the backend, run "joinends verify". To see it in a browser, run "joinends dev" and open http://localhost:${ctx.app.port}/connection-check`,
    },
  ];
}
