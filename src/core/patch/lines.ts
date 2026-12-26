import type { Operation } from '../contracts/operations.js';

/** Makes sure an ignore-style file contains some lines. */
export function ensureLines(path: string, label: string, wanted: string[]): Operation {
  return {
    kind: 'patch',
    path,
    label,
    createWith: '',
    apply(current) {
      const have = new Set(current.split('\n').map((l) => l.trim()));
      const missing = wanted.filter((l) => !have.has(l));
      if (missing.length === 0) return { status: 'already-applied' };
      const start = current === '' || current.endsWith('\n') ? current : `${current}\n`;
      return { status: 'changed', content: `${start}${missing.join('\n')}\n` };
    },
  };
}
