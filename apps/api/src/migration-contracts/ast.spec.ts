import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  exportsOf,
  importsOf,
  lineOf,
  parseSource,
  resolveSpecifier,
  textOf,
  topLevelConsts,
  walk,
} from '../../scripts/data-contracts/ast';

function callLines(source: string, file = 'x.ts'): number[] {
  const parsed = parseSource(file, source);
  const lines: number[] = [];
  walk(parsed.module, (node) => {
    if (node.type === 'CallExpression') {
      lines.push(lineOf(parsed, (node.span as { start: number }).start));
    }
  });
  return lines;
}

describe('data-contract AST helpers (#3044)', () => {
  it('reports exact lines after leading comments, multibyte text and a hashbang', () => {
    const source = [
      '#!/usr/bin/env node',
      '// ส่วนหัว comment',
      '/* block */',
      "const label = 'ไทย';",
      'run();',
      '',
      'again();',
    ].join('\n');
    expect(callLines(source, 'x.mjs')).toEqual([5, 7]);
  });

  it('keeps offsets exact across many parses in one process', () => {
    for (let i = 0; i < 5; i += 1) {
      expect(callLines('// lead\n\nfoo();\n')).toEqual([3]);
    }
  });

  it('slices the exact source text of a span', () => {
    const parsed = parseSource('x.ts', '// é\ndb.collection(NAMES.users);\n');
    let argument = '';
    walk(parsed.module, (node) => {
      if (node.type === 'CallExpression') {
        const [first] = node.arguments as {
          expression: { span: { start: number; end: number } };
        }[];
        argument = textOf(parsed, first!.expression.span);
      }
    });
    expect(argument).toBe('NAMES.users');
  });

  it('lists imports, exports and module-level consts', () => {
    const parsed = parseSource(
      'x.ts',
      [
        "import { a as b, c } from './x';",
        "import * as ns from 'pkg';",
        "import d from './d';",
        "export const E = 'e';",
        "const H = { collection: 'h' };",
        'export { H as Table };',
        "export { G } from './g';",
        'export class K {}',
        'function f() { const inner = 1; return inner; }',
      ].join('\n'),
    );
    expect([...importsOf(parsed).values()]).toEqual([
      { local: 'b', imported: 'a', source: './x' },
      { local: 'c', imported: 'c', source: './x' },
      { local: 'ns', imported: '*', source: 'pkg' },
      { local: 'd', imported: 'default', source: './d' },
    ]);
    expect(Object.fromEntries(exportsOf(parsed))).toEqual({
      E: { kind: 'local', local: 'E' },
      Table: { kind: 'local', local: 'H' },
      G: { kind: 'reexport', imported: 'G', source: './g' },
      K: { kind: 'local', local: 'K' },
    });
    expect([...topLevelConsts(parsed).keys()]).toEqual(['E', 'H']);
  });

  it('resolves relative and src/ specifiers to files, and packages to null', () => {
    const root = mkdtempSync(join(tmpdir(), 'ast-resolve-'));
    try {
      mkdirSync(join(root, 'src/a'), { recursive: true });
      writeFileSync(join(root, 'src/a/b.ts'), '');
      writeFileSync(join(root, 'src/a/index.ts'), '');
      const from = join(root, 'src/c.ts');
      expect(resolveSpecifier(from, './a/b', root)).toBe(
        join(root, 'src/a/b.ts'),
      );
      expect(resolveSpecifier(from, './a', root)).toBe(
        join(root, 'src/a/index.ts'),
      );
      expect(resolveSpecifier(from, 'src/a/b', root)).toBe(
        join(root, 'src/a/b.ts'),
      );
      expect(resolveSpecifier(from, 'mongoose', root)).toBeNull();
      expect(resolveSpecifier(from, './missing', root)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
