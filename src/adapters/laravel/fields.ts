import { type Field, INTEGER_MAX, maxLength, sample } from '../../core/contracts/field.js';
import { camel, snake } from '../_shared/names.js';

const COLUMN = {
  string: 'string',
  text: 'text',
  integer: 'integer',
  number: 'double',
  boolean: 'boolean',
  date: 'date',
  datetime: 'dateTime',
} as const;
const CAST: Partial<Record<Field['type'], string>> = {
  integer: 'integer',
  number: 'float',
  boolean: 'boolean',
  date: 'date:Y-m-d',
  datetime: 'datetime',
};

function rules(field: Field): string[] {
  return {
    string: ["'string'", `'max:${maxLength(field)}'`],
    text: ["'string'", `'max:${maxLength(field)}'`],
    integer: ["'integer'", `'between:-${INTEGER_MAX},${INTEGER_MAX}'`],
    number: ["'numeric'"],
    boolean: ["'boolean'"],
    date: ["'date_format:Y-m-d'"],
    datetime: ["'date'"],
  }[field.type];
}

const phpBody = (fields: readonly Field[], turn: number): string =>
  `[${fields.map((f) => `'${snake(f.name)}' => ${JSON.stringify(sample(f, turn)).replaceAll('"', "'")}`).join(', ')}]`;

/** What the templates need to know about the fields. */
export function fieldData(fields: readonly Field[]) {
  const rule = (f: Field, first: string[]): string =>
    `'${snake(f.name)}' => [${[...first, f.required ? "'required'" : "'nullable'", ...rules(f)].join(', ')}],`;
  return {
    columns: fields.map((f) => `$table->${COLUMN[f.type]}('${snake(f.name)}')${f.required ? '' : '->nullable()'};`),
    keys: fields.map((f) => `'${snake(f.name)}'`).join(', '),
    casts: fields.flatMap((f) => (CAST[f.type] ? [`'${snake(f.name)}' => '${CAST[f.type]}',`] : [])),
    times: fields.filter((f) => f.type === 'datetime').map((f) => camel(f.name)),
    storeRules: fields.map((f) => rule(f, [])),
    updateRules: fields.map((f) => rule(f, ["'sometimes'"])),
    body: phpBody(fields, 0),
    changed: phpBody(fields, 1),
    required: fields.some((f) => f.required),
  };
}
