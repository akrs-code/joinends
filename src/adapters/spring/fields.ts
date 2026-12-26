import { type Field, isWords, maxLength, STRING_MAX } from '../../core/contracts/field.js';
import { camel, pascal, snake } from '../_shared/names.js';

const TYPES = {
  string: 'String',
  text: 'String',
  integer: 'Integer',
  number: 'Double',
  boolean: 'Boolean',
  date: 'LocalDate',
  datetime: 'Instant',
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

const times = (fields: readonly Field[]): string[] => [
  ...(fields.some((f) => f.type === 'datetime') ? ['java.time.Instant'] : []),
  ...(fields.some((f) => f.type === 'date') ? ['java.time.LocalDate'] : []),
];

const importLines = (names: string[]): string => names.map((n) => `import ${n};\n`).join('');

function annotations(field: Field): string[] {
  if (!isWords(field)) return field.required ? ['@NotNull'] : [];
  // An empty text is as good as none, so fields that may be empty have no lower limit.
  return [
    ...(field.required ? ['@NotBlank'] : []),
    `@Size(max = ${field.type === 'string' ? String(STRING_MAX) : '10_000'})`,
  ];
}

function property(field: Field, jpa: boolean): string {
  const settings = [
    ...(field.required ? ['nullable = false'] : []),
    ...(field.type === 'text' ? [`length = ${maxLength(field).toLocaleString('en-US').replaceAll(',', '_')}`] : []),
  ];
  return `${jpa && settings.length > 0 ? `\t@Column(${settings.join(', ')})\n` : ''}\tprivate ${TYPES[field.type]} ${camel(field.name)};\n`;
}

function accessors(field: Field): string {
  const [type, name, cls] = [TYPES[field.type], camel(field.name), pascal(field.name)];
  return `\tpublic ${type} get${cls}() {\n\t\treturn ${name};\n\t}\n\n\tpublic void set${cls}(${type} ${name}) {\n\t\tthis.${name} = ${name};\n\t}\n`;
}

/** What the templates need to know about the fields. */
export function fieldData(fields: readonly Field[], store: 'postgres' | 'mysql' | 'sqlite' | 'mongo' | 'none') {
  const rules = [...new Set(fields.flatMap(annotations).map((a) => a.slice(1).split('(')[0] ?? ''))].sort();
  const java = importLines(times(fields));
  const params = fields.map((f) => [...annotations(f), TYPES[f.type], camel(f.name)].join(' '));
  return {
    usesColumn: fields.some((f) => f.required || f.type === 'text'),
    javaImports: java ? `${java}\n` : '',
    inputImports: [java, importLines(rules.map((r) => `jakarta.validation.constraints.${r}`))]
      .filter(Boolean)
      .join('\n'),
    properties: fields.map((f) => property(f, store !== 'mongo')).join('\n'),
    accessors: fields.map(accessors).join('\n'),
    input: params.length === 1 ? params[0] : `\n\t\t${params.join(',\n\t\t')}`,
    plain: fields.map((f) => `${TYPES[f.type]} ${camel(f.name)}`).join(', '),
    setters: fields.map((f) => `.set${pascal(f.name)}(input.${camel(f.name)}())`),
    ddl:
      store === 'mongo' || store === 'none'
        ? ''
        : fields.map((f) => `${snake(f.name)} ${SQL[store][f.type]}${f.required ? ' NOT NULL' : ''}`).join(',\n    '),
    required: fields.some((f) => f.required),
  };
}
