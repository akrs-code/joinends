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

describe('the undo data of the command before', () => {
  const start = (command: string, onFailure: 'keep' | 'rollback', ...operations: Operation[]) =>
    runPlan(new Ui({ yes: true, onFailure }), {
      root,
      command,
      groups: [{ id: 'g', title: 'g', plan: async () => operations }],
    });
  const node = (code: string, touches: string[] = []): Operation => ({
    kind: 'run',
    bin: process.execPath,
    args: ['-e', code],
    cwd: root,
    touches,
  });

  it('stays when a command has nothing to do', async () => {
    await run('add x', 'first');
    await start('add y', 'keep');
    expect(await rollback()).toBe('original');
  });
  it('stays when a program ran but changed nothing', async () => {
    await run('add x', 'first');
    await start('add y', 'keep', node('', [root]));
    expect(await rollback()).toBe('original');
  });
  it('stays when a command fails before it changes anything', async () => {
    await run('add x', 'first');
    await expect(start('add y', 'keep', node('process.exit(1)', [root]))).rejects.toThrow('exit code 1');
    expect(await rollback()).toBe('original');
  });
  it('stays when a failed command is undone', async () => {
    await run('add x', 'first');
    const write: Operation = { kind: 'write', path: join(root, 'b'), content: 'b', ifExists: 'fail' };
    await expect(start('add y', 'rollback', write, node('process.exit(1)'))).rejects.toThrow('exit code 1');
    expect(await rollback()).toBe('original');
  });
  it('stays when a command was killed before it changed anything', async () => {
    await run('add x', 'first');
    await Journal.start(root, 'add y');
    expect(await rollback()).toBe('original');
  });
  it('goes once a command only made an empty folder', async () => {
    await run('add x', 'first');
    await start('add y', 'keep', node(`require('fs').mkdirSync('new')`, [join(root, 'new')]));
    expect(await rollback()).toBe('first');
  });
});
