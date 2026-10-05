/**
 * Shared swc parsing helpers for the data-contract generator (#3044).
 *
 * TypeScript 7's native port has no JS compiler API, so source facts (model
 * registrations, raw `.collection()` sites, constant names) come from
 * @swc/core's parser. Two swc quirks are handled here once:
 *
 * - Span offsets are UTF-8 byte positions, and `module.span.start` is the
 *   first token, not byte 0, so files that open with a comment would shift
 *   every line. Each parse prefixes a `0;` sentinel and measures offsets from
 *   it, which also holds when swc keeps counting across parses in one process.
 * - A hashbang line is rewritten to a comment of the same length so offsets
 *   stay exact.
 *
 * Nothing here executes or loads the files it parses.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { parseSync } from '@swc/core';
import type { Module } from '@swc/types';

export interface ParsedFile {
  /** Absolute path. */
  readonly file: string;
  readonly module: Module;
  /** Byte offset of the file's first byte in swc's span coordinates. */
  readonly base: number;
  /** Byte offset of each line start, ascending; line N starts at lineStarts[N-1]. */
  readonly lineStarts: readonly number[];
  readonly bytes: Buffer;
}

const SENTINEL = '0;';

export function parseSource(file: string, source: string): ParsedFile {
  const text = source.startsWith('#!') ? `//${source.slice(2)}` : source;
  const ext = extname(file);
  const typescript = ext === '.ts' || ext === '.tsx' || ext === '.mts';
  const module = parseSync(`${SENTINEL}${text}`, {
    syntax: typescript ? 'typescript' : 'ecmascript',
    ...(typescript
      ? { decorators: true, tsx: ext === '.tsx' }
      : { jsx: false, decorators: false }),
    target: 'es2022',
  });
  const sentinel = module.body[0];
  if (sentinel === undefined || sentinel.type !== 'ExpressionStatement') {
    throw new Error(`AST_SENTINEL_MISSING ${file}`);
  }
  const bytes = Buffer.from(text, 'utf8');
  const lineStarts = [0];
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x0a) lineStarts.push(i + 1);
  }
  return {
    file,
    module,
    base: sentinel.span.start + Buffer.byteLength(SENTINEL),
    lineStarts,
    bytes,
  };
}

export function parseFile(file: string): ParsedFile {
  return parseSource(file, readFileSync(file, 'utf8'));
}

/** 1-based line of a span position. */
export function lineOf(parsed: ParsedFile, position: number): number {
  const offset = position - parsed.base;
  let low = 0;
  let high = parsed.lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (parsed.lineStarts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/** Exact source text of a span. */
export function textOf(
  parsed: ParsedFile,
  span: { start: number; end: number },
): string {
  return parsed.bytes
    .subarray(span.start - parsed.base, span.end - parsed.base)
    .toString('utf8');
}

type AstNode = { type: string; [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

/**
 * Depth-first walk over every AST node. `visit` receives the node and its
 * ancestors (nearest last); return false to skip the node's children.
 */
export function walk(
  root: unknown,
  visit: (node: AstNode, ancestors: readonly AstNode[]) => boolean | void,
): void {
  const ancestors: AstNode[] = [];
  const step = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) step(item);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const node = isNode(value) ? value : null;
    if (node !== null) {
      if (visit(node, ancestors) === false) return;
      ancestors.push(node);
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'span' || key === 'ctxt') continue;
      if (typeof child === 'object' && child !== null) step(child);
    }
    if (node !== null) ancestors.pop();
  };
  step(root);
}

/** One import binding: `import { imported as local } from source`. */
export interface ImportBinding {
  readonly local: string;
  /** 'default', '*' for a namespace import, or the imported name. */
  readonly imported: string;
  readonly source: string;
}

export function importsOf(parsed: ParsedFile): Map<string, ImportBinding> {
  const out = new Map<string, ImportBinding>();
  for (const item of parsed.module.body) {
    if (item.type !== 'ImportDeclaration') continue;
    const source = item.source.value;
    for (const spec of item.specifiers) {
      if (spec.type === 'ImportSpecifier') {
        const imported = spec.imported ? spec.imported.value : spec.local.value;
        out.set(spec.local.value, {
          local: spec.local.value,
          imported,
          source,
        });
      } else if (spec.type === 'ImportDefaultSpecifier') {
        out.set(spec.local.value, {
          local: spec.local.value,
          imported: 'default',
          source,
        });
      } else {
        out.set(spec.local.value, {
          local: spec.local.value,
          imported: '*',
          source,
        });
      }
    }
  }
  return out;
}

/** Module-level `const NAME = <init>` declarations, exported or not. */
export function topLevelConsts(parsed: ParsedFile): Map<string, AstNode> {
  const out = new Map<string, AstNode>();
  for (const item of parsed.module.body) {
    const declaration =
      item.type === 'ExportDeclaration' ? item.declaration : item;
    if (
      declaration.type !== 'VariableDeclaration' ||
      declaration.kind !== 'const'
    ) {
      continue;
    }
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === 'Identifier' && declarator.init) {
        out.set(declarator.id.value, declarator.init as unknown as AstNode);
      }
    }
  }
  return out;
}

/** An export of this module: a local binding, or a re-export from another. */
export type ExportBinding =
  | { readonly kind: 'local'; readonly local: string }
  | {
      readonly kind: 'reexport';
      readonly imported: string;
      readonly source: string;
    };

export function exportsOf(parsed: ParsedFile): Map<string, ExportBinding> {
  const out = new Map<string, ExportBinding>();
  for (const item of parsed.module.body) {
    if (item.type === 'ExportDeclaration') {
      const declaration = item.declaration;
      if (declaration.type === 'VariableDeclaration') {
        for (const declarator of declaration.declarations) {
          if (declarator.id.type === 'Identifier') {
            out.set(declarator.id.value, {
              kind: 'local',
              local: declarator.id.value,
            });
          }
        }
      } else if (
        (declaration.type === 'ClassDeclaration' ||
          declaration.type === 'FunctionDeclaration') &&
        declaration.identifier
      ) {
        out.set(declaration.identifier.value, {
          kind: 'local',
          local: declaration.identifier.value,
        });
      }
    } else if (item.type === 'ExportNamedDeclaration') {
      for (const spec of item.specifiers) {
        if (spec.type !== 'ExportSpecifier') continue;
        const orig = spec.orig.value;
        const exported = spec.exported ? spec.exported.value : orig;
        out.set(
          exported,
          item.source
            ? { kind: 'reexport', imported: orig, source: item.source.value }
            : { kind: 'local', local: orig },
        );
      }
    }
  }
  return out;
}

const RESOLVE_SUFFIXES = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.js',
  '.mjs',
  '.cjs',
  '/index.ts',
  '/index.js',
];

/**
 * Resolves a relative or apps/api `src/...` specifier to a file, or null for
 * a package import. `apiRoot` is the apps/api directory (tsconfig baseUrl).
 */
export function resolveSpecifier(
  fromFile: string,
  specifier: string,
  apiRoot: string,
): string | null {
  let base: string;
  if (specifier.startsWith('.')) base = resolve(dirname(fromFile), specifier);
  else if (specifier.startsWith('src/')) base = join(apiRoot, specifier);
  else return null;
  for (const suffix of RESOLVE_SUFFIXES) {
    const candidate = `${base}${suffix}`;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}
