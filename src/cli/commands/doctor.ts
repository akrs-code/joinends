import { readFile } from 'node:fs/promises';
import type { RuntimeRequirement } from '../../core/contracts/adapter.js';
import { managerFor, type PackageManager } from '../../core/contracts/manifest.js';
import { UserError } from '../../core/errors.js';
import { probe } from '../../core/executor/process.js';
import { loadManifest } from '../../core/manifest/store.js';
import { checkRequirements } from '../../core/preflight/check.js';
import { registry } from '../registry.js';
import type { Ui } from '../ui.js';

async function wslWarnings(cwd: string): Promise<string[]> {
  if (process.platform !== 'linux') return [];
  const kernel = await readFile('/proc/version', 'utf8').catch(() => '');
  if (!/microsoft/i.test(kernel)) return [];
  const warnings: string[] = [];
  if (cwd.startsWith('/mnt/'))
    warnings.push('This folder is on the Windows disk, which is slow from WSL. Prefer a folder under your Linux home.');
  if (process.execPath.startsWith('/mnt/'))
    warnings.push('WSL is running the Windows version of Node.js. Install Node.js inside WSL.');
  return warnings;
}

export async function doctor(ui: Ui, opts: { for?: string; pm?: PackageManager }): Promise<void> {
  const cwd = ui.options.cwd ?? process.cwd();
  const found = opts.for ? null : await loadManifest(cwd).catch(() => null);
  const targets: { id: string; pm: PackageManager }[] = found
    ? found.manifest.apps.map((a) => ({ id: a.framework, pm: a.packageManager }))
    : (opts.for?.split(',').map((s) => s.trim()) ?? [...registry.adapters.keys()]).map((id) => ({
        id,
        pm: managerFor(registry.adapter(id).ecosystem, opts.pm ?? 'npm'),
      }));
  const requirements: RuntimeRequirement[] = targets.flatMap((t) => registry.adapter(t.id).requirements(t.pm));
  ui.line(`Checking tools for ${[...new Set(targets.map((t) => registry.adapter(t.id).displayName))].join(', ')}`);
  const results = await checkRequirements(requirements, probe, process.platform);
  ui.checks(results);
  const warnings = await wslWarnings(cwd);
  for (const w of warnings) ui.line(`  ! ${w}`);
  const ok = results.every((r) => r.ok);
  ui.result(
    ok,
    warnings.map((text) => ({ level: 'warn' as const, text })),
    { checks: results },
  );
  if (!ok) throw new UserError('Some tools are missing or too old.');
}
