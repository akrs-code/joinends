import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { toPosix } from '../../src/core/executor/files.js';
import { Journal } from '../../src/core/executor/journal.js';

// Windows does not remove a folder that a terminal or program is in.
it('empties a folder that is in use when a command is undone', async () => {
  const base = await mkdtemp(join(tmpdir(), 'joinends-'));
  process.env['JOINENDS_STATE_DIR'] = join(base, 'state');
  const root = join(base, 'project');
  const app = join(root, 'app');
  const journal = await Journal.start(root, 'init');
  await journal.track('a', [app], async () => {
    await mkdir(join(app, 'src', 'a'), { recursive: true });
    await writeFile(join(app, 'src', 'a', 'b'), '1');
    await writeFile(join(app, 'c'), '1');
  });
  const user = spawn(process.execPath, ['-e', `console.log('in');setInterval(()=>{},1000)`], { cwd: join(app, 'src') });
  try {
    await once(user.stdout, 'data');
    expect((await journal.undo()).removed).toBe(2);
    const left = await readdir(root, { recursive: true }).catch(() => []);
    expect(left.map(toPosix).sort()).toEqual(process.platform === 'win32' ? ['app', 'app/src'] : []);
  } finally {
    user.kill();
    await once(user, 'exit');
    await rm(base, { recursive: true, force: true });
  }
});
