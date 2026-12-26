import type { PatchResult } from '../contracts/operations.js';

/** Finds the bracket that closes the one at `open`, skipping strings and comments. */
function closing(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i] ?? '';
    if (c === '#') {
      const end = source.indexOf('\n', i);
      if (end < 0) return -1;
      i = end;
    } else if (c === '"' || c === "'") {
      const quote = source.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      i += quote.length;
      while (i < source.length && !source.startsWith(quote, i)) i += source[i] === '\\' ? 2 : 1;
      i += quote.length - 1;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c) && --depth === 0) return i;
  }
  return -1;
}

/** The text range of the value in a top-level assignment such as `INSTALLED_APPS = [...]`. */
export function findBracketed(source: string, name: string, bracket: '[' | '{'): { start: number; end: number } | null {
  const found = new RegExp(`^${name}(?::[^=\\n]+)?\\s*=\\s*\\${bracket}`, 'm').exec(source);
  if (!found) return null;
  const start = found.index + found[0].length - 1;
  const end = closing(source, start);
  return end < 0 ? null : { start, end };
}

/** Adds an item to a top-level Python list, at the end or in front of another item. */
export function addToList(source: string, name: string, item: string, opts: { before?: string } = {}): PatchResult {
  const at = findBracketed(source, name, '[');
  if (!at)
    return {
      status: 'cannot-apply',
      reason: `${name} is not a plain list`,
      manualStep: `Add ${item} to ${name}${opts.before ? `, above ${opts.before}` : ''}.`,
    };
  const body = source.slice(at.start + 1, at.end);
  const plain = body.replace(/#.*$/gm, '').replaceAll("'", '"');
  if (plain.includes(item.replaceAll("'", '"'))) return { status: 'already-applied' };

  const indent = /\n([ \t]+)\S/.exec(body)?.[1] ?? '    ';
  if (opts.before) {
    const quoted = opts.before.replace(/["']/g, '["\']').replaceAll('.', '\\.');
    const line = new RegExp(`^[ \\t]*${quoted}`, 'm').exec(body);
    if (!line)
      return {
        status: 'cannot-apply',
        reason: `${opts.before} is not in ${name}`,
        manualStep: `Add ${item} to ${name}, near the top.`,
      };
    const cut = at.start + 1 + line.index;
    return { status: 'changed', content: `${source.slice(0, cut)}${indent}${item},\n${source.slice(cut)}` };
  }
  if (!body.includes('\n')) {
    const items = body.trim().replace(/,$/, '');
    return {
      status: 'changed',
      content: `${source.slice(0, at.start + 1)}\n${items ? `${indent}${items},\n` : ''}${indent}${item},\n${source.slice(at.end)}`,
    };
  }
  // The last item may lack its comma, and a comment may follow it.
  const lines = body.split('\n');
  const last = lines.findLastIndex((l) => l.replace(/#.*$/, '').trim() !== '');
  if (last >= 0) {
    const [, code = '', rest = ''] = /^(.*?)(\s*(?:#.*)?)$/.exec(lines[last] ?? '') ?? [];
    if (!code.trimEnd().endsWith(',')) lines[last] = `${code},${rest}`;
  }
  lines.splice(lines.length - 1, 0, `${indent}${item},`);
  return { status: 'changed', content: source.slice(0, at.start + 1) + lines.join('\n') + source.slice(at.end) };
}

/** Modules that come with Python go first, the way formatters sort them. */
const STANDARD = new Set(['collections', 'importlib', 'logging', 'os', 'pathlib', 'pkgutil', 'typing']);

/** Adds `from <module> import <name>`, or `import <module>` when no name is given. */
export function addImport(source: string, module: string, name?: string): string {
  const lines = source.split('\n');
  if (name === undefined) {
    if (lines.includes(`import ${module}`)) return source;
  } else {
    const escaped = module.replaceAll('.', '\\.');
    const wanted = new RegExp(`(^|[\\s,(])${name}\\s*(,|\\)|$|#)`);
    const same = lines.findIndex((l) => new RegExp(`^from ${escaped} import [\\w ,]+$`).test(l));
    if (
      lines.some((l) => l.startsWith(`from ${module} import `) && wanted.test(l.slice(`from ${module} import `.length)))
    )
      return source;
    if (same >= 0 && !/ as /.test(`${lines[same]} ${name}`)) {
      const names = (lines[same] ?? '')
        .slice(`from ${module} import `.length)
        .split(',')
        .map((n) => n.trim());
      lines[same] = `from ${module} import ${[...names, name].sort().join(', ')}`;
      return lines.join('\n');
    }
  }
  const statement = name === undefined ? `import ${module}` : `from ${module} import ${name}`;
  const first = lines.findIndex((l) => /^(import|from)\s/.test(l));
  if (name === undefined && STANDARD.has(module) && first >= 0) {
    const next = /^(?:import|from)\s+([\w]+)/.exec(lines[first] ?? '')?.[1] ?? '';
    lines.splice(first, 0, statement, ...(STANDARD.has(next) ? [] : ['']));
    return lines.join('\n');
  }
  const last = lastImportLine(lines);
  if (last < 0) {
    const start = afterDocstring(lines);
    lines.splice(start, 0, ...(start > 0 ? [''] : []), statement, '');
  } else {
    // The app's own files form a group of their own.
    const gap = module.startsWith('.') && !(lines[last] ?? '').startsWith('from .');
    lines.splice(last + 1, 0, ...(gap ? [''] : []), statement);
  }
  return lines.join('\n');
}

function lastImportLine(lines: string[]): number {
  let last = -1;
  for (let i = afterDocstring(lines); i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^(import|from)\s/.test(line)) {
      if (line.includes('(') && !line.includes(')')) while (i < lines.length && !(lines[i] ?? '').includes(')')) i++;
      last = i;
    } else if (/^(def|class|async def|@)/.test(line)) break;
  }
  return last;
}

function afterDocstring(lines: string[]): number {
  const quote = /^("""|''')/.exec(lines[0] ?? '')?.[1];
  if (!quote) return 0;
  if ((lines[0] ?? '').length > 3 && (lines[0] ?? '').slice(3).includes(quote)) return 1;
  const end = lines.findIndex((l, i) => i > 0 && l.includes(quote));
  return end < 0 ? 0 : end + 1;
}
