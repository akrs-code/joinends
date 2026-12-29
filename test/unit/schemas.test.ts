import { describe, expect, it } from 'vitest';
import { type GeneratorStrategy, resolveStrategies } from '../../src/core/contracts/generator.js';
import { ManifestSchema } from '../../src/core/contracts/manifest.js';
import { RecipeSchema } from '../../src/core/contracts/recipe.js';

const api = { id: 'api', path: 'api', ecosystem: 'js', framework: 'nestjs', role: 'api', packageManager: 'pnpm' };
const billing = {
  id: 'billing',
  path: 'billing',
  ecosystem: 'php',
  framework: 'laravel',
  role: 'api',
  packageManager: 'composer',
};
const manifest = (apps: unknown[], layout: unknown = { repo: 'separate' }) =>
  ManifestSchema.safeParse({ manifestVersion: 1, name: 'shop', layout, apps }).success;

describe('manifest', () => {
  it('accepts a mixed-language project', () => expect(manifest([api, billing])).toBe(true));
  it('rejects a package manager from another ecosystem', () =>
    expect(manifest([{ ...billing, packageManager: 'pnpm' }])).toBe(false));
  it('rejects turbo when an app is not JS', () =>
    expect(manifest([api, billing], { repo: 'monorepo', orchestrator: 'turbo' })).toBe(false));
  it('rejects paths that differ only in case', () => expect(manifest([api, { ...billing, path: 'API' }])).toBe(false));
  it.each(['../x', 'C:/x', 'a\\b', '/x', 'a//b', 'a/../b', 'a\nb'])('rejects the path %s', (path) =>
    expect(manifest([{ ...api, path }])).toBe(false),
  );
  it.each(['../../outside', '/tmp/x', 'C:/x', 'src/../../x', 'src\\modules'])('rejects the modules folder %s', (dir) =>
    expect(manifest([{ ...api, structure: 'modular', modulesDir: dir }])).toBe(false),
  );
  it.each(['src/modules', 'app/Modules', 'modules'])('accepts the modules folder %s', (dir) =>
    expect(manifest([{ ...api, structure: 'modular', modulesDir: dir }])).toBe(true),
  );
});

describe('recipe', () => {
  it('never lets a secret become a client variable', () => {
    const recipe = (env: unknown) =>
      RecipeSchema.safeParse({
        id: 'x',
        version: '1',
        kind: 'integration',
        title: 'X',
        implementations: [
          {
            id: 'x',
            target: { ecosystem: 'js' },
            env: [env],
            docsUrl: 'https://example.com',
            verifiedOn: '2026-12-25',
          },
        ],
      }).success;
    expect(recipe({ key: 'A', secret: true })).toBe(true);
    expect(recipe({ key: 'A', secret: true, exposure: 'client' })).toBe(false);
  });
});

describe('resolveStrategies', () => {
  const strategy = (tier: number, covers: string[], id: string) =>
    ({ id, tier, covers, supports: async () => true, plan: async () => [] }) as unknown as GeneratorStrategy;
  const resolve = async (all: GeneratorStrategy[]) => {
    const { chain, uncovered } = await resolveStrategies(all, {} as never, {} as never);
    return [chain.map((c) => c.id), uncovered];
  };
  it('uses only the native tool when it does both jobs', async () =>
    expect(await resolve([strategy(2, ['register'], 'patch'), strategy(1, ['files', 'register'], 'native')])).toEqual([
      ['native'],
      [],
    ]));
  it('follows a native tool that only creates files with a patch', async () =>
    expect(await resolve([strategy(3, ['register'], 'anchor'), strategy(1, ['files'], 'native')])).toEqual([
      ['native', 'anchor'],
      [],
    ]));
  it('creates files before registering them, whatever the tiers', async () =>
    expect(await resolve([strategy(2, ['register'], 'patch'), strategy(3, ['files'], 'template')])).toEqual([
      ['template', 'patch'],
      [],
    ]));
});
