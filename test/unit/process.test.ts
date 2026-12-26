import { expect, it } from 'vitest';
import { runProcess } from '../../src/core/executor/process.js';

const node = (code: string) => runProcess(process.execPath, ['-e', code], { cwd: process.cwd() });

it('ends with the tool, even when the tool leaves a helper running', { timeout: 20_000 }, async () => {
  const start = Date.now();
  const result = await node(`
    const helper = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'inherit', detached: true });
    helper.unref();
    console.log('done');
  `);
  expect(Date.now() - start).toBeLessThan(12_000);
  expect(result).toMatchObject({ code: 0, output: 'done' });
});

it('keeps the exit code and all output of a tool that fails', async () => {
  const result = await node(`process.stdout.write('x'.repeat(300000)); process.exitCode = 3`);
  expect(result.code).toBe(3);
  expect(result.output).toHaveLength(300_000);
});
