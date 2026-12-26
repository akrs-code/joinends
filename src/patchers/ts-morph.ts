import {
  type ArrayLiteralExpression,
  IndentationText,
  Node,
  Project,
  QuoteKind,
  type SourceFile,
  SyntaxKind,
} from 'ts-morph';
import type { SyntaxPatcher } from '../core/contracts/generator.js';
import type { PatchResult } from '../core/contracts/operations.js';

export interface NestModuleEdit {
  array: 'imports' | 'providers' | 'controllers' | 'exports';
  /** What goes into the array, e.g. "DatabaseModule" or "TypeOrmModule.forFeature([Order])". */
  expression: string;
  imports: { name: string; from: string }[];
}

const squash = (s: string): string => s.replace(/\s+/g, '');

/** Adds an entry to an array in a NestJS @Module decorator, with its imports. */
export const nestModulePatcher: SyntaxPatcher<NestModuleEdit> = {
  id: 'ts-morph',
  languages: ['typescript'],
  apply(source, edit): PatchResult {
    const project = new Project({
      useInMemoryFileSystem: true,
      manipulationSettings: {
        quoteKind: QuoteKind.Single,
        indentationText: IndentationText.TwoSpaces,
        useTrailingCommas: true,
      },
    });
    const file = project.createSourceFile('module.ts', source);
    const cannot = (reason: string): PatchResult => ({
      status: 'cannot-apply',
      reason,
      manualStep: [
        ...edit.imports.map((i) => `import { ${i.name} } from '${i.from}';`),
        `then add ${edit.expression} to "${edit.array}" in @Module()`,
      ].join('\n'),
    });

    const decorator = file
      .getClasses()
      .flatMap((c) => c.getDecorators())
      .find((d) => d.getName() === 'Module');
    if (!decorator) return cannot('no class with a @Module() decorator was found');
    if (!decorator.getCallExpression()) return cannot('@Module is not called with an object');
    let options = decorator.getArguments()[0];
    if (!options) options = decorator.addArgument('{}');
    if (!Node.isObjectLiteralExpression(options)) return cannot('@Module() does not receive a plain object');

    let changed = false;
    let list: ArrayLiteralExpression | undefined;
    const property = options.getProperty(edit.array);
    if (!property) {
      options.addPropertyAssignment({ name: edit.array, initializer: '[]' });
      changed = true;
      list = options.getPropertyOrThrow(edit.array).getFirstDescendantByKindOrThrow(SyntaxKind.ArrayLiteralExpression);
    } else if (Node.isPropertyAssignment(property)) {
      const value = property.getInitializer();
      if (Node.isArrayLiteralExpression(value)) list = value;
    }
    if (!list) return cannot(`"${edit.array}" is not a plain array`);

    if (!list.getElements().some((e) => squash(e.getText()) === squash(edit.expression))) {
      const multiline = list.getText().includes('\n');
      list.addElement(edit.expression, { useNewLines: multiline });
      changed = true;
    }
    for (const wanted of edit.imports) changed = addImport(file, wanted) || changed;
    return changed ? { status: 'changed', content: file.getFullText() } : { status: 'already-applied' };
  },
};

/** Adds named imports to a TypeScript file. */
export function withImports(source: string, wanted: { name: string; from: string }[]): string {
  const file = new Project({
    useInMemoryFileSystem: true,
    manipulationSettings: { quoteKind: QuoteKind.Single },
  }).createSourceFile('file.ts', source);
  return wanted.map((w) => addImport(file, w)).includes(true) ? file.getFullText() : source;
}

/** Adds `import name from 'module'`, unless the file already has it. */
export function withDefaultImport(source: string, name: string, from: string): string {
  const file = new Project({
    useInMemoryFileSystem: true,
    manipulationSettings: { quoteKind: QuoteKind.Single },
  }).createSourceFile('file.ts', source);
  const all = file.getImportDeclarations();
  if (all.some((d) => d.getDefaultImport()?.getText() === name)) return source;
  file.insertImportDeclaration(0, { defaultImport: name, moduleSpecifier: from });
  return file.getFullText();
}

function addImport(file: SourceFile, wanted: { name: string; from: string }): boolean {
  const all = file.getImportDeclarations().filter((d) => !d.isTypeOnly());
  if (all.some((d) => d.getNamedImports().some((n) => (n.getAliasNode()?.getText() ?? n.getName()) === wanted.name)))
    return false;
  const same = all.find((d) => d.getModuleSpecifierValue() === wanted.from && !d.getNamespaceImport());
  if (same) same.addNamedImport(wanted.name);
  else
    file.insertImportDeclaration(all.length === 0 ? 0 : (all.at(-1)?.getChildIndex() ?? 0) + 1, {
      namedImports: [wanted.name],
      moduleSpecifier: wanted.from,
    });
  return true;
}
