import { join } from 'node:path';
import type { AppContext, PlanContext } from './contracts/adapter.js';
import type { App, Manifest } from './contracts/manifest.js';
import { pathType, readText } from './executor/files.js';

export const planContext = (root: string, manifest: Manifest): PlanContext => ({
  root,
  manifest,
  read: readText,
  exists: async (path) => (await pathType(path)) !== 'missing',
});

export const appContext = (ctx: PlanContext, app: App): AppContext => ({
  ...ctx,
  app,
  appDir: join(ctx.root, ...app.path.split('/')),
});
