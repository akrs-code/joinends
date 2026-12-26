import { type Field, INTEGER_MAX, isWords, maxLength } from '../../core/contracts/field.js';
import { snake } from '../_shared/names.js';

const PYTHON = {
  string: 'str',
  text: 'str',
  integer: 'int',
  number: 'float',
  boolean: 'bool',
  date: 'dt.date',
  datetime: 'dt.datetime',
} as const;

/** Column types that SQLAlchemy would not choose by itself, or would choose too small. */
const COLUMN: Partial<Record<Field['type'], string>> = {
  string: 'String(255)',
  text: 'Text',
  number: 'Double',
  datetime: 'DateTime(timezone=True)',
};

function sqlalchemyColumn(field: Field): string {
  const type = PYTHON[field.type];
  const column = COLUMN[field.type];
  return `${snake(field.name)}: Mapped[${type}${field.required ? '' : ' | None'}]${column ? ` = mapped_column(${column})` : ''}`;
}

const sqlImports = (fields: readonly Field[]): string[] =>
  [...new Set(fields.flatMap((f) => COLUMN[f.type]?.split('(')[0] ?? []))].sort();

function pydanticField(field: Field, store: string): string {
  const limits = isWords(field)
    ? `Field(pattern=r"\\S", max_length=${maxLength(field)})`
    : field.type === 'integer'
      ? `Field(ge=-${INTEGER_MAX}, le=${INTEGER_MAX})`
      : '';
  const type =
    field.type === 'number'
      ? 'FiniteFloat'
      : field.type === 'date' && store !== 'sql'
        ? 'Day'
        : field.type === 'datetime'
          ? 'UtcDateTime'
          : PYTHON[field.type];
  const base = `${snake(field.name)}: ${type}`;
  if (field.required) return `${base}${limits ? ` = ${limits}` : ''}`;
  return `${base} | None = ${limits ? limits.replace('Field(', 'Field(default=None, ') : 'None'}`;
}

/** What the templates need to know about the fields. */
export function fieldData(fields: readonly Field[], store: string) {
  const has = (...types: Field['type'][]): boolean => fields.some((f) => types.includes(f.type));
  const imports = [
    'BaseModel',
    ...(store === 'sql' ? ['ConfigDict'] : []),
    ...(fields.some((f) => isWords(f) || f.type === 'integer') ? ['Field'] : []),
    ...(has('number') ? ['FiniteFloat'] : []),
    ...(has('datetime') ? ['AfterValidator'] : []),
    ...(has('date') && store !== 'sql' ? ['PlainSerializer'] : []),
  ];
  return {
    columns: fields.map(sqlalchemyColumn),
    sqlImports: sqlImports(fields).join(', '),
    dates: has('date', 'datetime'),
    pydantic: fields.map((f) => pydanticField(f, store)),
    pydanticImports: imports.sort().join(', '),
    day: has('date'),
    datetime: has('datetime'),
    required: fields.some((f) => f.required),
  };
}
