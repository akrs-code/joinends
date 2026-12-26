import { join } from 'node:path';
import type { AppContext, PackageRequest, RuntimeRequirement } from '../../core/contracts/adapter.js';
import type { Operation } from '../../core/contracts/operations.js';
import { addDependencies, hasDependency } from '../../core/patch/maven.js';

export function javaRequirements(): RuntimeRequirement[] {
  const url = 'https://adoptium.net/installation/';
  return [
    {
      // Not "java": that one also exists without the compiler, which Maven needs.
      bin: 'javac',
      versionArgs: ['--version'],
      parseVersion: (out) => /javac (\d+(?:\.\d+)*)/.exec(out)?.[1] ?? null,
      range: '>=17',
      installHint: {
        win32: { text: 'winget install EclipseAdoptium.Temurin.25.JDK', url },
        darwin: { text: 'brew install --cask temurin', url },
        linux: { text: 'Install a JDK, version 17 or newer, with your package manager', url },
      },
    },
  ];
}

/** Maven's wrapper, which downloads the right Maven by itself. */
export const maven = (...args: string[]): { bin: string; args: string[] } => ({
  bin: process.platform === 'win32' ? './mvnw.cmd' : './mvnw',
  args,
});

export async function addMavenPackages(ctx: AppContext, req: PackageRequest): Promise<Operation[]> {
  const path = join(ctx.appDir, 'pom.xml');
  const pom = (await ctx.read(path)) ?? '';
  const missing = [...req.runtime, ...req.dev.map((d) => (d.includes('@') ? d : `${d}@test`))].filter(
    (s) => !hasDependency(pom, s),
  );
  if (missing.length === 0) return [];
  const names = missing.map((s) => s.split('@')[0]?.split(':')[1]).join(', ');
  return [{ kind: 'patch', path, label: `add ${names}`, apply: (current) => addDependencies(current, missing) }];
}

/** Words that can't be part of a package name. */
export const JAVA_WORDS = new Set(
  'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null'.split(
    ' ',
  ),
);
/** Classes that every Java file can see, or that generated code uses. */
export const JAVA_CLASSES = new Set(
  'Object String Class Integer Long Short Byte Double Float Boolean Character Number Math System Thread Runnable Record Enum Iterable Error Exception Override Deprecated Process Module Package Void List Map Page Entity Table Id Document Sort Input Autowired Test Configuration Bean Service Repository Controller Component'.split(
    ' ',
  ),
);
