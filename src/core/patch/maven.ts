import type { PatchResult } from '../contracts/operations.js';

/** "org.postgresql:postgresql:42.7.0@runtime". The version is left out when Spring Boot chooses it. */
export function parseDependency(spec: string): { group: string; artifact: string; version?: string; scope?: string } {
  const [name = '', scope] = spec.split('@');
  const [group = '', artifact = '', version] = name.split(':');
  return { group, artifact, ...(version ? { version } : {}), ...(scope ? { scope } : {}) };
}

/** Blanks out comments and the parts of a pom.xml that have dependency lists of their own. Positions stay the same. */
const mainPart = (pom: string): string =>
  pom.replace(/<!--[\s\S]*?-->|<(dependencyManagement|build|profiles|reporting)>[\s\S]*?<\/\1>/g, (all) =>
    ' '.repeat(all.length),
  );

export function hasDependency(pom: string, spec: string): boolean {
  const { group, artifact } = parseDependency(spec);
  return [...mainPart(pom).matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)].some(
    (m) => m[1]?.includes(`<groupId>${group}</groupId>`) && m[1].includes(`<artifactId>${artifact}</artifactId>`),
  );
}

export function addDependencies(pom: string, specs: string[]): PatchResult {
  const missing = specs.filter((s) => !hasDependency(pom, s));
  if (missing.length === 0) return { status: 'already-applied' };
  const block = (spec: string, pad: string, step: string): string => {
    const { group, artifact, version, scope } = parseDependency(spec);
    const tags = [
      `<groupId>${group}</groupId>`,
      `<artifactId>${artifact}</artifactId>`,
      ...(version ? [`<version>${version}</version>`] : []),
      ...(scope ? [`<scope>${scope}</scope>`] : []),
    ];
    return `${pad}<dependency>\n${tags.map((t) => `${pad}${step}${t}\n`).join('')}${pad}</dependency>\n`;
  };
  const end = /^([ \t]*)<\/dependencies>/m.exec(mainPart(pom));
  if (!end)
    return {
      status: 'cannot-apply',
      reason: 'pom.xml has no <dependencies>',
      manualStep: `Add these dependencies to pom.xml:\n${missing.map((s) => block(s, '', '  ')).join('')}`,
    };
  const outer = end[1] ?? '';
  const step = outer.includes('\t') || outer === '' ? '\t' : outer;
  return {
    status: 'changed',
    content: pom.slice(0, end.index) + missing.map((s) => block(s, outer + step, step)).join('') + pom.slice(end.index),
  };
}
