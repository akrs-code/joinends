/** Plural words that at least one of the databases keeps for itself. */
const RESERVED = new Set([
  'databases',
  'groups',
  'keys',
  'lines',
  'references',
  'rows',
  'schemas',
  'columns',
  'windows',
  'ranks',
  'functions',
  'systems',
]);
export const isReservedTable = (table: string): boolean => RESERVED.has(table);
