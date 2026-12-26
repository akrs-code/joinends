import type { EnvEntry } from '../contracts/operations.js';

export interface EnvMergeResult {
  content: string;
  added: string[];
  replaced: { key: string; from: string; to: string }[];
  /** Keys that already exist with another value and were left alone. */
  kept: { key: string; current: string; wanted: string; commentedOut: boolean }[];
}

/**
 * Adds keys to an env example file. Existing keys, including commented-out ones,
 * only change when `replaceExisting` says the user agreed.
 */
export function mergeEnv(
  source: string,
  entries: EnvEntry[],
  opts: { heading: string; replaceExisting: boolean },
): EnvMergeResult {
  const lines = source === '' ? [] : source.replace(/\n$/, '').split('\n');
  const result: EnvMergeResult = { content: source, added: [], replaced: [], kept: [] };
  const fresh: EnvEntry[] = [];

  for (const entry of entries) {
    const active = lines.findIndex((l) => new RegExp(`^\\s*(?:export\\s+)?${entry.key}\\s*=`).test(l));
    const commented = lines.findIndex((l) => new RegExp(`^\\s*#\\s*${entry.key}\\s*=`).test(l));
    const at = active >= 0 ? active : commented;
    if (at < 0) {
      fresh.push(entry);
      continue;
    }
    const current = (lines[at] ?? '').slice((lines[at] ?? '').indexOf('=') + 1).trim();
    if (active >= 0 && current === entry.placeholder) continue;
    if (opts.replaceExisting) {
      lines[at] = `${entry.key}=${entry.placeholder}`;
      result.replaced.push({ key: entry.key, from: active >= 0 ? current : `# ${current}`, to: entry.placeholder });
    } else {
      result.kept.push({ key: entry.key, current, wanted: entry.placeholder, commentedOut: active < 0 });
    }
  }

  if (fresh.length > 0) {
    if (lines.length > 0 && lines.at(-1)?.trim() !== '') lines.push('');
    lines.push(`# ${opts.heading}`);
    for (const entry of fresh) {
      if (entry.comment) lines.push(`# ${entry.comment}`);
      lines.push(`${entry.key}=${entry.placeholder}`);
      result.added.push(entry.key);
    }
  }
  if (result.added.length > 0 || result.replaced.length > 0) result.content = `${lines.join('\n')}\n`;
  return result;
}
