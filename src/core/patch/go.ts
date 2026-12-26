import type { PatchResult } from '../contracts/operations.js';
import { edited } from './result.js';

/** Go's own packages have no dot in the first part of their path. They form the first group. */
const isStandard = (path: string): boolean => !(path.split('/')[0] ?? '').includes('.');
const pathOf = (line: string): string | undefined => /"([^"]+)"/.exec(line)?.[1];

/** Adds packages to the import block of a Go file, sorted the way gofmt does. */
export function addGoImports(source: string, paths: string[]): string {
  const block = /^import \(\n([\s\S]*?)^\)/m.exec(source);
  if (!block) {
    const single = /^import ("[^"]+")\n/m.exec(source);
    if (single)
      return addGoImports(
        source.replace(single[0], () => `import (\n\t${single[1]}\n)\n`),
        paths,
      );
    const clause = /^package \w+\n/m.exec(source);
    return clause
      ? addGoImports(
          source.replace(clause[0], () => `${clause[0]}\nimport (\n)\n`),
          paths,
        )
      : source;
  }
  const groups = (block[1] ?? '')
    .split(/\n[ \t]*\n/)
    .map((g) => g.split('\n').filter((l) => l.trim() !== ''))
    .filter((g) => g.length > 0);
  const present = new Set(groups.flat().map(pathOf));
  for (const path of paths.filter((p) => !present.has(p))) {
    let group = groups.find((g) => g.some((l) => isStandard(pathOf(l) ?? '') === isStandard(path)));
    if (!group) groups.splice(isStandard(path) ? 0 : groups.length, 0, (group = []));
    group.push(`\t"${path}"`);
    group.sort((a, b) => ((pathOf(a) ?? '') < (pathOf(b) ?? '') ? -1 : 1));
  }
  return source.replace(block[0], () => `import (\n${groups.map((g) => g.join('\n')).join('\n\n')}\n)`);
}

export const importing = (result: PatchResult, paths: string[]): PatchResult =>
  result.status === 'changed' ? { ...result, content: addGoImports(result.content, paths) } : result;

/** Wraps the innermost handler that a server uses, in `Handler: mux` or `http.ListenAndServe(address, mux)`. */
export function wrapHandler(source: string, wrapper: string, mux: string): PatchResult {
  if (source.includes(`${wrapper}(`)) return { status: 'already-applied' };
  const next = source
    .replace(
      new RegExp(`(\\bHandler:\\s*(?:[\\w.]+\\()*)${mux}\\b`),
      (_all, before: string) => `${before}${wrapper}(${mux})`,
    )
    .replace(
      new RegExp(`(\\bListenAndServe\\([^\\n]*, (?:[\\w.]+\\()*)${mux}\\)`),
      (_all, before: string) => `${before}${wrapper}(${mux}))`,
    );
  return next === source
    ? {
        status: 'cannot-apply',
        reason: 'the place that starts the server was not found',
        manualStep: `Give your server ${wrapper}(${mux}) instead of ${mux}.`,
      }
    : edited(source, next);
}
