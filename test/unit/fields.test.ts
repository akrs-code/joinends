import { describe, expect, it } from 'vitest';
import { parseFields } from '../../src/core/contracts/field.js';

describe('fields', () => {
  it('reads types, their other names, and optional ones', () =>
    expect(parseFields(['total:number', 'count:int', 'note:text:optional', 'due-date:date?'])).toMatchObject([
      { name: 'total', type: 'number', required: true },
      { name: 'count', type: 'integer', required: true },
      { type: 'text', required: false },
      { type: 'date', required: false },
    ]));
  it.each([
    ['no type', 'total'],
    ['an unknown type', 'total:money'],
    ['an odd ending', 'total:number:maybe'],
    ['a name every table has', 'id:number'],
    ['a bad name', '1st:number'],
  ])('refuses %s', (_why, field) => expect(() => parseFields([field])).toThrow());
  it('refuses the same name twice, however it is written', () =>
    expect(() => parseFields(['due_date:date', 'dueDate:date'])).toThrow());
});
