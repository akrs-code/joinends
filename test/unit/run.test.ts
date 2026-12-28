import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runPlan } from '../../src/cli/run.js';
import { Ui } from '../../src/cli/ui.js';
import type { Operation } from '../../src/core/contracts/operations.js';
import { Journal } from '../../src/core/executor/journal.js';

let base: string;
let root: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'joinends run '));
  root = join(base, 'project');
  process.env['JOINENDS_STATE_DIR'] = join(base, 'state');
  await mkdir(root);
  await writeFile(join(root, 'a.txt'), 'original');
  for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, 'write').mockReturnValue(true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(base, { recursive: true, force: true });
});

/** Replaces a.txt, then fails if asked to. */
const run = (command: string, content: string, fails = false) => {
  const operations: Operation[] = [
    { kind: 'write', path: join(root, 'a.txt'), content, ifExists: 'replace' },
    ...(fails
      ? [{ kind: 'run' as const, bin: process.execPath, args: ['-e', 'process.exit(1)'], cwd: root, touches: [] }]
      : []),
  ];
  const ui = new Ui({ yes: true, onFailure: 'keep' });
  return runPlan(ui, { root, command, groups: [{ id: 'g', title: 'g', plan: async () => operations }] });
};
const rollback = async () => {
  await (await Journal.open(root))?.undo();
  return (await readFile(join(root, 'a.txt'), 'utf8')).trim();
};

describe('running a command again', () => {
  it('goes back to before the first try when that one failed', async () => {
    await expect(run('add x', 'half', true)).rejects.toThrow('exit code 1');
    await expect(run('add x', 'half again', true)).rejects.toThrow('exit code 1');
    await run('add x', 'finished');
    expect((await readFile(join(root, 'a.txt'), 'utf8')).trim()).toBe('finished');
    expect(await rollback()).toBe('original');
  });
  it('undoes only the last run when the one before it finished', async () => {
    await run('add x', 'first');
    await run('add x', 'second');
    expect(await rollback()).toBe('first');
  });
  it('undoes only the last command after a different one failed', async () => {
    await expect(run('add x', 'half', true)).rejects.toThrow('exit code 1');
    await run('add y', 'other');
    expect(await rollback()).toBe('half');
  });
});
