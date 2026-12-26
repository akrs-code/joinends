import type { Operation } from '../contracts/operations.js';
import { mergeEnv } from '../env/merge.js';

/** Adds origins to the comma-separated default that follows CORS_ORIGINS in code joinends wrote earlier. Null when there is none. */
export function addOrigins(source: string, origins: string[]): string | null {
  const found = /(CORS_ORIGINS['"]?\)?(?: \?\?|,) (['"]))([^'"]*)\2/.exec(source);
  if (!found) return null;
  const all = [...new Set([...(found[3] ?? '').split(','), ...origins].filter(Boolean))];
  return source.replace(found[0], () => `${found[1]}${all.join(',')}${found[2]}`);
}

/** Lists the origins in .env.example, next to any that are already there. */
export function originsInEnv(path: string, origins: string[]): Operation {
  return {
    kind: 'patch',
    path,
    label: `add ${origins.join(' and ')} to CORS_ORIGINS`,
    createWith: '',
    apply(current) {
      const line = /^CORS_ORIGINS=(.*)$/m.exec(current);
      const all = [...new Set([...(line?.[1] ?? '').split(',').map((o) => o.trim()), ...origins].filter(Boolean))].join(
        ',',
      );
      if (line?.[1] === all) return { status: 'already-applied' };
      const content = line
        ? current.replace(line[0], () => `CORS_ORIGINS=${all}`)
        : mergeEnv(current, [{ key: 'CORS_ORIGINS', placeholder: all }], {
            heading: 'Frontends that may call this app, separated by commas',
            replaceExisting: true,
          }).content;
      return { status: 'changed', content };
    },
  };
}
