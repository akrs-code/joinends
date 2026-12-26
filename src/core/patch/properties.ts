import type { PatchResult } from '../contracts/operations.js';

/** Adds settings to a .properties file. Keys that are already there keep their value. */
export function addProperties(source: string, settings: [key: string, value: string][], comment?: string): PatchResult {
  const present = new Set(source.split('\n').map((l) => /^\s*([\w.-]+)\s*[=:]/.exec(l)?.[1]));
  const missing = settings.filter(([key]) => !present.has(key));
  if (missing.length === 0) return { status: 'already-applied' };
  const before = source.trimEnd();
  return {
    status: 'changed',
    content: `${before}${before ? '\n\n' : ''}${comment ? `# ${comment}\n` : ''}${missing.map(([k, v]) => `${k}=${v}\n`).join('')}`,
  };
}
