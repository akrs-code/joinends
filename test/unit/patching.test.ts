import { describe, expect, it } from 'vitest';
import { mergeEnv } from '../../src/core/env/merge.js';
import { insertAtAnchor, replaceManagedBlock } from '../../src/core/patch/anchor.js';
import { normalizeText, restoreText } from '../../src/core/text.js';
import { nestModulePatcher } from '../../src/patchers/ts-morph.js';

const env = (source: string, replaceExisting = false) =>
  mergeEnv(
    source,
    [
      { key: 'DB_CONNECTION', placeholder: 'pgsql' },
      { key: 'DB_HOST', placeholder: 'localhost' },
    ],
    { heading: 'PostgreSQL', replaceExisting },
  );

describe('mergeEnv', () => {
  it('adds new keys once', () => {
    const first = env('APP=1\n');
    expect(first.content).toBe('APP=1\n\n# PostgreSQL\nDB_CONNECTION=pgsql\nDB_HOST=localhost\n');
    expect(env(first.content).content).toBe(first.content);
  });
  it('keeps and reports existing keys, even commented-out ones', () => {
    const source = 'DB_CONNECTION=sqlite\n# DB_HOST=127.0.0.1\n';
    const result = env(source);
    expect(result.content).toBe(source);
    expect(result.kept.map((k) => [k.key, k.commentedOut])).toEqual([
      ['DB_CONNECTION', false],
      ['DB_HOST', true],
    ]);
  });
  it('changes them in place only when told to', () =>
    expect(env('DB_CONNECTION=sqlite\n# DB_HOST=127.0.0.1\n', true).content).toBe(
      'DB_CONNECTION=pgsql\nDB_HOST=localhost\n',
    ));
});

describe('anchors', () => {
  const source = '<?php\n\n    // Keep this. joinends:routes\n';
  it('inserts above the anchor with its indent, once', () => {
    const first = insertAtAnchor(source, 'joinends:routes', 'Route::x();');
    if (first.status !== 'changed') throw new Error(first.status);
    expect(first.content).toBe('<?php\n\n    Route::x();\n    // Keep this. joinends:routes\n');
    expect(insertAtAnchor(first.content, 'joinends:routes', 'Route::x();').status).toBe('already-applied');
  });
  it('gives a manual step when the anchor is gone', () =>
    expect(insertAtAnchor('<?php\n', 'joinends:routes', 'Route::x();')).toMatchObject({
      status: 'cannot-apply',
      manualStep: expect.stringContaining('Route::x();'),
    }));
  it('only touches text between the managed markers', () => {
    const made = replaceManagedBlock('# Mine\n', 'one', { addIfMissing: true });
    if (made.status !== 'changed') throw new Error(made.status);
    const next = replaceManagedBlock(`${made.content}\nMy notes\n`, 'two', { addIfMissing: false });
    expect(next).toMatchObject({
      status: 'changed',
      content: '# Mine\n\n<!-- joinends:start -->\ntwo\n<!-- joinends:end -->\n\nMy notes\n',
    });
    expect(replaceManagedBlock('# Mine\n', 'two', { addIfMissing: false }).status).toBe('cannot-apply');
  });
});

describe('line endings', () => {
  it.each(['a\r\nb\r\n', 'a\nb\n', '\uFEFFa\r\nb\r\n'])('round-trips %j', (raw) => {
    const { text, style } = normalizeText(raw);
    expect(text).toBe('a\nb\n');
    expect(restoreText(text, style)).toBe(raw);
  });
});

describe('nestModulePatcher', () => {
  const edit = {
    array: 'imports' as const,
    expression: 'DbModule',
    imports: [{ name: 'DbModule', from: './db.module.js' }],
  };
  const module = (options: string) =>
    `import { Module } from '@nestjs/common';\n\n@Module(${options})\nexport class AppModule {}\n`;
  const patch = async (source: string) => {
    const result = await nestModulePatcher.apply(source, edit);
    return result.status === 'changed' ? result.content : result.status;
  };
  it.each([
    '{\n  imports: [],\n}',
    '{\n  imports: [A, B],\n}',
    '{\n  imports: [\n    A,\n  ],\n}',
    '{\n  providers: [A],\n}',
    '{}',
    '',
  ])('handles @Module(%j) and is idempotent', async (options) => {
    const once = await patch(module(options));
    expect(once).toContain("import { DbModule } from './db.module.js';");
    expect(once.match(/DbModule/g)).toHaveLength(2);
    expect(await patch(once)).toBe('already-applied');
  });
  it('writes a missing array in the usual style', async () =>
    expect(await patch(module('{\n  providers: [A],\n}'))).toContain('  providers: [A],\n  imports: [DbModule],\n}'));
  it('refuses what it cannot edit safely', async () => {
    expect(await patch(module('{ imports: shared }'))).toBe('cannot-apply');
    expect(await patch(module('options'))).toBe('cannot-apply');
    expect(await patch('export const x = 1;\n')).toBe('cannot-apply');
  });
});
