import { resolve } from 'node:path';
import { UsageError } from '../../core/errors.js';
import { loadManifest } from '../../core/manifest/store.js';
import { describePreset, loadPreset, presetFrom, presetNames, removePreset, savePreset } from '../presets.js';
import { registry } from '../registry.js';
import type { Ui } from '../ui.js';

const cwdOf = (ui: Ui): string => resolve(ui.options.cwd ?? process.cwd());

export async function presetSave(ui: Ui, name: string, opts: { force?: boolean }): Promise<void> {
  const { root, manifest } = await loadManifest(cwdOf(ui));
  const preset = await presetFrom(root, manifest, registry);
  if ((await presetNames()).includes(name) && !opts.force && !ui.options.dryRun) {
    if (!ui.interactive)
      throw new UsageError(`There is already a preset called "${name}".`, 'Pass --force to replace it.');
    if (!(await ui.confirm(`Replace the preset "${name}"?`, false))) return ui.line('Nothing was changed.');
  }
  ui.line(`${name}: ${describePreset(preset, registry)}`);
  if (ui.options.dryRun) return ui.line('Dry run: nothing was saved.');
  const file = await savePreset(name, preset);
  ui.line(`Saved in ${file}`);
  ui.line(`Use it with "joinends init <project name> --preset ${name}".`);
  ui.result(true, [], { name, file, preset });
}

export async function presetList(ui: Ui): Promise<void> {
  const names = await presetNames();
  if (names.length === 0) ui.line('No presets saved yet. In a project, run "joinends preset save <name>".');
  for (const name of names) {
    // One damaged file must not hide the others.
    const text = await loadPreset(name, cwdOf(ui)).then(
      (p) => describePreset(p, registry),
      () => 'cannot be read',
    );
    ui.line(`  ${name}: ${text}`);
  }
  ui.result(true, [], { presets: names });
}

export async function presetShow(ui: Ui, name: string): Promise<void> {
  process.stdout.write(`${JSON.stringify(await loadPreset(name, cwdOf(ui)), null, 2)}\n`);
}

export async function presetRemove(ui: Ui, name: string): Promise<void> {
  if (!(await presetNames()).includes(name))
    throw new UsageError(`There is no preset called "${name}".`, 'See them with "joinends preset list".');
  if (ui.options.dryRun) return ui.line(`Dry run: would remove the preset "${name}".`);
  await removePreset(name);
  ui.line(`Removed the preset "${name}". Projects made with it are not affected.`);
  ui.result(true, [], { name });
}
