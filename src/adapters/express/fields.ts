import { type Field, INTEGER_MAX, maxLength, STRING_MAX } from '../../core/contracts/field.js';
import { camel, snake } from '../_shared/names.js';

export type Dialect = 'postgresql' | 'mysql' | 'sqlite';

/** Drizzle's column builders: the function to import, and its settings. */
const COLUMNS: Record<Dialect, Record<Field['type'], [string, string?]>> = {
  postgresql: {
    string: ['varchar', `{ length: ${STRING_MAX} }`],
    text: ['text'],
    integer: ['integer'],
    number: ['doublePrecision'],
    boolean: ['boolean'],
    date: ['date', "{ mode: 'string' }"],
    datetime: ['timestamp', '{ withTimezone: true }'],
  },
  mysql: {
    string: ['varchar', `{ length: ${STRING_MAX} }`],
    text: ['text'],
    integer: ['int'],
    number: ['double'],
    boolean: ['boolean'],
    date: ['date', "{ mode: 'string' }"],
    datetime: ['datetime', '{ fsp: 3 }'],
  },
  sqlite: {
    string: ['text'],
    text: ['text'],
    integer: ['int'],
    number: ['real'],
    boolean: ['int', "{ mode: 'boolean' }"],
    date: ['text'],
    datetime: ['int', "{ mode: 'timestamp_ms' }"],
  },
};

export function drizzleColumn(field: Field, dialect: Dialect): { line: string; uses: string } {
  const [builder, settings] = COLUMNS[dialect][field.type];
  const key = camel(field.name);
  const column = snake(field.name);
  const args = [...(key === column ? [] : [`'${column}'`]), ...(settings ? [settings] : [])].join(', ');
  return { line: `${key}: ${builder}(${args})${field.required ? '.notNull()' : ''},`, uses: builder };
}

export function zodField(field: Field): string {
  const type = {
    string: `z.string().trim().min(1).max(${maxLength(field)})`,
    text: `z.string().trim().min(1).max(${maxLength(field)})`,
    integer: `z.int().min(-${INTEGER_MAX}).max(${INTEGER_MAX})`,
    number: 'z.number()',
    boolean: 'z.boolean()',
    date: 'z.iso.date()',
    datetime: 'z.iso.datetime({ offset: true }).transform((text) => new Date(text))',
  }[field.type];
  return `${camel(field.name)}: ${type}${field.required ? '' : '.nullable().default(null)'},`;
}

/** MongoDB has no type for a day without a time, so a day is kept as text. */
export function mongooseField(field: Field): string {
  const type = {
    string: 'String',
    text: 'String',
    integer: 'Number',
    number: 'Number',
    boolean: 'Boolean',
    date: 'String',
    datetime: 'Date',
  }[field.type];
  return `${camel(field.name)}: { type: ${type}${field.required ? ', required: true' : ''} },`;
}
