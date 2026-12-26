import type { App, Manifest } from './contracts/manifest.js';

/** A monorepo shares one JS workspace when Turborepo runs it, or when it holds more than one JS app. */
export function hasWorkspace({ layout, apps }: Pick<Manifest, 'layout' | 'apps'>): boolean {
  if (layout.repo !== 'monorepo') return false;
  return layout.orchestrator === 'turbo' || apps.filter((a) => a.ecosystem === 'js').length > 1;
}

export const inWorkspace = (manifest: Pick<Manifest, 'layout' | 'apps'>, app: App): boolean =>
  app.ecosystem === 'js' && hasWorkspace(manifest);
