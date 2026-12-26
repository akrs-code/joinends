import { IndentationText, Node, type ObjectLiteralExpression, Project, QuoteKind } from 'ts-morph';
import type { PatchResult } from '../core/contracts/operations.js';

/** Finds the object that a config file passes to a function such as defineNuxtConfig(). `edit` returns false when it cannot do its work. */
export function editConfig(
  source: string,
  call: string,
  manualStep: string,
  edit: (options: ObjectLiteralExpression) => boolean,
): PatchResult {
  const indentationText = /^\t/m.test(source) ? IndentationText.Tab : IndentationText.TwoSpaces;
  const file = new Project({
    useInMemoryFileSystem: true,
    manipulationSettings: { quoteKind: QuoteKind.Single, indentationText, useTrailingCommas: true },
  }).createSourceFile('file.ts', source);
  const options = file
    .getDescendants()
    .filter(Node.isCallExpression)
    .find((c) => c.getExpression().getText() === call)
    ?.getArguments()[0];
  if (!Node.isObjectLiteralExpression(options) || !edit(options))
    return { status: 'cannot-apply', reason: `the settings in ${call}() look different than expected`, manualStep };
  const content = file.getFullText();
  return content === source ? { status: 'already-applied' } : { status: 'changed', content };
}

/** The object at a path such as ['runtimeConfig', 'public']. Missing ones are created. */
export function objectIn(parent: ObjectLiteralExpression, path: string[]): ObjectLiteralExpression | undefined {
  let current = parent;
  for (const name of path) {
    if (!current.getProperty(name)) current.addPropertyAssignment({ name, initializer: '{}' });
    const property = current.getProperty(name);
    const value = Node.isPropertyAssignment(property) ? property.getInitializer() : undefined;
    if (!Node.isObjectLiteralExpression(value)) return undefined;
    current = value;
  }
  return current;
}

/** Adds an entry to an array setting. */
export function addToSetting(parent: ObjectLiteralExpression, name: string, entry: string, first = false): boolean {
  const property = parent.getProperty(name) ?? parent.addPropertyAssignment({ name, initializer: '[]' });
  const list = Node.isPropertyAssignment(property) ? property.getInitializer() : undefined;
  if (!Node.isArrayLiteralExpression(list)) return false;
  if (list.getElements().some((e) => e.getText() === entry)) return true;
  list.insertElement(first ? 0 : list.getElements().length, entry, { useNewLines: list.getText().includes('\n') });
  return true;
}
