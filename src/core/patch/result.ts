import type { PatchResult } from '../contracts/operations.js';

/** Runs edits one after another. Stops at the first that cannot be made, so a file is never half changed. */
export function applyAll(source: string, steps: ((current: string) => PatchResult)[]): PatchResult {
  let content = source;
  for (const step of steps) {
    const result = step(content);
    if (result.status === 'cannot-apply') return result;
    if (result.status === 'changed') content = result.content;
  }
  return content === source ? { status: 'already-applied' } : { status: 'changed', content };
}

export const edited = (before: string, after: string): PatchResult => (after === before ? { status: 'already-applied' } : { status: 'changed', content: after });
