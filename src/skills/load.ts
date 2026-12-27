import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { SkillName, type SkillSource } from '../core/contracts/skills.js';
import { UsageError, UserError } from '../core/errors.js';
import { hash, listFiles, pathType, toPosix } from '../core/executor/files.js';
import { findSkillFolder, parseGithub, withCheckout } from './github.js';

export interface LoadedSkill {
  name: string;
  description: string;
  source: SkillSource;
  resolved: string;
  files: { path: string; data: Buffer }[]; // POSIX paths inside the skill
  integrity: string;
}

/** Same result whatever line endings git checked the files out with. */
export function integrityOf(files: { path: string; data: Buffer }[]): string {
  const parts = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : 1))
    .map((f) => `${f.path}:${hash(f.data.includes(0) ? f.data : f.data.toString('utf8').replace(/\r\n/g, '\n'))}`);
  return `sha256-${hash(parts.join('\n'))}`;
}

export async function readSkillFolder(dir: string): Promise<{ path: string; data: Buffer }[]> {
  const files: { path: string; data: Buffer }[] = [];
  for (const file of await listFiles(dir)) {
    if ((await pathType(file)) === 'file')
      files.push({ path: toPosix(relative(dir, file)), data: await readFile(file) });
  }
  return files;
}

export async function parseSource(input: string, root: string, cwd: string): Promise<SkillSource> {
  const path = resolve(cwd, input.replace(/^local:/, ''));
  if ((await pathType(path)) === 'dir') {
    const inside = relative(root, path);
    return { kind: 'local', path: inside.startsWith('..') || isAbsolute(inside) ? path : toPosix(inside) };
  }
  const github = parseGithub(input);
  if (github) return github;
  throw new UsageError(
    `"${input}" is not a folder or a GitHub address.`,
    'Pass a folder, such as ./my-skill, or owner/repo/folder on GitHub.',
  );
}

type Choose = (folders: string[]) => Promise<string>;
const refuseToChoose: Choose = async (folders) => {
  const shown = folders.slice(0, 30);
  throw new UsageError(
    `That repository has ${folders.length} skills. Name one of them.`,
    `Folders:\n${shown.map((f) => `  ${f}`).join('\n')}${folders.length > shown.length ? '\n  ...' : ''}`,
  );
};

export async function loadSkill(
  source: SkillSource,
  root: string,
  choose: Choose = refuseToChoose,
): Promise<LoadedSkill> {
  if (source.kind === 'native') throw new UserError(`${source.tool} installs its own skills.`);
  if (source.kind === 'registry') throw new UserError(`joinends no longer comes with the skill "${source.name}".`);
  if (source.kind === 'github') {
    return withCheckout(source, async (checkout, commit) => {
      const subdir = await findSkillFolder(checkout, source, choose);
      const skill = await readSkill(
        join(checkout, ...subdir.split('/')),
        { ...source, ...(subdir ? { subdir } : {}) },
        `${source.repo}/${subdir}`,
      );
      return { ...skill, resolved: commit };
    });
  }
  const dir = resolve(root, source.path);
  return readSkill(dir, source, dir);
}

const MAX_FILES = 200;
const MAX_BYTES = 5_000_000;

async function readSkill(dir: string, source: SkillSource, shown: string): Promise<LoadedSkill> {
  const files = await readSkillFolder(dir);
  if (files.length > MAX_FILES || files.reduce((sum, f) => sum + f.data.length, 0) > MAX_BYTES) {
    throw new UserError(`${shown} is too large for a skill (over ${MAX_FILES} files or ${MAX_BYTES / 1_000_000} MB).`);
  }
  const main = files.find((f) => f.path === 'SKILL.md');
  if (!main) throw new UserError(`${shown} has no SKILL.md file.`);
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(main.data.toString('utf8'))?.[1] ?? '';
  const field = (key: string): string | undefined =>
    new RegExp(`^${key}:\\s*(.+)$`, 'm')
      .exec(front)?.[1]
      ?.trim()
      .replace(/^(["'])(.*)\1$/, '$2');
  const name = SkillName.safeParse(field('name') ?? basename(shown));
  if (!name.success) throw new UserError(`The skill in ${shown} has an invalid name: ${name.error.issues[0]?.message}`);
  const integrity = integrityOf(files);
  return { name: name.data, description: field('description') ?? '', source, resolved: integrity, files, integrity };
}
