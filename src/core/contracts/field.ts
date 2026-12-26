import { UsageError } from '../errors.js';

export const FIELD_TYPES = ['string', 'text', 'integer', 'number', 'boolean', 'date', 'datetime'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** One field of a model, as in "total:number". */
export interface Field {
  /** Words joined by dashes. Each framework turns this into its own style. */
  readonly name: string;
  readonly type: FieldType;
  readonly required: boolean;
}

export const STRING_MAX = 255;
/** Fits the text column of every database, also when each character takes 4 bytes. */
export const TEXT_MAX = 10_000;
export const INTEGER_MAX = 2_147_483_647;

/** Other names people know these types by. */
const ALIASES: Record<string, FieldType> = {
  int: 'integer',
  float: 'number',
  double: 'number',
  bool: 'boolean',
  timestamp: 'datetime',
  str: 'string',
};

/**
 * Names that a database, a language or a framework keeps for itself. The list is the same for
 * every framework, so a name that works in one backend works in all of them.
 */
const TAKEN = new Set(
  [
    // SQL
    'add all alter analyze and any array as asc before between both by call cascade case change check collate column columns condition constraint continue convert create cross current cursor database databases declare default delayed delete desc describe distinct div drop dual each else end enclosed escaped except exists exit explain fetch for force foreign from full function generated grant group grouping groups having if ignore in index infile inner insert intersect interval into is join key keys kill lateral leading leave left like limit linear lines load lock loop match mod natural not null of offset on only optimize option optionally or order out outer over partition placing primary procedure purge range rank read reads recursive references regexp release rename repeat replace require resignal restrict return returning revoke right row rows schema select separator session show signal some spatial sql starting stored symmetric system table terminated then to trailing trigger true undo union unique unlock unsigned update usage use user using values variadic varying virtual when where while window with write xor zerofill',
    // Languages
    'abstract alias assert async await begin bool boolean break byte catch chan char class clone const debugger def defer defined del do double elif elsif ensure enum export extends false final finalize finally float func global go goto hash implements import instanceof int interface lambda let long map module native new next nil none nonlocal notify package pass private protected public raise redo rescue retry self short static strictfp struct super switch synchronized this throw throws transient try type typeof undef unless until var void volatile wait yield constructor prototype',
    // Classes that models are built on
    'id pk attributes changed clean collection connection copy dict dynamic emit errors fields fillable frozen get hidden init is-new json metadata method metaclass model objects populated registry reload save set transaction valid validate version object-id model-name full-clean from-orm hash-code to-string get-class to-json to-object',
  ]
    .join(' ')
    .split(' '),
);

const HINT = `Write fields as name:type, e.g. "total:number". Types: ${FIELD_TYPES.join(', ')}. Add ":optional" when a field may be empty, e.g. "note:text:optional".`;

export function parseFields(given: readonly string[]): Field[] {
  const fields = given.map(parseField);
  const twice = fields.find((f, i) => fields.findIndex((g) => g.name === f.name) !== i);
  if (twice) throw new UsageError(`The field "${twice.name}" is there twice.`);
  return fields;
}

function parseField(text: string): Field {
  const [name = '', typeName = '', extra, ...rest] = text.split(':');
  const optional = typeName.endsWith('?') || extra === 'optional';
  const word = typeName.replace(/\?$/, '').toLowerCase();
  if (rest.length > 0 || (extra !== undefined && extra !== 'optional' && extra !== 'required'))
    throw new UsageError(`"${text}" is not a field.`, HINT);
  if (!/^[A-Za-z][A-Za-z0-9]*([_-][A-Za-z][A-Za-z0-9]*)*$/.test(name)) {
    throw new UsageError(
      `"${name}" can't be the name of a field.`,
      'Use letters and digits, starting with a letter. Join words with a dash or an underscore, or write them as in dueDate.',
    );
  }
  const type = FIELD_TYPES.find((t) => t === word) ?? (Object.hasOwn(ALIASES, word) ? ALIASES[word] : undefined);
  if (!type) throw new UsageError(typeName ? `"${typeName}" is not a type of field.` : `"${text}" has no type.`, HINT);
  const key = name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replaceAll('_', '-')
    .toLowerCase();
  if (TAKEN.has(key)) {
    throw new UsageError(
      key === 'id'
        ? 'Every model already gets an id.'
        : `"${name}" can't be the name of a field, because a database or framework uses that word itself.`,
      key === 'id'
        ? 'Leave that field out.'
        : `Choose a more specific name, such as "${key === 'user' ? 'customer_name' : `${key.replaceAll('-', '_')}_value`}".`,
    );
  }
  return { name: key, type, required: !optional };
}

/** A valid value of each type, for the generated tests. */
export function sample(field: Field, turn = 0): string | number | boolean {
  switch (field.type) {
    case 'string':
      return turn === 0 ? 'first' : 'second';
    case 'text':
      return turn === 0 ? 'Some text' : 'Other text';
    case 'integer':
      return 3 + turn;
    case 'number':
      return 9.5 + turn;
    case 'boolean':
      return turn === 0;
    case 'date':
      return `2026-01-3${turn}`;
    case 'datetime':
      return `2026-01-3${turn}T08:00:00Z`;
  }
}

export const isWords = (f: Field): boolean => f.type === 'string' || f.type === 'text';
export const maxLength = (f: Field): number => (f.type === 'string' ? STRING_MAX : TEXT_MAX);
/** What a model holds when no fields were given. */
export const NAME_FIELD: Field = { name: 'name', type: 'string', required: true };

/** Refuses names that only one framework keeps for itself. */
export function refuseFields(fields: readonly Field[], names: readonly string[], why: string): void {
  const found = fields.find((f) => names.includes(f.name));
  if (found)
    throw new UsageError(
      `"${found.name.replaceAll('-', '_')}" can't be the name of a field here, because ${why}.`,
      'Leave it out, or choose another name.',
    );
}
