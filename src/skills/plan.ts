import { join } from 'node:path';
import { appContext } from '../core/context.js';
import type { FrameworkAdapter, PlanContext } from '../core/contracts/adapter.js';
import type { App } from '../core/contracts/manifest.js';
import type { Operation } from '../core/contracts/operations.js';
import type { InstalledSkill, SkillTarget } from '../core/contracts/skills.js';
import { UserError } from '../core/errors.js';
import { pathType } from '../core/executor/files.js';
import { manifestOperation } from '../core/manifest/store.js';
import { integrityOf, type LoadedSkill, loadSkill, readSkillFolder } from './load.js';

const scopeDir = (ctx: PlanContext, scope: string): string => {
  const app = ctx.manifest.apps.find((a) => a.id === scope);
  return app ? join(ctx.root, ...app.path.split('/')) : ctx.root;
};
const home = (base: string, name: string): string => join(base, '.agents', 'skills', name);
const claude = (base: string, name: string): string => join(base, '.claude', 'skills', name);

const writes = (dir: string, skill: LoadedSkill, ifExists: 'fail' | 'replace'): Operation[] =>
  skill.files.map((f) => ({ kind: 'write', path: join(dir, ...f.path.split('/')), content: f.data, ifExists }));

function record(ctx: PlanContext, skill: LoadedSkill, scope: string, targets: SkillTarget[]): Operation {
  return manifestOperation(ctx.root, `record skill ${skill.name}`, async (m) => {
    // A link can fall back to a copy on Windows, so look at what is really there.
    const copied = (await pathType(claude(scopeDir(ctx, scope), skill.name))) === 'dir';
    const entry: InstalledSkill = {
      name: skill.name,
      source: skill.source,
      resolved: skill.resolved,
      integrity: skill.integrity,
      scope,
      targets,
      mode: copied ? 'copy' : 'link',
    };
    const at = m.skills.findIndex((s) => s.name === skill.name && s.scope === scope);
    if (at < 0) m.skills.push(entry);
    else m.skills[at] = entry;
  });
}

/** One real copy in .agents/skills. Other tools get a link or a pointer to it. */
export async function planSkillAdd(
  ctx: PlanContext,
  skill: LoadedSkill,
  scope: string,
  targets: SkillTarget[],
): Promise<Operation[]> {
  const base = scopeDir(ctx, scope);
  const dir = home(base, skill.name);
  const installed = ctx.manifest.skills.some((s) => s.name === skill.name && s.scope === scope);
  if (!installed && (await ctx.exists(dir))) {
    throw new UserError(
      `${dir} already exists, but joinends did not install it.`,
      'Rename or remove that folder first.',
    );
  }
  const operations: Operation[] = installed && (await ctx.exists(dir)) ? [] : writes(dir, skill, 'fail');
  if (operations.length === 0)
    operations.push({
      kind: 'note',
      level: 'info',
      text: `${skill.name} is already installed. Use "joinends skill update" to refresh it.`,
    });
  if (targets.includes('claude')) operations.push({ kind: 'link', path: claude(base, skill.name), target: dir });
  if (targets.includes('cursor')) {
    const pointer = `---\ndescription: ${JSON.stringify(skill.description)}\nalwaysApply: false\n---\n\nFollow the instructions in .agents/skills/${skill.name}/SKILL.md.\n`;
    operations.push({
      kind: 'write',
      path: join(base, '.cursor', 'rules', `${skill.name}.mdc`),
      content: pointer,
      ifExists: 'skip',
    });
  }
  if (!installed) {
    operations.push(record(ctx, skill, scope, targets));
    if (skill.source.kind === 'github') {
      operations.push({
        kind: 'note',
        level: 'warn',
        text: `${skill.name} comes from github.com/${skill.source.repo} at commit ${skill.resolved.slice(0, 12)}. AI agents will follow its instructions, so read .agents/skills/${skill.name}/ before you use it.`,
      });
    }
  }
  return operations;
}

/** Skills that a framework's own tool installs. joinends only runs the tool and records that it did. */
export async function planNativeSkill(
  ctx: PlanContext,
  adapter: FrameworkAdapter,
  tool: string,
  app: App,
  action: 'add' | 'update',
): Promise<Operation[]> {
  const native = adapter.nativeSkills?.[tool];
  if (!native) throw new UserError(`${adapter.displayName} has no skill installer called "${tool}".`);
  const entry: InstalledSkill = {
    name: tool,
    source: { kind: 'native', tool },
    resolved: 'latest',
    scope: app.id,
    targets: ['claude'],
    mode: 'native',
  };
  return [
    ...(await native[action](appContext(ctx, app))),
    manifestOperation(
      ctx.root,
      `record skill ${tool}`,
      (m) => void (m.skills.some((s) => s.name === tool && s.scope === app.id) || m.skills.push(entry)),
    ),
  ];
}

export async function planSkillUpdate(
  ctx: PlanContext,
  entry: InstalledSkill,
  mayReplaceEdits: (name: string) => Promise<boolean>,
): Promise<Operation[]> {
  if (entry.source.kind === 'registry') {
    return [
      {
        kind: 'note',
        level: 'info',
        text: `joinends no longer comes with ${entry.name}, so your copy was kept as it is.`,
      },
    ];
  }
  const latest = await loadSkill(entry.source, ctx.root);
  const base = scopeDir(ctx, entry.scope);
  const copies = [home(base, entry.name)];
  if ((await pathType(claude(base, entry.name))) === 'dir') copies.push(claude(base, entry.name));
  const operations: Operation[] = [];

  for (const dir of copies) {
    const current = await readSkillFolder(dir);
    const now = current.length > 0 ? integrityOf(current) : null;
    if (now === latest.integrity) continue;
    if (now !== null && now !== entry.integrity && !(await mayReplaceEdits(entry.name))) {
      operations.push({
        kind: 'note',
        level: 'warn',
        text: `${entry.name} has local edits, so it was not updated. Use --force to replace them.`,
      });
      return operations;
    }
    operations.push(...writes(dir, latest, 'replace'));
    const wanted = new Set(latest.files.map((f) => f.path));
    const stale = current.filter((f) => !wanted.has(f.path)).map((f) => f.path);
    if (stale.length > 0)
      operations.push({
        kind: 'note',
        level: 'todo',
        text: `${entry.name} no longer contains ${stale.join(', ')}. Delete it if you do not need it.`,
      });
  }
  if (operations.length === 0) return [{ kind: 'note', level: 'info', text: `${entry.name} is up to date.` }];
  return [...operations, record(ctx, latest, entry.scope, entry.targets)];
}
