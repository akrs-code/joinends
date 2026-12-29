import { z } from 'zod';

export const Slug = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/, 'use lower-case letters, digits and dashes, starting with a letter');

/** Always stored with forward slashes, relative to the repo root, never escaping it. */
export const RepoPath = z
  .string()
  .refine(
    (p) =>
      p === '.' ||
      (!/^([a-zA-Z]:|\/)|\\|\p{Cc}/u.test(p) && !p.split('/').some((s) => s === '..' || s === '.' || s === '')),
    'must be a relative POSIX path inside the repo',
  );
