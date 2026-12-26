import type { PatchResult } from '../contracts/operations.js';

/** Inserts code above an anchor comment such as `// joinends:routes`. `after` goes between the two. */
export function insertAtAnchor(
  source: string,
  anchor: string,
  insert: string,
  opts: { after?: string } = {},
): PatchResult {
  const lines = source.split('\n');
  const wanted = insert.trim();
  if (lines.some((l) => l.trim() === wanted) || (wanted.includes('\n') && source.includes(wanted)))
    return { status: 'already-applied' };
  const at = lines.findIndex((l) => l.trim().endsWith(anchor) && /^(\/\/|#|<!--|\/\*)/.test(l.trim()));
  if (at < 0) {
    return {
      status: 'cannot-apply',
      reason: `the "${anchor}" comment is missing`,
      manualStep: `Add this line yourself:\n${wanted}`,
    };
  }
  const indent = /^\s*/.exec(lines[at] ?? '')?.[0] ?? '';
  lines.splice(at, 0, ...`${wanted}${opts.after ?? ''}`.split('\n').map((l) => (l ? indent + l : l)));
  return { status: 'changed', content: lines.join('\n') };
}

/** Replaces the text between joinends markers in a file the user also edits. Markdown unless `comment` is given. */
export function replaceManagedBlock(
  source: string,
  body: string,
  opts: { addIfMissing: boolean; comment?: '#' },
): PatchResult {
  const [START, END] = opts.comment
    ? [`${opts.comment} joinends:start`, `${opts.comment} joinends:end`]
    : ['<!-- joinends:start -->', '<!-- joinends:end -->'];
  const block = `${START}\n${body.trim()}\n${END}`;
  const start = source.indexOf(START);
  const end = source.indexOf(END);
  if (start >= 0 && end > start) {
    const next = source.slice(0, start) + block + source.slice(end + END.length);
    return next === source ? { status: 'already-applied' } : { status: 'changed', content: next };
  }
  if (!opts.addIfMissing || start >= 0 || end >= 0) {
    return {
      status: 'cannot-apply',
      reason: 'the joinends:start and joinends:end markers were removed',
      manualStep: `Put this block back where you want it:\n${block}`,
    };
  }
  return { status: 'changed', content: source.trim() === '' ? `${block}\n` : `${source.trimEnd()}\n\n${block}\n` };
}
