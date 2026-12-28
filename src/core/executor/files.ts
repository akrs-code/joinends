import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, mkdir, readdir, readFile, readlink, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';

/** Never read or backed up: large, and rebuilt by the package manager or build. */
const HEAVY = new Set([
  'node_modules',
  'vendor',
  '.git',
  '.venv',
  '.next',
  'dist',
  '.turbo',
  '__pycache__',
  '.pnpm-store',
]);

export const isMissing = (e: unknown): boolean =>
  ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

export async function pathType(path: string): Promise<'file' | 'dir' | 'link' | 'missing'> {
  try {
    const s = await lstat(path);
    return s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : 'file';
  } catch (e) {
    if (isMissing(e)) return 'missing';
    throw e;
  }
}

export async function readText(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch((e: unknown) => {
    if (isMissing(e)) return null;
    throw e;
  });
}

export const hash = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

export async function hashPath(path: string): Promise<string | null> {
  const type = await pathType(path);
  if (type === 'missing' || type === 'dir') return null;
  return type === 'link' ? hash(`link:${await readlink(path)}`) : hash(await readFile(path));
}

/** Every file and link under a path, skipping heavy folders below it. */
export async function listFiles(path: string): Promise<string[]> {
  const type = await pathType(path);
  if (type === 'missing') return [];
  if (type !== 'dir') return [path];
  // Packages can be installed again. A .git folder cannot, so changes in it must be noticed.
  if (HEAVY.has(basename(path)) && basename(path) !== '.git') return [];
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries: Dirent[] = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (!entry.isDirectory()) found.push(full);
      else if (!HEAVY.has(entry.name)) await walk(full);
    }
  };
  await walk(path);
  return found;
}

/** Every .git folder in or at a path, which listFiles leaves out. */
export async function gitFolders(path: string): Promise<string[]> {
  if ((await pathType(path)) !== 'dir') return [];
  if (basename(path) === '.git') return [path];
  if (HEAVY.has(basename(path))) return [];
  const folders = (await readdir(path, { withFileTypes: true })).filter((e) => e.isDirectory());
  return (await Promise.all(folders.map((e) => gitFolders(join(path, e.name))))).flat();
}

export async function isEmptyOrMissing(path: string): Promise<boolean> {
  const type = await pathType(path);
  return type === 'missing' || (type === 'dir' && (await readdir(path)).length === 0);
}

/** Creates a folder and returns the folders that did not exist before, outermost first. */
export async function ensureDir(path: string): Promise<string[]> {
  const created: string[] = [];
  for (let dir = path; (await pathType(dir)) === 'missing'; dir = dirname(dir)) created.unshift(dir);
  if (created.length > 0) await mkdir(path, { recursive: true });
  return created;
}

export async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  const temp = `${path}.joinends-tmp`;
  await writeFile(temp, data);
  await rename(temp, path);
}

export const toPosix = (path: string): string => path.split(sep).join('/');
