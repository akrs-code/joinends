import { join } from 'node:path';
import type { AppContext, DetectedApp, FrameworkAdapter, PlanContext } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';
import { detectJs, runScript } from './js.js';

export const VITE_PORT = 5173;
/** Unlike most tools, Vite lets .env.development win over .env.local. */
export const VITE_ENV_FILES = ['.env.development.local', '.env.development', '.env.local', '.env'] as const;

/** Without --strictPort, Vite silently moves to another port, which the backend would not accept. */
export const viteDev: FrameworkAdapter['dev'] = ({ app }) =>
  runScript(app.packageManager, 'dev', ['--port', String(app.port ?? VITE_PORT), '--strictPort']);

/** Writes a port other than Vite's own into its settings, above `line`. */
export function vitePort(ctx: AppContext, line: string): Operation[] {
  const { port } = ctx.app;
  if (port === undefined || port === VITE_PORT) return [];
  const setting = `server: { port: ${port}, strictPort: true },`;
  return [
    {
      kind: 'patch',
      path: join(ctx.appDir, 'vite.config.ts'),
      label: `use port ${port}`,
      apply(current) {
        if (current.includes(setting)) return { status: 'already-applied' };
        const at = current.split('\n').findIndex((l) => l.trim() === line);
        if (at < 0)
          return {
            status: 'cannot-apply',
            reason: 'vite.config.ts looks different than expected',
            manualStep: `Set server.port to ${port}.`,
          };
        const lines = current.split('\n');
        lines.splice(at, 0, `${/^\s*/.exec(lines[at] ?? '')?.[0] ?? ''}${setting}`);
        return { status: 'changed', content: lines.join('\n') };
      },
    },
  ];
}

/** Recognises an app that Vite builds and that lists `library`. */
export async function detectVite(
  ctx: PlanContext,
  dir: string,
  library: string,
  opts: { page: string; framework?: { title: string; major: string } },
): Promise<DetectedApp | null> {
  const found = await detectJs(
    ctx,
    dir,
    opts.framework
      ? { name: library, ...opts.framework, dev: true }
      : { name: 'vite', title: 'Vite', major: '8', dev: true },
  );
  const listed = found?.pkg.dependencies?.[library] ?? found?.pkg.devDependencies?.[library];
  if (!found || !listed || !(await ctx.exists(join(dir, ...opts.page.split('/'))))) return null;
  const config = (await ctx.read(join(dir, 'vite.config.ts'))) ?? (await ctx.read(join(dir, 'vite.config.js'))) ?? '';
  const port = /--port[ =](\d+)/.exec(found.pkg.scripts?.['dev'] ?? '')?.[1] ?? /\bport:\s*(\d+)/.exec(config)?.[1];
  return {
    packageManager: found.packageManager,
    role: 'web',
    port: port ? Number(port) : VITE_PORT,
    portFixed: false,
    warnings: found.warnings,
  };
}
