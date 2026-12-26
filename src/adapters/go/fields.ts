import { type Field, isWords, maxLength, sample } from '../../core/contracts/field.js';
import { camel, pascal, snake } from '../_shared/names.js';

type Store = 'postgres' | 'mysql' | 'sqlite' | 'mongo' | 'none';

/** Go writes "UserID", not "UserId". */
const goName = (field: Field): string =>
  pascal(field.name)
    .replace(/Id(?=$|[A-Z])/g, 'ID')
    .replace(/Url(?=$|[A-Z])/g, 'URL');

const TYPES = {
  string: 'string',
  text: 'string',
  integer: 'int32',
  number: 'float64',
  boolean: 'bool',
  date: 'web.Date',
  datetime: 'time.Time',
} as const;

const SQL: Record<'postgres' | 'mysql' | 'sqlite', Record<Field['type'], string>> = {
  postgres: {
    string: 'VARCHAR(255)',
    text: 'TEXT',
    integer: 'INTEGER',
    number: 'DOUBLE PRECISION',
    boolean: 'BOOLEAN',
    date: 'DATE',
    datetime: 'TIMESTAMPTZ',
  },
  mysql: {
    string: 'VARCHAR(255)',
    text: 'TEXT',
    integer: 'INT',
    number: 'DOUBLE',
    boolean: 'BOOLEAN',
    date: 'DATE',
    datetime: 'DATETIME(6)',
  },
  sqlite: {
    string: 'TEXT',
    text: 'TEXT',
    integer: 'INTEGER',
    number: 'REAL',
    boolean: 'BOOLEAN',
    date: 'DATE',
    datetime: 'DATETIME',
  },
};

const sqlColumn = (field: Field, store: keyof typeof SQL): string =>
  `${snake(field.name)} ${SQL[store][field.type]}${field.required ? ' NOT NULL' : ''}`;

/** Lines up the columns of a struct the way gofmt does. */
function struct(rows: [name: string, type: string, tag: string][]): string {
  const widest = (at: 0 | 1): number => Math.max(...rows.map((r) => r[at].length));
  return rows.map(([name, type, tag]) => `\t${name.padEnd(widest(0))} ${type.padEnd(widest(1))} \`${tag}\``).join('\n');
}

/** What the templates need to know about the fields. */
export function fieldData(fields: readonly Field[], store: Store) {
  const mongo = store === 'mongo';
  const tag = (field: Field): string => `${mongo ? `bson:"${camel(field.name)}" ` : ''}json:"${camel(field.name)}"`;
  // A pointer shows that a value was left out. For text, an empty value already does.
  const pointer = (field: Field): boolean => !field.required || !isWords(field);
  const columns = fields.map((f) => snake(f.name));
  const problems = fields.flatMap((f): string[] => {
    const at = `input.${goName(f)}`;
    const key = camel(f.name);
    if (!isWords(f)) return f.required ? [`case ${at} == nil:\n\t\treturn "${key} is required"`] : [];
    const words = f.required ? at : `*${at}`;
    const bad = `strings.TrimSpace(${words}) == "" || utf8.RuneCountInString(${words}) > ${maxLength(f)}`;
    return [
      `case ${f.required ? bad : `${at} != nil && (${bad})`}:\n\t\treturn "${key} must have 1 to ${maxLength(f)} characters"`,
    ];
  });
  return {
    names: fields.map(goName),
    model: struct([
      mongo
        ? ['ID', 'bson.ObjectID', 'bson:"_id,omitempty" json:"id"']
        : ['ID', store === 'none' ? 'string' : 'int64', 'json:"id"'],
      ...fields.map((f): [string, string, string] => [goName(f), `${f.required ? '' : '*'}${TYPES[f.type]}`, tag(f)]),
    ]),
    input: struct(
      fields.map((f): [string, string, string] => [goName(f), `${pointer(f) ? '*' : ''}${TYPES[f.type]}`, tag(f)]),
    ),
    columns,
    ddl: store === 'mongo' || store === 'none' ? [] : fields.map((f) => sqlColumn(f, store)),
    problems,
    checksWords: fields.some(isWords),
    times: fields.filter((f) => f.type === 'datetime').map(goName),
    usesTime: fields.some((f) => f.type === 'datetime'),
    usesDate: fields.some((f) => f.type === 'date'),
    /** Reads the input into the model. */
    copied: fields.map((f) => `${goName(f)}: ${pointer(f) && f.required ? '*' : ''}input.${goName(f)}`).join(', '),
    /** A request body for the tests. */
    body: (turn: number): string =>
      JSON.stringify(Object.fromEntries(fields.map((f) => [camel(f.name), sample(f, turn)]))),
    required: fields.some((f) => f.required),
  };
}
