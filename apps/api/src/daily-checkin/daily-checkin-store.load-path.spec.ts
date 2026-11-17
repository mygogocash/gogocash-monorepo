import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseSync } from '@swc/core';

/**
 * #6744, from the #6743 review (F2): how `daily-checkin-store.providers.ts`
 * loads the two Postgres row adapters, pinned from its source.
 *
 * The API runs from the build (`node dist/main`). The build keeps `import()`
 * as Node's own (`ignoreDynamic` in `.swcrc`), and Node does not add the `.js`
 * of a compiled file, so an extensionless `import('./x')` cannot load the
 * adapter from `dist`. The build rewrites `src/...` paths in static imports
 * only, never inside `require()`, so a `require('src/...')` cannot load it
 * either. Jest turns `import()` into `require` and maps `src/...` itself, so
 * no other spec can see either mistake: both passed every spec and the
 * `require.cache` check, and stopped `DATA_STORE=postgres` from booting from
 * `dist` (the review's mutants O4 and O5). What loads from `dist` is a
 * relative `require` inside the factory, one for each adapter.
 *
 * The file is parsed with swc, so a comment never counts, and the type
 * `typeof import('./x')` after each `require` (a type, not a load) is told
 * apart from the call `import('./x')`. The file's own docblock names
 * `import()`, which a text search would take for a use.
 */

type Load = {
  readonly kind: 'require' | 'import()';
  /** The path the call passes; null when it is not a plain string. */
  readonly path: string | null;
  /** Whether a function surrounds the call (false at module scope). */
  readonly inFunction: boolean;
};

type AstNode = { readonly type?: string; readonly [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null;
}

const FUNCTION_NODES: ReadonlySet<string> = new Set([
  'ArrowFunctionExpression',
  'FunctionExpression',
  'FunctionDeclaration',
  'ClassMethod',
  'PrivateMethod',
  'Constructor',
  'MethodProperty',
  'GetterProperty',
  'SetterProperty',
]);

/** A string literal, or a template literal with no `${}`. */
function plainString(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === 'StringLiteral') return String(node.value);
  if (node.type === 'TemplateLiteral') {
    const expressions = node.expressions as unknown[];
    const quasis = node.quasis as AstNode[];
    if (expressions.length === 0 && quasis.length === 1) {
      return String(quasis[0].cooked ?? quasis[0].raw);
    }
  }
  return null;
}

/** Every `require(...)` and `import(...)` call in `text`, in source order. */
function loadsIn(text: string): Load[] {
  const ast = parseSync(text, {
    syntax: 'typescript',
    decorators: true,
  }) as unknown as AstNode;
  const found: Array<{ start: number; load: Load }> = [];
  const visit = (node: unknown, inFunction: boolean): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, inFunction);
      return;
    }
    if (!isNode(node)) return;
    const here =
      inFunction || (node.type !== undefined && FUNCTION_NODES.has(node.type));
    if (node.type === 'CallExpression' && isNode(node.callee)) {
      const callee = node.callee;
      const kind =
        callee.type === 'Import'
          ? 'import()'
          : callee.type === 'Identifier' && callee.value === 'require'
            ? 'require'
            : null;
      if (kind !== null) {
        const first = (node.arguments as AstNode[])[0];
        found.push({
          start: Number((node.span as { start: number }).start),
          load: {
            kind,
            path: plainString(isNode(first) ? first.expression : undefined),
            inFunction: here,
          },
        });
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'span') visit(child, here);
    }
  };
  visit(ast, false);
  return found.sort((a, b) => a.start - b.start).map((entry) => entry.load);
}

const CHECKIN_ADAPTER: Load = {
  kind: 'require',
  path: './daily-checkin.postgres.adapter',
  inFunction: true,
};
const POINT_ADAPTER: Load = {
  kind: 'require',
  path: '../point/point.postgres.adapter',
  inFunction: true,
};

/**
 * A small file shaped like the providers file: a comment that names
 * `import()`, then a factory for each adapter with its one `require` and the
 * type after it. It is only parsed. The faults below are planted in it, not in
 * the real file, so a fault in the real file fails the one test that reads it.
 */
const FIXTURE = `
/** Said in a comment: await import('./x') and require('src/x'). */
export const CHECKIN = {
  useFactory: async (pool: unknown) => {
    if (!usesPostgres()) return null;
    const { DailyCheckinPostgresAdapter } =
      require('./daily-checkin.postgres.adapter') as typeof import('./daily-checkin.postgres.adapter');
    return new DailyCheckinPostgresAdapter(pool);
  },
};
export const POINT = {
  useFactory: async (pool: unknown) => {
    if (!usesPostgres()) return null;
    const { PointPostgresAdapter } =
      require('../point/point.postgres.adapter') as typeof import('../point/point.postgres.adapter');
    return new PointPostgresAdapter(pool);
  },
};
`;

describe('the check-in store providers load the Postgres row adapters in a way the built API can', () => {
  it('loads exactly the two row adapters, each with one relative require inside its factory, and no import()', () => {
    const real = readFileSync(
      join(__dirname, 'daily-checkin-store.providers.ts'),
      'utf8',
    );
    expect(loadsIn(real)).toEqual([CHECKIN_ADAPTER, POINT_ADAPTER]);
  });

  it('the scan reads the fixture as it reads the real file, comment and types included', () => {
    expect(loadsIn(FIXTURE)).toEqual([CHECKIN_ADAPTER, POINT_ADAPTER]);
  });

  // Each fault is planted in a copy of the fixture, so the scan is shown to see
  // it, and the pin above to refuse the result.
  it.each([
    [
      'await import() of the check-in adapter (O4)',
      "require('./daily-checkin.postgres.adapter')",
      "(await import('./daily-checkin.postgres.adapter'))",
      [{ ...CHECKIN_ADAPTER, kind: 'import()' }, POINT_ADAPTER],
    ],
    [
      'await import() of the Point adapter (O4)',
      "require('../point/point.postgres.adapter')",
      "(await import('../point/point.postgres.adapter'))",
      [CHECKIN_ADAPTER, { ...POINT_ADAPTER, kind: 'import()' }],
    ],
    [
      'a src/ path for the Point adapter (O5)',
      "require('../point/point.postgres.adapter')",
      "require('src/point/point.postgres.adapter')",
      [
        CHECKIN_ADAPTER,
        { ...POINT_ADAPTER, path: 'src/point/point.postgres.adapter' },
      ],
    ],
    [
      'a src/ path for the check-in adapter (O5)',
      "require('./daily-checkin.postgres.adapter')",
      "require('src/daily-checkin/daily-checkin.postgres.adapter')",
      [
        {
          ...CHECKIN_ADAPTER,
          path: 'src/daily-checkin/daily-checkin.postgres.adapter',
        },
        POINT_ADAPTER,
      ],
    ],
    [
      'a path the scan cannot read',
      "require('./daily-checkin.postgres.adapter')",
      'require(adapterPath)',
      [{ ...CHECKIN_ADAPTER, path: null }, POINT_ADAPTER],
    ],
  ] as const)(
    '%s is seen, and the pin refuses it',
    (_name, from, to, loads) => {
      expect(FIXTURE.split(from).length).toBe(2);
      const planted = FIXTURE.split(from).join(to);
      expect(loadsIn(planted)).toEqual(loads);
      expect(loadsIn(planted)).not.toEqual([CHECKIN_ADAPTER, POINT_ADAPTER]);
    },
  );

  it('a third require, at module scope, is seen, and the pin refuses it', () => {
    const planted = `${FIXTURE}\nconst early = require('./daily-checkin.postgres.adapter');\n`;
    expect(loadsIn(planted)).toEqual([
      CHECKIN_ADAPTER,
      POINT_ADAPTER,
      { ...CHECKIN_ADAPTER, inFunction: false },
    ]);
  });

  it('a comment, a string and a type-only import() are not loads', () => {
    const text = [
      "// await import('./x') and require('src/x'), said in a comment",
      "/* import('./y') */",
      'const said = "import(\'./in-a-string\')";',
      "type Adapter = typeof import('./t');",
      "const cast = () => null as unknown as typeof import('./z');",
    ].join('\n');
    expect(loadsIn(text)).toEqual([]);
  });

  it('a template literal with no placeholder is a plain path', () => {
    expect(loadsIn('const a = () => require(`./a`);')).toEqual([
      { kind: 'require', path: './a', inFunction: true },
    ]);
  });
});
