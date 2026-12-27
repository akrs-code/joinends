import { z } from 'zod';
import { RepoPath } from './primitives.js';

export const SkillName = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'skill names use lower-case letters, digits and dashes');

export const SkillSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('registry'), name: z.string() }), // came with joinends before 0.9.0
  z.strictObject({ kind: z.literal('local'), path: z.string() }),
  z.strictObject({
    kind: z.literal('github'),
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    ref: z.string().optional(),
    subdir: RepoPath.optional(),
  }),
  z.strictObject({ kind: z.literal('native'), tool: SkillName }),
]);
export type SkillSource = z.infer<typeof SkillSourceSchema>;

export const SkillTarget = z.enum(['agents', 'claude', 'cursor']);
export type SkillTarget = z.infer<typeof SkillTarget>;

export const InstalledSkillSchema = z.strictObject({
  name: SkillName,
  source: SkillSourceSchema,
  resolved: z.string(), // commit SHA, hash of the files or tool version
  integrity: z.string().optional(), // sha256 of the files; absent for native tools
  scope: z.string().default('root'), // "root" or an app id
  targets: z.array(SkillTarget),
  mode: z.enum(['link', 'copy', 'native']),
});
export type InstalledSkill = z.infer<typeof InstalledSkillSchema>;
