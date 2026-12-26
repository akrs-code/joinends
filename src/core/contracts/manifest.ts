import { z } from 'zod';
import { RepoPath, Slug } from './primitives.js';
import { InstalledSkillSchema } from './skills.js';

export const Ecosystem = z.enum(['js', 'php', 'ruby', 'python', 'go', 'java']);
export type Ecosystem = z.infer<typeof Ecosystem>;

const appBase = {
  id: Slug,
  path: RepoPath,
  framework: Slug, // open string: the adapter registry decides what is valid
  role: z.enum(['web', 'api', 'mobile', 'fullstack']),
  structure: z.enum(['default', 'modular']).default('default'),
  modulesDir: z.string().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  recipes: z
    .record(
      z.string(),
      z.object({
        version: z.string(),
        implementation: z.string(),
        options: z.record(z.string(), z.string()).default({}),
      }),
    )
    .default({}),
};

export const AppSchema = z.discriminatedUnion('ecosystem', [
  z.strictObject({ ...appBase, ecosystem: z.literal('js'), packageManager: z.enum(['pnpm', 'npm', 'yarn', 'bun']) }),
  z.strictObject({ ...appBase, ecosystem: z.literal('php'), packageManager: z.literal('composer') }),
  z.strictObject({ ...appBase, ecosystem: z.literal('ruby'), packageManager: z.literal('bundler') }),
  z.strictObject({ ...appBase, ecosystem: z.literal('python'), packageManager: z.literal('uv') }),
  z.strictObject({ ...appBase, ecosystem: z.literal('go'), packageManager: z.literal('go') }),
  z.strictObject({ ...appBase, ecosystem: z.literal('java'), packageManager: z.literal('maven') }),
]);
export type App = z.infer<typeof AppSchema>;
export type Role = App['role'];
export type PackageManager = App['packageManager'];

export const JS_MANAGERS = ['pnpm', 'npm', 'yarn', 'bun'] as const;
/** Outside JS there is one package manager per language, so nobody is asked. */
const LANGUAGE_MANAGER = { php: 'composer', ruby: 'bundler', python: 'uv', go: 'go', java: 'maven' } as const;
export const managerFor = <T extends PackageManager | undefined>(ecosystem: Ecosystem, js: T): PackageManager | T =>
  ecosystem === 'js' ? js : LANGUAGE_MANAGER[ecosystem];

export const ManifestSchema = z
  .strictObject({
    $schema: z.string().optional(),
    manifestVersion: z.literal(1),
    name: z.string().min(1),
    layout: z.strictObject({
      repo: z.enum(['single', 'separate', 'monorepo']),
      orchestrator: z.enum(['none', 'turbo', 'just', 'make']).default('none'),
      compose: z.boolean().default(false),
      ci: z.boolean().optional(),
    }),
    apps: z.array(AppSchema).min(1),
    skills: z.array(InstalledSkillSchema).default([]),
  })
  .superRefine((m, ctx) => {
    const dup = (xs: string[]) => xs.find((x, i) => xs.indexOf(x) !== i);
    const id = dup(m.apps.map((a) => a.id));
    // Lower-cased because Windows and macOS disks usually ignore case.
    const path = dup(m.apps.map((a) => a.path.toLowerCase()));
    if (id) ctx.addIssue({ code: 'custom', path: ['apps'], message: `duplicate app id "${id}"` });
    if (path) ctx.addIssue({ code: 'custom', path: ['apps'], message: `two apps share the path "${path}"` });
    if (m.layout.repo === 'single' && m.apps.length > 1)
      ctx.addIssue({ code: 'custom', path: ['layout'], message: 'a single layout holds one app' });
    if (m.layout.orchestrator === 'turbo' && m.apps.some((a) => a.ecosystem !== 'js'))
      ctx.addIssue({ code: 'custom', path: ['layout'], message: 'turbo is only offered when every app is JS/TS' });
  });
export type Manifest = z.infer<typeof ManifestSchema>;
