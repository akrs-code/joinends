import { type Field, isWords, sample } from '../../core/contracts/field.js';
import { camel } from './names.js';

/** A field as a line of a TypeScript type. */
export function tsField(field: Field): string {
  const type =
    isWords(field) || field.type === 'date'
      ? 'string'
      : field.type === 'datetime'
        ? 'Date'
        : field.type === 'boolean'
          ? 'boolean'
          : 'number';
  return `${camel(field.name)}: ${type}${field.required ? '' : ' | null'};`;
}

/** A request body as code, e.g. "{ total: 9.5, status: 'first' }". */
export function jsBody(fields: readonly Field[], turn = 0): string {
  return `{ ${fields.map((f) => `${camel(f.name)}: ${JSON.stringify(sample(f, turn)).replaceAll('"', "'")}`).join(', ')} }`;
}

/** Names that Mongoose documents use themselves. */
export const MONGOOSE_NAMES = [
  'model',
  'on',
  'db',
  'mongoose',
  'increment',
  'is-modified',
  'validate-sync',
  'created-at',
  'updated-at',
];
