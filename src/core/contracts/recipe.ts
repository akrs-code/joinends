import { z } from 'zod';
import { Ecosystem } from './manifest.js';
import type { AppContext } from './adapter.js';
import type { Operation } from './operations.js';

const EnvVar = z
  .strictObject({
    key: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    placeholder: z.string().default(''),
    comment: z.string().optional(),
    exposure: z.enum(['server', 'client']).default('server'), // client keys get the framework's public prefix
    secret: z.boolean().default(false),
  })
  .refine((v) => !(v.secret && v.exposure === 'client'), 'a secret can never be a client variable');

const PatchSpec = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('nest-module'),
    file: z.string(),
    array: z.enum(['imports', 'providers', 'controllers', 'exports']),
    symbol: z.string(),
    from: z.string(),
  }),
  z.strictObject({ type: z.literal('anchor'), file: z.string(), anchor: z.string(), insert: z.string() }),
]);
export type PatchSpec = z.infer<typeof PatchSpec>;

export const RecipeImplementationSchema = z.strictObject({
  id: z.string(),
  target: z.strictObject({ ecosystem: Ecosystem, frameworks: z.array(z.string()).optional() }),
  packages: z
    .strictObject({
      runtime: z.array(z.string()).default([]),
      dev: z.array(z.string()).default([]),
      allowBuilds: z.array(z.string()).default([]),
    })
    .prefault({}),
  requires: z.array(z.string()).default([]), // PHP extensions, e.g. "pdo_pgsql"
  files: z.array(z.strictObject({ template: z.string(), to: z.string() })).default([]),
  env: z.array(EnvVar).default([]),
  patches: z.array(PatchSpec).default([]),
  options: z.record(z.string(), z.string()).default({}),
  installHint: z.string().optional(), // shown when installing the packages fails
  nextSteps: z.array(z.string()).default([]),
  docsUrl: z.url(),
  verifiedOn: z.iso.date(), // when the snippet was last checked against docsUrl
});
export type RecipeImplementation = z.infer<typeof RecipeImplementationSchema>;

export const RecipeSchema = z.strictObject({
  id: z.string().regex(/^(db:)?[a-z][a-z0-9-]*$/),
  version: z.string(),
  kind: z.enum(['database', 'integration']),
  title: z.string(),
  implementations: z.array(RecipeImplementationSchema).min(1),
});

/** Recipes are data. Only recipes bundled with the CLI may also carry code. */
export type Recipe = z.infer<typeof RecipeSchema> & {
  /** Keyed by implementation id. `url` is the option of that name, with the local login filled in. */
  hooks?: Record<string, (ctx: AppContext, url: string) => Promise<Operation[]>>;
};
export type RecipeInput = z.input<typeof RecipeSchema> & Pick<Recipe, 'hooks'>;
