import { join } from 'node:path';
import type { AppContext } from '../contracts/adapter.js';
import type { Operation } from '../contracts/operations.js';

/**
 * Writes a file whose name the framework fixes, so your own code may be in it already.
 * Then the file is kept, and the step to do by hand is printed.
 */
export async function fixedFile(
  ctx: AppContext,
  file: string,
  content: string,
  { label, has, step }: { label: string; has: string; step: string },
): Promise<Operation> {
  // A second file with another ending would hide one of the two.
  const names = [file, ...['.ts', '.tsx', '.js', '.jsx'].map((ext) => file.replace(/\.tsx?$/, ext))];
  const at = (name: string): string => join(ctx.appDir, ...name.split('/'));
  let path = at(file);
  for (const name of names.reverse()) if (await ctx.exists(at(name))) path = at(name);
  return {
    kind: 'patch',
    path,
    label,
    createWith: '',
    apply(current) {
      if (current.trim() === '') return { status: 'changed', content };
      if (current.includes(has)) return { status: 'already-applied' };
      return { status: 'cannot-apply', reason: 'your own code is in it', manualStep: `${step}\n${content.trimEnd()}` };
    },
  };
}
