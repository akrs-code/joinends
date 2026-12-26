import { IndentationText, Node, Project, QuoteKind } from 'ts-morph';
import type { PatchResult } from '../core/contracts/operations.js';

/** Adds an entry to the first array called `name` in a TypeScript file, such as the routes of a router. */
export function addToArray(source: string, name: string, entry: string, marker: string): PatchResult {
  if (source.includes(marker)) return { status: 'already-applied' };
  const project = new Project({
    useInMemoryFileSystem: true,
    manipulationSettings: {
      quoteKind: QuoteKind.Single,
      indentationText: IndentationText.TwoSpaces,
      useTrailingCommas: true,
    },
  });
  const file = project.createSourceFile('file.ts', source);
  const named = file
    .getDescendants()
    .find(
      (n) =>
        (Node.isPropertyAssignment(n) || Node.isVariableDeclaration(n)) &&
        n.getName() === name &&
        Node.isArrayLiteralExpression(n.getInitializer()),
    );
  const list =
    named && (Node.isPropertyAssignment(named) || Node.isVariableDeclaration(named))
      ? named.getInitializer()
      : undefined;
  if (!Node.isArrayLiteralExpression(list))
    return {
      status: 'cannot-apply',
      reason: `no array called "${name}" was found`,
      manualStep: `Add this to "${name}":\n${entry}`,
    };
  list.addElement(entry, { useNewLines: list.getElements().length === 0 || list.getText().includes('\n') });
  return { status: 'changed', content: file.getFullText() };
}
