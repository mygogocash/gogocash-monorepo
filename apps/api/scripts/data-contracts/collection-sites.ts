/**
 * Raw `.collection(name)` site scanner for the data-contract generator (#3044).
 *
 * Code that bypasses Mongoose models reaches collections through
 * `<db>.collection(name)`. Each such call is a site. The scanner resolves the
 * argument statically where the rules below allow it, and every site it cannot
 * resolve must be explained by `packages/db/contracts/raw-collection-allowlist.json`.
 *
 * Scope: `.ts` files under `apps/api/src`; `.ts`, `.mjs`, `.cjs` and `.js`
 * files under `apps/api/scripts` and the repo-root `scripts`. Skipped:
 * `node_modules`, hidden directories (local probe output, never tracked
 * source), `*.spec.ts` and `*.test.*`. `apps/api/test` lies outside these
 * roots. Shell scripts are out of scope: they name collections inside mongosh
 * strings, which a JavaScript parser cannot read.
 *
 * Resolution, in order:
 * - `literal`: a string literal or an expression-free template.
 * - `const`: an identifier bound to a module or block-scoped `const` string.
 * - `imported-const`: an identifier imported from a relative or `src/` file
 *   that exports a const string, following at most one re-export hop.
 * - `const-member`: `X.prop` or `X['prop']` where X is a const object literal
 *   (same file or one import away) with a string-literal `prop`.
 * - `dynamic`: anything else, including parameters, `let`/`var`, loop
 *   variables and computed values.
 *
 * Nothing here executes the files it reads.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

import {
  exportsOf,
  importsOf,
  lineOf,
  parseFile,
  parseSource,
  resolveSpecifier,
  textOf,
  topLevelConsts,
  walk,
  type ImportBinding,
  type ParsedFile,
} from './ast';

export type CollectionSiteKind =
  'literal' | 'const' | 'imported-const' | 'const-member' | 'dynamic';

export interface CollectionSite {
  /** Repo-relative path with forward slashes. */
  readonly file: string;
  /** 1-based line of the `.collection` property. */
  readonly line: number;
  readonly kind: CollectionSiteKind;
  /** Resolved collection name; null for a dynamic site. */
  readonly name: string | null;
  /** Exact source text of the argument. */
  readonly argument: string;
}

export interface RawAllowlistEntry {
  readonly file: string;
  readonly argument: string;
  readonly count: number;
  /** Every name the sites can reach (sorted, unique), or 'unbounded'. */
  readonly names: readonly string[] | 'unbounded';
  readonly reason: string;
}

export interface RawAllowlist {
  readonly version: 1;
  readonly entries: readonly RawAllowlistEntry[];
}

export type AllowlistFindingCode =
  | 'ALLOWLIST_COUNT_MISMATCH'
  | 'ALLOWLIST_DUPLICATE_ENTRY'
  | 'ALLOWLIST_ENTRY_WITHOUT_SITES'
  | 'DYNAMIC_SITE_NOT_ALLOWLISTED';

export interface AllowlistFinding {
  readonly code: AllowlistFindingCode;
  readonly file: string;
  readonly argument: string;
  readonly message: string;
}

export interface AllowlistCheck {
  /** Collection name to the sites that can reach it, sorted by name. */
  readonly names: Map<string, CollectionSite[]>;
  readonly findings: AllowlistFinding[];
}

const RAW_ALLOWLIST_PATH =
  'packages/db/contracts/raw-collection-allowlist.json';

const SCAN_ROOTS: readonly {
  readonly dir: string;
  readonly extensions: readonly string[];
}[] = [
  { dir: 'apps/api/src', extensions: ['.ts'] },
  { dir: 'apps/api/scripts', extensions: ['.ts', '.mjs', '.cjs', '.js'] },
  { dir: 'scripts', extensions: ['.mjs', '.cjs', '.js', '.ts'] },
];

const EXCLUDED_FILE = /\.spec\.ts$|\.test\.[^/]+$/;

/**
 * The #3045 capture probes create synthetic namespaces on a throwaway
 * loopback replica set (the harness refuses any other target), so their
 * `.collection()` sites never name a real collection and must not become
 * contracts or allowlist entries.
 */
const EXCLUDED_DIR = 'scripts/migration/capture-probes/';

export type AstNode = { type: string; [key: string]: unknown };
type Span = { start: number; end: number };

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ClassMethod',
  'PrivateMethod',
  'Constructor',
  'MethodProperty',
  'GetterProperty',
  'SetterProperty',
]);

/** Wrappers that do not change an expression's runtime value. */
const TRANSPARENT_TYPES = new Set([
  'ParenthesisExpression',
  'TsAsExpression',
  'TsConstAssertion',
  'TsSatisfiesExpression',
  'TsTypeAssertion',
  'TsNonNullExpression',
]);

function asNode(value: unknown): AstNode | null {
  return typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string'
    ? (value as AstNode)
    : null;
}

export function unwrap(value: unknown): AstNode | null {
  let node = asNode(value);
  while (node !== null && TRANSPARENT_TYPES.has(node.type)) {
    node = asNode(node.expression);
  }
  return node;
}

function spanOf(node: AstNode): Span {
  return node.span as Span;
}

/** The string value of a literal or expression-free template, else null. */
function stringOf(value: unknown): string | null {
  const node = unwrap(value);
  if (node === null) return null;
  if (node.type === 'StringLiteral') return node.value as string;
  if (node.type === 'TemplateLiteral') {
    const expressions = node.expressions as unknown[];
    const quasis = node.quasis as { cooked?: string | null }[];
    if (expressions.length === 0 && quasis.length === 1) {
      return typeof quasis[0]!.cooked === 'string' ? quasis[0]!.cooked : null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Scope lookup
// ---------------------------------------------------------------------------

export type Binding =
  | { readonly kind: 'const'; readonly init: unknown }
  | { readonly kind: 'import'; readonly binding: ImportBinding }
  | { readonly kind: 'other' };

const OTHER: Binding = { kind: 'other' };

function patternBinds(pattern: unknown, name: string): boolean {
  const node = asNode(pattern);
  if (node === null) return false;
  switch (node.type) {
    case 'Identifier':
      return node.value === name;
    case 'Parameter':
      return patternBinds(node.pat, name);
    case 'TsParameterProperty':
      return patternBinds(node.param, name);
    case 'AssignmentPattern':
      return patternBinds(node.left, name);
    case 'RestElement':
      return patternBinds(node.argument, name);
    case 'ArrayPattern':
      return (node.elements as unknown[]).some((element) =>
        patternBinds(element, name),
      );
    case 'ObjectPattern':
      return (node.properties as AstNode[]).some((property) => {
        if (property.type === 'KeyValuePatternProperty') {
          return patternBinds(property.value, name);
        }
        if (property.type === 'AssignmentPatternProperty') {
          return patternBinds(property.key, name);
        }
        return patternBinds(property, name);
      });
    default:
      return false;
  }
}

function declarationBinding(
  statement: AstNode,
  name: string,
  imports: Map<string, ImportBinding> | null,
): Binding | null {
  switch (statement.type) {
    case 'ExportDeclaration':
      return declarationBinding(statement.declaration as AstNode, name, null);
    case 'VariableDeclaration':
      for (const declarator of statement.declarations as AstNode[]) {
        if (!patternBinds(declarator.id, name)) continue;
        const id = declarator.id as AstNode;
        return statement.kind === 'const' &&
          id.type === 'Identifier' &&
          declarator.init
          ? { kind: 'const', init: declarator.init }
          : OTHER;
      }
      return null;
    case 'FunctionDeclaration':
    case 'ClassDeclaration':
      return patternBinds(statement.identifier, name) ? OTHER : null;
    case 'TsEnumDeclaration':
    case 'TsModuleDeclaration':
      return patternBinds(statement.id, name) ? OTHER : null;
    case 'ImportDeclaration': {
      const binding = imports?.get(name);
      return binding !== undefined &&
        (statement.specifiers as AstNode[]).some((spec) =>
          patternBinds(spec.local, name),
        )
        ? { kind: 'import', binding }
        : null;
    }
    default:
      return null;
  }
}

function statementsOf(node: AstNode): AstNode[] | null {
  switch (node.type) {
    case 'Module':
    case 'TsModuleBlock':
      return node.body as AstNode[];
    case 'BlockStatement':
    case 'FunctionBody':
      return node.stmts as AstNode[];
    case 'SwitchCase':
      return node.consequent as AstNode[];
    default:
      return null;
  }
}

function functionParams(node: AstNode): unknown[] {
  if (Array.isArray(node.params)) return node.params as unknown[];
  if (node.param !== undefined) return [node.param];
  const fn = node.function as { params?: unknown[] } | undefined;
  return fn?.params ?? [];
}

/** True when a `var` anywhere in `root` (outside nested functions) binds name. */
function hoistedVarBinds(root: unknown, name: string): boolean {
  let found = false;
  walk(root, (node) => {
    if (found || FUNCTION_TYPES.has(node.type)) return false;
    if (
      node.type === 'VariableDeclaration' &&
      node.kind === 'var' &&
      (node.declarations as AstNode[]).some((declarator) =>
        patternBinds(declarator.id, name),
      )
    ) {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

/** The nearest binding of `name` visible from a node with these ancestors. */
export function lookupBinding(
  name: string,
  ancestors: readonly AstNode[],
  imports: Map<string, ImportBinding>,
): Binding | null {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const scope = ancestors[i]!;
    const statements = statementsOf(scope);
    if (statements !== null) {
      for (const statement of statements) {
        const binding = declarationBinding(
          statement,
          name,
          scope.type === 'Module' ? imports : null,
        );
        if (binding !== null) return binding;
      }
      if (scope.type === 'Module' && hoistedVarBinds(scope.body, name)) {
        return OTHER;
      }
      continue;
    }
    switch (scope.type) {
      case 'ForStatement': {
        const init = asNode(scope.init);
        if (init !== null && declarationBinding(init, name, null)) return OTHER;
        break;
      }
      case 'ForOfStatement':
      case 'ForInStatement':
        if (declarationBinding(scope.left as AstNode, name, null)) return OTHER;
        break;
      case 'CatchClause':
        if (patternBinds(scope.param, name)) return OTHER;
        break;
      default:
        if (FUNCTION_TYPES.has(scope.type)) {
          if (
            functionParams(scope).some((param) => patternBinds(param, name))
          ) {
            return OTHER;
          }
          if (
            scope.type === 'FunctionExpression' &&
            patternBinds(scope.identifier, name)
          ) {
            return OTHER;
          }
          const body =
            scope.body ??
            (scope.function as { body?: unknown } | undefined)?.body;
          if (body !== undefined && hoistedVarBinds(body, name)) return OTHER;
        }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cross-file resolution
// ---------------------------------------------------------------------------

class Resolver {
  private readonly parsed = new Map<string, ParsedFile | null>();

  constructor(private readonly apiRoot: string) {}

  load(file: string): ParsedFile | null {
    if (!this.parsed.has(file)) {
      let result: ParsedFile | null = null;
      try {
        result = parseFile(file);
      } catch {
        // An unreadable import target only makes the site dynamic, which the
        // allowlist must then explain.
        result = null;
      }
      this.parsed.set(file, result);
    }
    return this.parsed.get(file)!;
  }

  remember(parsed: ParsedFile): void {
    this.parsed.set(parsed.file, parsed);
  }

  /** The init of the const an import binding refers to, or null. */
  importedInit(binding: ImportBinding, fromFile: string): unknown {
    if (binding.imported === '*' || binding.imported === 'default') return null;
    const target = resolveSpecifier(fromFile, binding.source, this.apiRoot);
    return target === null
      ? null
      : this.exportedInit(target, binding.imported, 1);
  }

  private exportedInit(file: string, exported: string, hops: number): unknown {
    const parsed = this.load(file);
    if (parsed === null) return null;
    const binding = exportsOf(parsed).get(exported);
    if (binding === undefined) return null;
    if (binding.kind === 'reexport') {
      if (hops === 0) return null;
      const target = resolveSpecifier(file, binding.source, this.apiRoot);
      return target === null
        ? null
        : this.exportedInit(target, binding.imported, hops - 1);
    }
    const init = topLevelConsts(parsed).get(binding.local);
    if (init !== undefined) return init;
    // `import { X } from './a'; export { X };` is the same re-export hop.
    const imported = importsOf(parsed).get(binding.local);
    if (imported === undefined || hops === 0) return null;
    if (imported.imported === '*' || imported.imported === 'default')
      return null;
    const target = resolveSpecifier(file, imported.source, this.apiRoot);
    return target === null
      ? null
      : this.exportedInit(target, imported.imported, hops - 1);
  }
}

/** Last-writer-wins value of a string property; null when unknown. */
function objectStringProperty(object: AstNode, prop: string): string | null {
  let value: string | null = null;
  for (const property of object.properties as AstNode[]) {
    if (property.type === 'SpreadElement') {
      value = null;
      continue;
    }
    const key = asNode(property.key);
    if (property.type === 'Identifier') {
      if (property.value === prop) value = null;
      continue;
    }
    if (key === null) continue;
    if (key.type === 'Computed') {
      value = null;
      continue;
    }
    const keyName =
      key.type === 'Identifier' || key.type === 'StringLiteral'
        ? (key.value as string)
        : null;
    if (keyName !== prop) continue;
    value =
      property.type === 'KeyValueProperty' ? stringOf(property.value) : null;
  }
  return value;
}

export function memberPropName(member: AstNode): string | null {
  const property = member.property as AstNode;
  if (property.type === 'Identifier') return property.value as string;
  if (property.type === 'Computed') return stringOf(property.expression);
  return null;
}

interface Resolution {
  readonly kind: CollectionSiteKind;
  readonly name: string | null;
}

const DYNAMIC: Resolution = { kind: 'dynamic', name: null };

function resolveArgument(
  argument: AstNode,
  ancestors: readonly AstNode[],
  parsed: ParsedFile,
  imports: Map<string, ImportBinding>,
  resolver: Resolver,
): Resolution {
  const literal = stringOf(argument);
  if (literal !== null) return { kind: 'literal', name: literal };
  const node = unwrap(argument);
  if (node === null) return DYNAMIC;

  if (node.type === 'Identifier') {
    const binding = lookupBinding(node.value as string, ancestors, imports);
    if (binding?.kind === 'const') {
      const name = stringOf(binding.init);
      return name === null ? DYNAMIC : { kind: 'const', name };
    }
    if (binding?.kind === 'import') {
      const name = stringOf(
        resolver.importedInit(binding.binding, parsed.file),
      );
      return name === null ? DYNAMIC : { kind: 'imported-const', name };
    }
    return DYNAMIC;
  }

  if (node.type === 'MemberExpression') {
    const object = unwrap(node.object);
    const prop = memberPropName(node);
    if (object?.type !== 'Identifier' || prop === null) return DYNAMIC;
    const binding = lookupBinding(object.value as string, ancestors, imports);
    let init: unknown = null;
    if (binding?.kind === 'const') init = binding.init;
    else if (binding?.kind === 'import') {
      init = resolver.importedInit(binding.binding, parsed.file);
    }
    const literalObject = unwrap(init);
    if (literalObject?.type !== 'ObjectExpression') return DYNAMIC;
    const name = objectStringProperty(literalObject, prop);
    return name === null ? DYNAMIC : { kind: 'const-member', name };
  }

  return DYNAMIC;
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

function listFiles(dir: string, extensions: readonly string[]): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(path, extensions));
    else if (
      entry.isFile() &&
      extensions.includes(extname(entry.name)) &&
      !EXCLUDED_FILE.test(entry.name)
    ) {
      out.push(path);
    }
  }
  return out;
}

export function calleeMember(callee: unknown): AstNode | null {
  let node = asNode(callee);
  while (
    node !== null &&
    (node.type === 'OptionalChainingExpression' ||
      node.type === 'ParenthesisExpression' ||
      node.type === 'TsNonNullExpression')
  ) {
    node = asNode(
      node.type === 'OptionalChainingExpression' ? node.base : node.expression,
    );
  }
  return node?.type === 'MemberExpression' ? node : null;
}

function sitesOfFile(
  parsed: ParsedFile,
  file: string,
  resolver: Resolver,
): (CollectionSite & { readonly position: number })[] {
  const imports = importsOf(parsed);
  const out: (CollectionSite & { readonly position: number })[] = [];
  walk(parsed.module, (node, ancestors) => {
    if (node.type !== 'CallExpression') return;
    const member = calleeMember(node.callee);
    if (member === null || memberPropName(member) !== 'collection') return;
    const args = node.arguments as { spread: unknown; expression: AstNode }[];
    if (args.length !== 1) return;
    const [arg] = args;
    const property = member.property as AstNode;
    const text = textOf(parsed, spanOf(arg!.expression));
    const resolution = arg!.spread
      ? DYNAMIC
      : resolveArgument(arg!.expression, ancestors, parsed, imports, resolver);
    out.push({
      file,
      line: lineOf(parsed, spanOf(property).start),
      kind: resolution.kind,
      name: resolution.name,
      argument: arg!.spread ? `...${text}` : text,
      position: spanOf(property).start - parsed.base,
    });
  });
  return out;
}

/** Every raw `.collection(name)` site in scope, sorted by file then position. */
export function scanCollectionSites(repoRoot: string): CollectionSite[] {
  const resolver = new Resolver(join(repoRoot, 'apps/api'));
  const found: (CollectionSite & { readonly position: number })[] = [];
  for (const root of SCAN_ROOTS) {
    for (const path of listFiles(join(repoRoot, root.dir), root.extensions)) {
      const source = readFileSync(path, 'utf8');
      if (!source.includes('collection')) continue;
      const file = relative(repoRoot, path).split(sep).join('/');
      if (file.startsWith(EXCLUDED_DIR)) continue;
      let parsed: ParsedFile;
      try {
        parsed = parseSource(path, source);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`RAW_SCAN_PARSE_ERROR ${file}: ${message}`);
      }
      resolver.remember(parsed);
      found.push(...sitesOfFile(parsed, file, resolver));
    }
  }
  found.sort((a, b) => compareText(a.file, b.file) || a.position - b.position);
  return found.map(({ file, line, kind, name, argument }) => ({
    file,
    line,
    kind,
    name,
    argument,
  }));
}

// ---------------------------------------------------------------------------
// Allowlist
// ---------------------------------------------------------------------------

const ENTRY_KEYS = ['file', 'argument', 'count', 'names', 'reason'];

function invalid(detail: string): never {
  throw new Error(`RAW_ALLOWLIST_INVALID ${detail}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Validates the allowlist JSON shape; throws RAW_ALLOWLIST_INVALID. */
export function parseRawAllowlist(value: unknown): RawAllowlist {
  if (!isRecord(value)) invalid('root must be an object');
  const extraRoot = Object.keys(value).filter(
    (key) => key !== 'version' && key !== 'entries',
  );
  if (extraRoot.length > 0)
    invalid(`unknown root keys ${extraRoot.join(', ')}`);
  if (value.version !== 1) invalid('version must be 1');
  if (!Array.isArray(value.entries)) invalid('entries must be an array');
  value.entries.forEach((entry: unknown, index) => {
    const at = `entries[${index}]`;
    if (!isRecord(entry)) invalid(`${at} must be an object`);
    const extra = Object.keys(entry).filter((key) => !ENTRY_KEYS.includes(key));
    if (extra.length > 0) invalid(`${at} has unknown keys ${extra.join(', ')}`);
    if (!nonEmptyString(entry.file))
      invalid(`${at}.file must be a non-empty string`);
    if (!nonEmptyString(entry.argument)) {
      invalid(`${at}.argument must be a non-empty string`);
    }
    if (!Number.isInteger(entry.count) || (entry.count as number) < 1) {
      invalid(`${at}.count must be a positive integer`);
    }
    if (!nonEmptyString(entry.reason))
      invalid(`${at}.reason must be a non-empty string`);
    const names = entry.names;
    if (names === 'unbounded') return;
    if (
      !Array.isArray(names) ||
      names.length === 0 ||
      !names.every(nonEmptyString)
    ) {
      invalid(`${at}.names must be "unbounded" or a non-empty string array`);
    }
    for (let i = 1; i < names.length; i += 1) {
      if (!((names[i - 1] as string) < (names[i] as string))) {
        invalid(`${at}.names must be sorted and unique`);
      }
    }
  });
  return value as unknown as RawAllowlist;
}

export function loadRawAllowlist(repoRoot: string): RawAllowlist {
  const path = join(repoRoot, RAW_ALLOWLIST_PATH);
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    invalid(`${RAW_ALLOWLIST_PATH}: ${message}`);
  }
  return parseRawAllowlist(value);
}

/** Code-unit order, independent of locale. */
const compareText = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const keyOf = (file: string, argument: string): string =>
  JSON.stringify([file, argument]);

const describeSites = (sites: readonly CollectionSite[]): string =>
  sites.map((entry) => `${entry.file}:${entry.line}`).join(', ');

/**
 * Matches dynamic sites to allowlist entries by (file, argument) and collects
 * every name the scanned code can reach.
 */
export function checkAllowlist(
  sites: readonly CollectionSite[],
  allowlist: RawAllowlist,
): AllowlistCheck {
  const findings: AllowlistFinding[] = [];
  const dynamicByKey = new Map<string, CollectionSite[]>();
  for (const entry of sites) {
    if (entry.kind !== 'dynamic') continue;
    const key = keyOf(entry.file, entry.argument);
    const group = dynamicByKey.get(key);
    if (group === undefined) dynamicByKey.set(key, [entry]);
    else group.push(entry);
  }

  const entriesByKey = new Map<string, RawAllowlistEntry>();
  for (const entry of allowlist.entries) {
    const key = keyOf(entry.file, entry.argument);
    if (entriesByKey.has(key)) {
      findings.push({
        code: 'ALLOWLIST_DUPLICATE_ENTRY',
        file: entry.file,
        argument: entry.argument,
        message: `More than one allowlist entry for ${entry.file} argument ${entry.argument}.`,
      });
      continue;
    }
    entriesByKey.set(key, entry);
    const group = dynamicByKey.get(key);
    if (group === undefined) {
      findings.push({
        code: 'ALLOWLIST_ENTRY_WITHOUT_SITES',
        file: entry.file,
        argument: entry.argument,
        message: `No dynamic site in ${entry.file} has argument ${entry.argument}; remove or update the entry.`,
      });
    } else if (group.length !== entry.count) {
      findings.push({
        code: 'ALLOWLIST_COUNT_MISMATCH',
        file: entry.file,
        argument: entry.argument,
        message: `Allowlist count ${entry.count} but ${group.length} dynamic sites: ${describeSites(group)}.`,
      });
    }
  }

  const reach = new Map<string, Set<CollectionSite>>();
  const attribute = (name: string, entry: CollectionSite): void => {
    const set = reach.get(name);
    if (set === undefined) reach.set(name, new Set([entry]));
    else set.add(entry);
  };
  for (const entry of sites) {
    if (entry.name !== null) attribute(entry.name, entry);
  }
  for (const [key, group] of dynamicByKey) {
    const entry = entriesByKey.get(key);
    if (entry === undefined) {
      findings.push({
        code: 'DYNAMIC_SITE_NOT_ALLOWLISTED',
        file: group[0]!.file,
        argument: group[0]!.argument,
        message: `Dynamic .collection() argument ${group[0]!.argument} at ${describeSites(group)} needs an entry in ${RAW_ALLOWLIST_PATH}.`,
      });
      continue;
    }
    if (entry.names === 'unbounded') continue;
    for (const name of entry.names) {
      for (const dynamicSite of group) attribute(name, dynamicSite);
    }
  }

  const order = new Map(sites.map((entry, index) => [entry, index]));
  const names = new Map<string, CollectionSite[]>();
  for (const name of [...reach.keys()].sort(compareText)) {
    names.set(
      name,
      [...reach.get(name)!].sort((a, b) => order.get(a)! - order.get(b)!),
    );
  }
  findings.sort(
    (a, b) =>
      compareText(a.code, b.code) ||
      compareText(keyOf(a.file, a.argument), keyOf(b.file, b.argument)),
  );
  return { names, findings };
}
