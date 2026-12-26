import { type Field, INTEGER_MAX, maxLength } from '../../core/contracts/field.js';
import { jsBody, tsField } from '../_shared/fields-js.js';
import { camel } from '../_shared/names.js';

/** Column types where TypeORM's own choice would be too small, or differs per database. */
function column(field: Field, dialect: string): string {
  const mysql = dialect === 'mysql';
  const type = {
    string: '',
    text: 'text',
    integer: '',
    number: mysql ? 'double' : dialect === 'postgres' ? 'double precision' : 'real',
    boolean: '',
    date: 'date',
    datetime: dialect === 'postgres' ? 'timestamptz' : 'datetime',
  }[field.type];
  // TypeScript's "string | null" tells TypeORM nothing, so the type is spelled out then.
  const plain = { string: 'varchar', integer: 'int', boolean: 'boolean' }[field.type as 'string'] ?? '';
  const settings = [
    ...(type || !field.required ? [`type: '${type || plain}'`] : []),
    ...(field.type === 'datetime' && mysql ? ['precision: 3'] : []),
    ...(field.required ? [] : ['nullable: true']),
  ];
  return settings.length > 0 ? `{ ${settings.join(', ')} }` : '';
}

/** MongoDB has no type for a day without a time, so a day is kept as text. */
function prop(field: Field): string {
  const type = {
    string: 'String',
    text: 'String',
    integer: 'Number',
    number: 'Number',
    boolean: 'Boolean',
    date: 'String',
    datetime: 'Date',
  }[field.type];
  return field.required ? '{ required: true }' : `{ type: ${type} }`;
}

function rules(field: Field): string[] {
  const max = `@MaxLength(${maxLength(field)})`;
  const checks = {
    string: ['@IsString()', '@Matches(/\\S/)', max],
    text: ['@IsString()', '@Matches(/\\S/)', max],
    integer: ['@IsInt()', `@Min(-${INTEGER_MAX})`, `@Max(${INTEGER_MAX})`],
    number: ['@IsNumber()'],
    boolean: ['@IsBoolean()'],
    date: ['@Matches(/^\\d{4}-\\d{2}-\\d{2}$/)', '@IsISO8601({ strict: true })'],
    datetime: ['@Type(() => Date)', '@IsDate()'],
  }[field.type];
  return [...(field.required ? [] : ['@IsOptional()']), ...checks];
}

/** What the templates need to know about the fields. */
export function fieldData(fields: readonly Field[], dialect: string) {
  const all = fields.map((f) => ({
    key: camel(f.name),
    ts: tsField(f).replace(/^\w+: |;$/g, ''),
    column: column(f, dialect),
    prop: prop(f),
    rules: rules(f),
  }));
  const names = new Set(all.flatMap((f) => f.rules).map((r) => /^@(\w+)/.exec(r)?.[1] ?? ''));
  const usesType = names.delete('Type');
  return {
    fields: all,
    usesType,
    rules: [...names].sort().join(', '),
    required: fields.some((f) => f.required),
    body: jsBody(fields),
  };
}
