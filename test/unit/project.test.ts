import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { kebab, pascal, plural, singular } from '../../src/adapters/_shared/names.js';
import { adapters } from '../../src/adapters/index.js';
import type { PlanContext } from '../../src/core/contracts/adapter.js';
import { managerFor } from '../../src/core/contracts/manifest.js';
import type { InstalledSkill } from '../../src/core/contracts/skills.js';
import { listFiles } from '../../src/core/executor/files.js';
import { packageRoot } from '../../src/core/package-root.js';
import { checkRequirements } from '../../src/core/preflight/check.js';
import { Registry } from '../../src/core/registry.js';
import { recipes } from '../../src/recipes/index.js';
import { planSkillUpdate } from '../../src/skills/plan.js';

const registry = new Registry(adapters, recipes);

it('keeps core free of imports from adapters, recipes, layouts, skills and the CLI', async () => {
  for (const file of await listFiles(join(packageRoot(), 'src', 'core'))) {
    expect(await readFile(file, 'utf8'), file).not.toMatch(
      /from '\.\.?\/.*(adapters|recipes|layouts|patchers|cli)\/|from '(\.\.\/)+skills\//,
    );
  }
});

describe('every adapter', () => {
  it.each(adapters.map((a) => [a.id, a] as const))('%s follows the contract', (_id, adapter) => {
    expect(adapter.sides.length).toBeGreaterThan(0);
    expect(Object.keys(adapter.testedWith).length).toBeGreaterThan(0);
    if (adapter.supportsModular) expect(adapter.modulesDir).toBeTruthy();
    for (const r of adapter.requirements(managerFor(adapter.ecosystem, 'pnpm'))) {
      expect(Object.keys(r.installHint).sort()).toEqual(['darwin', 'linux', 'win32']);
    }
  });
});

describe('every recipe', () => {
  it('points at templates that exist', async () => {
    const templates = new Set(
      (await listFiles(join(packageRoot(), 'templates'))).map((f) =>
        f.replaceAll('\\', '/').split('/templates/').at(-1),
      ),
    );
    for (const recipe of registry.recipes.values()) {
      for (const impl of recipe.implementations)
        for (const f of impl.files) expect(templates, `${impl.id}: ${f.template}`).toContain(f.template);
    }
  });
});

it('keeps a skill that older versions came with', async () => {
  const entry: InstalledSkill = {
    name: 'joinends-project',
    source: { kind: 'registry', name: 'joinends-project' },
    resolved: '0.8.1',
    scope: 'root',
    targets: ['agents'],
    mode: 'link',
  };
  const operations = await planSkillUpdate({} as PlanContext, entry, async () => true);
  expect(operations).toEqual([expect.objectContaining({ kind: 'note', text: expect.stringContaining('was kept') })]);
});

it('converts names', () => {
  expect([kebab('orderItems'), pascal('order-items'), singular('categories'), plural('order_item')]).toEqual([
    'order-items',
    'OrderItems',
    'category',
    'order-items',
  ]);
});

describe('checkRequirements', () => {
  const [php] = registry.adapter('laravel').requirements('composer');
  if (!php) throw new Error('no php requirement');
  const modules = (php.modules?.required ?? []).join('\n').toUpperCase();
  const check = async (version: string | null, mods = modules) =>
    (await checkRequirements([php], async (_b, args) => (args[0] === '-m' ? mods : version), 'win32'))[0];
  it('passes', async () => expect(await check('PHP 8.4.1 (cli)')).toMatchObject({ ok: true, found: '8.4.1' }));
  it('reports a missing program with a hint for this system', async () =>
    expect(await check(null)).toMatchObject({ ok: false, hint: php.installHint.win32 }));
  it('reports an old version', async () =>
    expect(await check('PHP 8.1.0 (cli)')).toMatchObject({ ok: false, problem: 'needs >=8.3' }));
  it('reports missing extensions', async () =>
    expect(await check('PHP 8.4.1 (cli)', 'pdo')).toMatchObject({
      ok: false,
      problem: expect.stringContaining('mbstring'),
    }));
});
