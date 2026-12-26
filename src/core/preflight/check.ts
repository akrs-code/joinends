import semver from 'semver';
import type { Platform, RuntimeRequirement } from '../contracts/adapter.js';

export interface CheckResult {
  bin: string;
  ok: boolean;
  found: string | null;
  range: string;
  problem?: string;
  hint?: { text: string; url: string };
}

/** Runs a program and returns its output, or null when the program is not installed. */
export type Probe = (bin: string, args: string[]) => Promise<string | null>;

export async function checkRequirements(
  requirements: RuntimeRequirement[],
  probe: Probe,
  platform: NodeJS.Platform,
): Promise<CheckResult[]> {
  const os: Platform = platform === 'win32' || platform === 'darwin' ? platform : 'linux';
  const merged = new Map<string, RuntimeRequirement[]>();
  for (const r of requirements) merged.set(r.bin, [...(merged.get(r.bin) ?? []), r]);

  return Promise.all(
    [...merged.values()].map(async (group): Promise<CheckResult> => {
      const first = group[0] as RuntimeRequirement;
      const ranges = [...new Set(group.map((r) => r.range))];
      const base = { bin: first.bin, range: ranges.join(' and ') };
      const output = await probe(first.bin, first.versionArgs);
      if (output === null) {
        return {
          ...base,
          ok: false,
          found: null,
          problem: 'not installed, or not on your PATH',
          hint: first.installHint[os],
        };
      }
      const found = first.parseVersion(output);
      const version = found ? semver.coerce(found) : null;
      if (!version)
        return { ...base, ok: false, found, problem: 'could not read its version', hint: first.installHint[os] };
      const failed = group.find((r) => !semver.satisfies(version, r.range));
      if (failed) return { ...base, ok: false, found, problem: `needs ${failed.range}`, hint: failed.installHint[os] };

      const modules = group.flatMap((r) => (r.modules ? [r.modules] : []));
      if (modules[0]) {
        const listed = new Set(
          ((await probe(first.bin, modules[0].args)) ?? '')
            .toLowerCase()
            .split(/\r?\n/)
            .map((l) => l.trim()),
        );
        const missing = [...new Set(modules.flatMap((m) => m.required))].filter((m) => !listed.has(m));
        if (missing.length > 0) {
          return {
            ...base,
            ok: false,
            found,
            problem: `missing extensions: ${missing.join(', ')}`,
            hint: {
              text: `Enable ${missing.join(', ')} in php.ini or install them`,
              url: 'https://www.php.net/manual/en/install.pecl.intro.php',
            },
          };
        }
      }
      return { ...base, ok: true, found };
    }),
  );
}
