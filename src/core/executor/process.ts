import type { ChildProcess } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { execa } from 'execa';
import type { Probe } from '../preflight/check.js';

export interface RunResult {
  code: number;
  output: string;
  missing: boolean;
  canceled: boolean;
}

export interface RunOptions {
  cwd: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  verbose?: boolean;
}

/**
 * Looks a program up the way Windows does. Needed because Windows starts scripts
 * such as npm through cmd.exe, which reports a missing program as an ordinary
 * failure, in the language of the system.
 */
export async function findOnPath(bin: string, path: string, extensions: string): Promise<boolean> {
  const folders = isAbsolute(bin)
    ? ['']
    : path
        .split(delimiter)
        .filter(Boolean)
        .map((f) => f.replace(/^"(.*)"$/, '$1'));
  for (const folder of folders) {
    for (const extension of ['', ...extensions.split(';')]) {
      const file = await stat(join(folder, `${bin}${extension.toLowerCase()}`)).catch(() => null);
      if (file?.isFile()) return true;
    }
  }
  return false;
}

const missingOnWindows = async (bin: string): Promise<boolean> =>
  process.platform === 'win32' &&
  !(await findOnPath(bin, process.env['PATH'] ?? '', process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD'));

/** Some tools leave a helper running that keeps their output open. Stop listening soon after the tool itself has ended. */
export function letGo(child: Pick<ChildProcess, 'once' | 'stdout' | 'stderr'>, wait = 5_000): void {
  child.once('exit', () => {
    const timer = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, wait);
    child.stdout?.once('close', () => clearTimeout(timer));
  });
}

/** The only place that starts a program. Arguments are always a list, never a shell string. */
export async function runProcess(bin: string, args: string[], opts: RunOptions): Promise<RunResult> {
  if (await missingOnWindows(bin)) return { code: 1, output: '', missing: true, canceled: false };
  const child = execa(bin, args, {
    cwd: opts.cwd,
    env: { ...opts.env },
    stdin: 'ignore', // a tool that still wants to prompt fails instead of hanging
    all: true,
    reject: false,
    windowsHide: true,
    ...(opts.signal ? { cancelSignal: opts.signal } : {}),
    ...(opts.verbose ? { stdout: ['pipe', 'inherit'], stderr: ['pipe', 'inherit'] } : {}),
  });
  letGo(child.nodeChildProcess);
  const result = await child;
  const code = (result as { code?: string }).code;
  return {
    code: result.exitCode ?? 1,
    output: String(result.all ?? ''),
    missing: code === 'ENOENT',
    canceled: result.isCanceled === true,
  };
}

export interface Server {
  /** Resolves when the program ends, with its exit code. */
  ended: Promise<{ code: number | null; missing: boolean }>;
  /** Stops the program and everything it started. */
  stop(force?: boolean): Promise<void>;
}

/** Starts a program that keeps running, and passes on its output line by line. */
export function startServer(
  bin: string,
  args: string[],
  opts: { cwd: string; env?: Record<string, string>; onLine(line: string): void },
): Server {
  const windows = process.platform === 'win32';
  const child = execa(bin, args, {
    cwd: opts.cwd,
    env: { ...opts.env },
    stdin: 'ignore',
    all: true,
    buffer: false,
    reject: false,
    windowsHide: true,
    // Its own process group, so the servers it starts can be stopped with it. Windows uses taskkill /T instead.
    detached: !windows,
  });
  void (async () => {
    for await (const line of child.iterable({ from: 'all' })) opts.onLine(String(line));
  })().catch(() => undefined);
  return {
    ended: child.then(async (r) => ({
      code: r.exitCode ?? null,
      missing: (r as { code?: string }).code === 'ENOENT' || (r.exitCode !== 0 && (await missingOnWindows(bin))),
    })),
    async stop(force = false) {
      if (child.pid === undefined) return;
      if (windows) return void (await execa('taskkill', ['/pid', String(child.pid), '/T', '/F'], { reject: false }));
      try {
        process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
      } catch {
        // Already gone.
      }
    },
  };
}

export const probe: Probe = async (bin, args) => {
  const result = await runProcess(bin, args, { cwd: process.cwd(), signal: AbortSignal.timeout(20_000) });
  return result.missing || result.code === 127 ? null : result.output;
};
