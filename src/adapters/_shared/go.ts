import { join } from 'node:path';
import type { AppContext, PackageRequest, PlanContext, RuntimeRequirement } from '../../core/contracts/adapter.js';
import type { Operation, RunOperation } from '../../core/contracts/operations.js';

export function goRequirements(): RuntimeRequirement[] {
  return [
    {
      bin: 'go',
      versionArgs: ['version'],
      parseVersion: (out) => /go(\d+\.\d+(?:\.\d+)?)/.exec(out)?.[1] ?? null,
      // Go 1.21 and later download a newer version by themselves when a package needs one.
      range: '>=1.24',
      installHint: {
        win32: { text: 'winget install GoLang.Go', url: 'https://go.dev/doc/install' },
        darwin: { text: 'brew install go', url: 'https://go.dev/doc/install' },
        linux: { text: 'Download Go from go.dev', url: 'https://go.dev/doc/install' },
      },
    },
  ];
}

const FILES = ['go.mod', 'go.sum'];
export const goFiles = (ctx: AppContext): string[] => FILES.map((f) => join(ctx.appDir, f));

export const moduleIn = (goMod: string | null): string | undefined => /^module\s+(\S+)/m.exec(goMod ?? '')?.[1];
/** The path that imports of the app's own packages start with. */
export const goModule = async (ctx: AppContext): Promise<string> =>
  moduleIn(await ctx.read(join(ctx.appDir, 'go.mod'))) ?? `example.com/${ctx.app.id}`;

export async function goPackages(ctx: PlanContext, dir: string): Promise<Set<string>> {
  const text = (await ctx.read(join(dir, 'go.mod'))) ?? '';
  return new Set([...text.matchAll(/^(?:require )?\s*([\w.-]+\.[\w./-]+) v\S+/gm)].map((m) => m[1] ?? ''));
}

export async function addGoPackages(ctx: AppContext, req: PackageRequest): Promise<Operation[]> {
  const present = await goPackages(ctx, ctx.appDir);
  const missing = [...req.runtime, ...req.dev].filter((s) => !present.has(s.replace(/@.*$/, '')));
  return missing.length === 0
    ? []
    : [{ kind: 'run', bin: 'go', args: ['get', ...missing], cwd: ctx.appDir, touches: goFiles(ctx), installs: true }];
}

/** Brings go.mod in line with the imports in the code, so it runs after files were written. */
export const goTidy = (ctx: AppContext): RunOperation => ({
  kind: 'run',
  bin: 'go',
  args: ['mod', 'tidy'],
  cwd: ctx.appDir,
  touches: goFiles(ctx),
  installs: true,
});

export async function goDependencies(ctx: AppContext): Promise<{ installed: boolean; install: string }> {
  return { installed: await ctx.exists(join(ctx.appDir, 'go.sum')), install: 'go mod tidy' };
}
