import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Operation, OperationGroup } from '../../src/core/contracts/operations.js';
import { Executor } from '../../src/core/executor/executor.js';
import { listFiles, toPosix } from '../../src/core/executor/files.js';
import { Journal } from '../../src/core/executor/journal.js';
import { findOnPath, runProcess } from '../../src/core/executor/process.js';

let base: string;
let root: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'joinends test ')); // the space is deliberate
  root = join(base, 'project');
  process.env['JOINENDS_STATE_DIR'] = join(base, 'state');
});
afterEach(() => rm(base, { recursive: true, force: true }));

const group = (id: string, ...operations: Operation[]): OperationGroup => ({
  id,
  title: id,
  plan: async () => operations,
});
const node = (code: string, touches: string[], extra: object = {}): Operation => ({
  kind: 'run',
  bin: process.execPath,
  args: ['-e', code],
  cwd: root,
  touches,
  ...extra,
});
const executor = (dryRun = false) =>
  new Executor({ root, dryRun, install: true, reporter: { group: () => {}, start: () => {}, step: () => {} } });
const tree = async () => (await listFiles(root)).map((f) => toPosix(f.slice(root.length + 1))).sort();
const file = (name: string) => readFile(join(root, name), 'utf8');

describe('executor and undo', () => {
  it('removes everything a new project created, including heavy folders', async () => {
    const journal = await Journal.start(root, 'test');
    await executor().run(
      [
        group(
          'a',
          node(
            `const fs=require('fs');fs.mkdirSync('app/node_modules/x',{recursive:true});fs.writeFileSync('app/node_modules/x/i.js','1');fs.writeFileSync('app/main.js','1')`,
            [join(root, 'app')],
          ),
        ),
        group('b', { kind: 'write', path: join(root, 'docs', 'a.md'), content: 'x', ifExists: 'fail' }),
      ],
      journal,
    );
    expect(await tree()).toEqual(['app/main.js', 'docs/a.md']);
    await journal.undo();
    expect((await readdir(base)).sort()).toEqual(['state']);
  });

  it('restores changed and deleted files', async () => {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'a.ts'), 'old');
    await writeFile(join(root, 'src', 'b.ts'), 'keep');
    const journal = await Journal.start(root, 'test');
    const code = `const fs=require('fs');fs.writeFileSync('src/a.ts','new');fs.rmSync('src/b.ts');fs.mkdirSync('src/n');fs.writeFileSync('src/n/c.ts','c')`;
    await executor().run([group('a', node(code, [join(root, 'src')]))], journal);
    expect(await tree()).toEqual(['src/a.ts', 'src/n/c.ts']);
    await journal.undo();
    expect(await tree()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(await file('src/a.ts')).toBe('old');
    expect(await readdir(join(root, 'src'))).toEqual(['a.ts', 'b.ts']);
  });

  it('leaves files alone that the user edited afterwards', async () => {
    const journal = await Journal.start(root, 'test');
    await executor().run(
      [
        group(
          'a',
          node(
            `const fs=require('fs');fs.mkdirSync('app');fs.writeFileSync('app/a','1');fs.writeFileSync('app/b','1')`,
            [join(root, 'app')],
          ),
        ),
      ],
      journal,
    );
    await writeFile(join(root, 'app', 'a'), 'mine');
    await writeFile(join(root, 'app', 'new'), 'mine too');
    const report = await journal.undo();
    expect(await tree()).toEqual(['app/a', 'app/new']);
    expect(report.leftAlone).toHaveLength(2);
  });

  it('saves copies first when the command was killed, because edits may be among the changes', async () => {
    await mkdir(join(root, 'app'), { recursive: true });
    await writeFile(join(root, 'app', 'a'), 'old');
    const journal = await Journal.start(root, 'test');
    // Never ends, like a command that was killed: the journal does not know what it wrote.
    void journal.track('a', [join(root, 'app')], () => new Promise(() => undefined));
    await vi.waitFor(async () => expect((await Journal.open(root))?.data.entries).toHaveLength(1));
    await writeFile(join(root, 'app', 'a'), 'my edit');
    await writeFile(join(root, 'app', 'mine'), 'my file');

    const reopened = await Journal.open(root);
    const report = await reopened?.undo();
    await reopened?.discard();
    expect(await tree()).toEqual(['app/a']);
    expect(await file('app/a')).toBe('old');
    const saved = report?.savedCopies ?? '';
    expect(await readFile(join(saved, 'app', 'a'), 'utf8')).toBe('my edit');
    expect(await readFile(join(saved, 'app', 'mine'), 'utf8')).toBe('my file');
  });

  describe('with a git repository in a folder it made', () => {
    const git = (code = '') =>
      `const fs=require('fs');fs.mkdirSync('app/.git/refs/heads',{recursive:true});fs.writeFileSync('app/.git/HEAD','ref');${code}`;
    const init = async (code: string) => {
      const journal = await Journal.start(root, 'init');
      await executor().run([group('a', node(code, [join(root, 'app')]))], journal);
      return journal;
    };
    const commit = async () => {
      await mkdir(join(root, 'app', '.git', 'refs', 'heads'), { recursive: true });
      await writeFile(join(root, 'app', '.git', 'HEAD'), 'ref');
      await writeFile(join(root, 'app', '.git', 'refs', 'heads', 'main'), 'commit');
    };
    const kept = async () => (await readdir(join(root, 'app', '.git')).catch(() => [])).sort();

    it('keeps one that the user made', async () => {
      const journal = await init(`const fs=require('fs');fs.mkdirSync('app');fs.writeFileSync('app/a','1')`);
      await commit();
      const report = await journal.undo();
      expect(await kept()).toEqual(['HEAD', 'refs']);
      expect(await readdir(join(root, 'app'))).toEqual(['.git']);
      expect(report.leftAlone).toEqual([join(root, 'app', '.git')]);
    });
    it('keeps all of one that the command made and the user committed to', async () => {
      const journal = await init(git());
      await commit();
      await journal.undo();
      expect(await kept()).toEqual(['HEAD', 'refs']);
    });
    it('keeps all of one that the command made as a step of its own', async () => {
      const journal = await Journal.start(root, 'init');
      await executor().run([group('a', node(git(), [join(root, 'app', '.git')]))], journal);
      await commit();
      await journal.undo();
      expect(await kept()).toEqual(['HEAD', 'refs']);
    });
    it('removes one that the command made and nobody changed', async () => {
      const journal = await init(git());
      const report = await journal.undo();
      expect(await readdir(base)).toEqual(['state']);
      expect(report.leftAlone).toEqual([]);
    });
    it('keeps only one with commits when the command was killed', async () => {
      for (const committed of [true, false]) {
        await rm(root, { recursive: true, force: true });
        const journal = await Journal.start(root, 'init');
        void journal.track('a', [join(root, 'app')], () => new Promise(() => undefined));
        await vi.waitFor(async () => expect((await Journal.open(root))?.data.entries).toHaveLength(1));
        await commit();
        if (!committed) await rm(join(root, 'app', '.git', 'refs', 'heads', 'main'));
        await (await Journal.open(root))?.undo();
        expect(await kept()).toEqual(committed ? ['HEAD', 'refs'] : []);
      }
    });
  });

  describe('with a dist or vendor folder in a folder it made', () => {
    const make = `const fs=require('fs');for(const d of ['app/vendor/lib','app/node_modules/x'])fs.mkdirSync(d,{recursive:true});fs.writeFileSync('app/vendor/lib/a','1');fs.writeFileSync('app/node_modules/x/i','1');`;
    const finished = async (...groups: OperationGroup[]) => {
      const journal = await Journal.start(root, 'init');
      await executor().run([group('a', node(make, [join(root, 'app')])), ...groups], journal);
      await journal.setStatus('done');
      return (await Journal.open(root)) as Journal;
    };
    const put = async (name: string) => {
      await mkdir(join(root, name, '..'), { recursive: true });
      await writeFile(join(root, name), 'mine');
    };

    it('removes packages nobody changed, also when a later step added more', async () => {
      const more = node(`require('fs').writeFileSync('app/vendor/lib/b','2')`, []);
      const report = await (await finished(group('b', more))).undo();
      expect(await readdir(base)).toEqual(['state']);
      expect(report.leftAlone).toEqual([]);
    });
    it('keeps and names one the user made', async () => {
      const journal = await finished();
      await put('app/dist/page.html');
      const report = await journal.undo();
      expect(await file('app/dist/page.html')).toBe('mine');
      expect(report.leftAlone).toEqual([join(root, 'app', 'dist')]);
    });
    it('keeps a file the user added or changed between packages', async () => {
      for (const name of ['app/vendor/mine', 'app/vendor/lib/a']) {
        await rm(root, { recursive: true, force: true });
        const journal = await finished();
        await put(name);
        const report = await journal.undo();
        expect(await file(name)).toBe('mine');
        expect(report.leftAlone).toEqual([join(root, 'app', 'vendor')]);
      }
    });
    it('keeps a file the user added between a failed try and the next one', async () => {
      const journal = await finished();
      await put('app/vendor/mine');
      await journal.setStatus('running');
      await journal.setStatus('done');
      await journal.undo();
      expect(await file('app/vendor/mine')).toBe('mine');
    });
    it('does not keep an empty one', async () => {
      const journal = await finished();
      await mkdir(join(root, 'app', 'dist'));
      await journal.undo();
      expect(await readdir(base)).toEqual(['state']);
    });
  });

  it('undoes only the failed group, then finishes without repeating completed ones', async () => {
    const journal = await Journal.start(root, 'test');
    const first = group('first', node(`require('fs').appendFileSync('count','x')`, [join(root, 'count')]));
    const bad = group(
      'second',
      { kind: 'write', path: join(root, 'half'), content: '1', ifExists: 'fail' },
      node('process.exit(3)', []),
    );
    await expect(executor().run([first, bad], journal)).rejects.toThrow('exit code 3');
    const reopened = await Journal.open(root);
    if (!reopened) throw new Error('no journal');
    await reopened.undo('second');
    expect(await tree()).toEqual(['count']);
    const good = group('second', { kind: 'write', path: join(root, 'half'), content: '2', ifExists: 'fail' });
    await executor().run([first, good], reopened);
    expect(await file('count')).toBe('x');
    expect(await file('half')).toBe('2');
  });

  it('fails when a tool reports success without creating its file', async () => {
    const journal = await Journal.start(root, 'test');
    await expect(
      executor().run([group('a', node('', [], { creates: [join(root, 'nope')] }))], journal),
    ).rejects.toThrow('did not create nope');
  });

  it('explains a missing program', async () => {
    const journal = await Journal.start(root, 'test');
    await expect(
      executor().run(
        [group('a', { kind: 'run', bin: 'joinends-no-such-tool', args: [], cwd: root, touches: [] })],
        journal,
      ),
    ).rejects.toThrow('was not found');
  });

  it('looks programs up on the PATH with Windows extensions', async () => {
    await mkdir(root);
    await writeFile(join(root, 'tool.cmd'), '');
    await mkdir(join(root, 'folder'));
    const look = (bin: string) => findOnPath(bin, `${join(base, 'nowhere')}${delimiter}${root}`, '.EXE;.CMD');
    const tool = join(root, 'tool.cmd');
    expect([await look('tool'), await look('tool.cmd'), await look('folder'), await look('other')]).toEqual([
      tool,
      tool,
      null,
      null,
    ]);
  });

  it('skips scripts Windows cannot start, and folders that depend on where you are', async () => {
    await mkdir(root);
    await writeFile(join(root, 'npm'), '#!/bin/sh');
    expect(await findOnPath('npm', root, '.EXE;.CMD')).toBe(null);
    await writeFile(join(root, 'npm.cmd'), '');
    expect(await findOnPath('npm', root, '.EXE;.CMD')).toBe(join(root, 'npm.cmd'));
    expect(await findOnPath('package', `.${delimiter}src`, '.JSON')).toBe(null);
  });

  // Windows looks in the current folder first, unless told not to.
  it('never runs a program from the project instead of the real one', { timeout: 30_000 }, async () => {
    await mkdir(root);
    for (const name of ['npm.cmd', 'npm.bat', 'node.cmd']) await writeFile(join(root, name), '@echo fake\r\n');
    delete process.env['NoDefaultCurrentDirectoryInExePath']; // some terminals set it
    const result = await runProcess('npm', ['--version'], { cwd: root });
    expect(result.output.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('writes nothing in a dry run', async () => {
    await executor(true).run(
      [
        group('a', node(`require('fs').writeFileSync('x','1')`, []), {
          kind: 'write',
          path: join(root, 'y'),
          content: '1',
          ifExists: 'fail',
        }),
      ],
      null,
    );
    expect(await readdir(base)).toEqual([]);
  });

  it('keeps Windows line endings when patching', async () => {
    await mkdir(root);
    await writeFile(join(root, 'f'), 'a\r\nb\r\n');
    const journal = await Journal.start(root, 'test');
    await executor().run(
      [
        group('a', {
          kind: 'patch',
          path: join(root, 'f'),
          label: 'x',
          apply: (c) => ({ status: 'changed', content: `${c}c\n` }),
        }),
      ],
      journal,
    );
    expect(await file('f')).toBe('a\r\nb\r\nc\r\n');
  });
});

// Making links needs extra rights on Windows.
describe.skipIf(process.platform === 'win32')('links', () => {
  const add = (path: string): Operation => ({
    kind: 'patch',
    path,
    label: 'add a line',
    apply: (c) => ({ status: 'changed', content: `${c}added\n` }),
  });
  const run = async (...operations: Operation[]) => {
    const journal = await Journal.start(root, 'test');
    const one = executor();
    await one.run([group('a', ...operations)], journal);
    return { journal, notes: one.notes };
  };
  beforeEach(async () => {
    await mkdir(root);
    await mkdir(join(base, 'outside'));
    await writeFile(join(base, 'outside', 'secret'), 'secret\n');
  });
  const secret = () => readFile(join(base, 'outside', 'secret'), 'utf8');

  it('changes the file a link points to, keeps the link, and undoes it', async () => {
    await writeFile(join(root, 'CLAUDE.md'), 'mine\n');
    await symlink('CLAUDE.md', join(root, 'AGENTS.md'));
    const { journal } = await run(add(join(root, 'AGENTS.md')));
    expect(await file('CLAUDE.md')).toBe('mine\nadded\n');
    expect((await lstat(join(root, 'AGENTS.md'))).isSymbolicLink()).toBe(true);
    await journal.undo();
    expect(await file('CLAUDE.md')).toBe('mine\n');
    expect((await lstat(join(root, 'AGENTS.md'))).isSymbolicLink()).toBe(true);
  });
  it('leaves a file outside the project alone and says so', async () => {
    await symlink(join(base, 'outside', 'secret'), join(root, 'a'));
    const { notes } = await run(add(join(root, 'a')));
    expect(await secret()).toBe('secret\n');
    expect(notes).toMatchObject([{ level: 'todo', text: expect.stringContaining('a: add a line') }]);
  });
  it('keeps an existing link to elsewhere when a file is optional', async () => {
    await symlink(join(base, 'outside', 'secret'), join(root, 'a'));
    await run({ kind: 'write', path: join(root, 'a'), content: 'x', ifExists: 'skip' });
    expect(await secret()).toBe('secret\n');
  });
  it.each<[string, (path: string) => Operation]>([
    ['writes', (path) => ({ kind: 'write', path, content: 'x', ifExists: 'replace' })],
    ['removes', (path) => ({ kind: 'remove', path, reason: 'x' })],
    ['links', (path) => ({ kind: 'link', path: `${path}2`, target: root })],
    ['runs', () => ({ ...node('', []), cwd: join(root, 'app') }) as Operation],
  ])('%s nothing through a linked folder', async (_name, operation) => {
    await symlink(join(base, 'outside'), join(root, 'app'));
    await expect(run(operation(join(root, 'app', 'secret')))).rejects.toThrow('outside the project');
    expect(await secret()).toBe('secret\n');
    expect(await readdir(join(base, 'outside'))).toEqual(['secret']);
  });
  it('does not write through a planted temporary file, and keeps the rights of a file', async () => {
    await writeFile(join(root, 'a'), 'a\n');
    await chmod(join(root, 'a'), 0o600);
    await symlink(join(base, 'outside', 'secret'), join(root, 'a.joinends-tmp'));
    await run(add(join(root, 'a')));
    expect(await secret()).toBe('secret\n');
    expect((await stat(join(root, 'a'))).mode & 0o777).toBe(0o600);
    expect((await readdir(root)).sort()).toEqual(['a', 'a.joinends-tmp']);
  });
  it('works in a project folder that is itself reached through a link', async () => {
    await symlink(root, join(base, 'short'));
    const target = join(base, 'short', 'new', 'file');
    const journal = await Journal.start(join(base, 'short'), 'test');
    const reporter = { group: () => {}, start: () => {}, step: () => {} };
    await new Executor({ root: join(base, 'short'), dryRun: false, install: true, reporter }).run(
      [group('a', { kind: 'write', path: target, content: 'x', ifExists: 'fail' })],
      journal,
    );
    expect(await file('new/file')).toBe('x');
  });
});
