import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import type { SkillSource } from '../core/contracts/skills.js';
import { UsageError, UserError } from '../core/errors.js';
import { listFiles, pathType, toPosix } from '../core/executor/files.js';
import { runProcess } from '../core/executor/process.js';

export type GithubSource = Extract<SkillSource, { kind: 'github' }>;

const FORMS = 'Use owner/repo, owner/repo/folder, owner/repo/folder#branch, or a github.com link.';

/** Null when the text does not look like a GitHub address. */
export function parseGithub(input: string): GithubSource | null {
  const url = /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:)(.+)$/.exec(input);
  const short = /^github:(.+)$/.exec(input);
  if (!url && !short && /^(https?:|git@)/.test(input))
    throw new UsageError('Skills can come from github.com only.', FORMS);
  const rest =
    url?.[1] ??
    short?.[1] ??
    (/^[\w.-]+\/[\w.-]+(\/[^#]+)?(#.+)?$/.test(input) && !input.startsWith('.') ? input : null);
  if (rest === null) return null;

  const [path = '', ref] = rest.replace(/[?].*$/, '').split('#');
  const [owner, name, ...folders] = path.split('/').filter(Boolean);
  // A link to a folder or file looks like owner/repo/tree/<branch>/<folder>.
  const link = url && (folders[0] === 'tree' || folders[0] === 'blob') ? folders.splice(0, 2)[1] : undefined;
  if (folders.at(-1) === 'SKILL.md') folders.pop();
  const at = ref ?? link;
  const repo = `${owner}/${name?.replace(/\.git$/, '')}`;
  if (
    !owner ||
    !name ||
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    folders.includes('..') ||
    (at !== undefined && !/^[\w][\w./-]*$/.test(at))
  ) {
    throw new UsageError(`"${input}" is not a GitHub address joinends understands.`, FORMS);
  }
  return {
    kind: 'github',
    repo,
    ...(at ? { ref: at } : {}),
    ...(folders.length > 0 ? { subdir: folders.join('/') } : {}),
  };
}

/** Downloads one version of a repository to a temporary folder, passes it on, and deletes it again. */
export async function withCheckout<T>(
  source: GithubSource,
  use: (dir: string, commit: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'joinends-skill-'));
  const git = async (...args: string[]): Promise<string> => {
    // Never wait for a password: a repository that does not exist asks for one.
    const result = await runProcess('git', args, {
      cwd: dir,
      env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      signal: AbortSignal.timeout(120_000),
    });
    if (result.missing)
      throw new UserError(
        '"git" was not found. It is needed to download skills.',
        'Install it from https://git-scm.com/downloads',
      );
    if (result.code !== 0) {
      throw new UserError(
        `Could not download ${source.repo}${source.ref ? ` at ${source.ref}` : ''} from GitHub.\n\n${result.output.trim()}`,
        'Check the name. For a private repository, sign in to git first.',
      );
    }
    return result.output.trim();
  };
  try {
    await git('init', '--quiet');
    await git(
      '-c',
      'credential.interactive=false',
      'fetch',
      '--quiet',
      '--depth',
      '1',
      `https://github.com/${source.repo}.git`,
      source.ref ?? 'HEAD',
    );
    // Symbolic links become plain files, so a skill cannot point outside itself.
    await git('-c', 'core.symlinks=false', '-c', 'advice.detachedHead=false', 'checkout', '--quiet', 'FETCH_HEAD');
    return await use(dir, await git('rev-parse', 'HEAD'));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

/** Finds the skill in a repository. With several, `choose` picks one. */
export async function findSkillFolder(
  dir: string,
  source: GithubSource,
  choose: (folders: string[]) => Promise<string>,
): Promise<string> {
  const start = join(dir, ...(source.subdir?.split('/') ?? []));
  if ((await pathType(join(start, 'SKILL.md'))) === 'file') return source.subdir ?? '';
  const folders = (await listFiles(start))
    .filter((f) => /[\\/]SKILL\.md$/.test(f))
    .map((f) => toPosix(relative(dir, dirname(f))))
    .sort();
  const only = folders[0];
  if (only === undefined)
    throw new UserError(`${source.repo}${source.subdir ? `/${source.subdir}` : ''} has no SKILL.md file.`);
  return folders.length === 1 ? only : choose(folders);
}
