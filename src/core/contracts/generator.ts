import { z } from 'zod';
import { UsageError } from '../errors.js';
import type { AppContext } from './adapter.js';
import { FIELD_TYPES, type Field, NAME_FIELD } from './field.js';
import type { Operation, PatchResult } from './operations.js';

export const GeneratorKind = z.enum(['controller', 'service', 'model', 'module', 'resource']);
export type GeneratorKind = z.infer<typeof GeneratorKind>;

export const GenerateRequestSchema = z.strictObject({
  kind: GeneratorKind,
  name: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_-]*$/, 'use letters, digits, dashes or underscores, starting with a letter'),
  feature: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_-]*$/)
    .optional(),
  tests: z.boolean().default(true),
  /** Empty when the user named none. The generators then use a single field, or leave it to the framework. */
  fields: z.array(z.strictObject({ name: z.string(), type: z.enum(FIELD_TYPES), required: z.boolean() })).default([]),
});
export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;
export const fieldsOf = (req: GenerateRequest): readonly Field[] => (req.fields.length > 0 ? req.fields : [NAME_FIELD]);

/** For names that would give the framework a file it cannot read. */
export const refusedName = (name: string, why: string): UsageError =>
  new UsageError(`"${name}" can't be the name here, because ${why}.`, 'Choose a more specific name.');

/** A resource is two jobs. Native tools often do only the first. */
export type Capability = 'files' | 'register';

interface StrategyBase {
  readonly id: string;
  readonly covers: readonly Capability[];
  supports(req: GenerateRequest, ctx: AppContext): Promise<boolean>;
  plan(req: GenerateRequest, ctx: AppContext): Promise<Operation[]>;
}
/** Tier 1: the framework's own generator. */
export interface NativeStrategy extends StrategyBase {
  readonly tier: 1;
}
/** Tier 2: syntax-aware edits. */
export interface SyntaxStrategy extends StrategyBase {
  readonly tier: 2;
  readonly patcher: string;
}
/** Tier 3: templates and anchor comments. */
export interface TemplateStrategy extends StrategyBase {
  readonly tier: 3;
}
export type GeneratorStrategy = NativeStrategy | SyntaxStrategy | TemplateStrategy;

/** Tier 2 port. ts-morph implements it for TypeScript; ast-grep can for PHP, Ruby and Python. */
export interface SyntaxPatcher<Edit> {
  readonly id: string;
  readonly languages: readonly string[];
  apply(source: string, edit: Edit): PatchResult | Promise<PatchResult>;
}

/** Lowest tier wins separately for each capability; returns the chain to run in order. */
export async function resolveStrategies(
  all: readonly GeneratorStrategy[],
  req: GenerateRequest,
  ctx: AppContext,
): Promise<{ chain: GeneratorStrategy[]; uncovered: Capability[] }> {
  const open = new Set<Capability>(['files', 'register']);
  const chain: GeneratorStrategy[] = [];
  for (const s of [...all].sort((a, b) => a.tier - b.tier)) {
    if (!s.covers.some((c) => open.has(c)) || !(await s.supports(req, ctx))) continue;
    chain.push(s);
    for (const c of s.covers) open.delete(c);
  }
  // Files must exist before they can be registered.
  chain.sort((a, b) => Number(b.covers.includes('files')) - Number(a.covers.includes('files')));
  return { chain, uncovered: [...open] };
}
