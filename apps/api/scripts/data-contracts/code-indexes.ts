/**
 * Every index the code declares, per collection (#3044 S5), for the
 * code-vs-live index diff (index-diff.ts). Four sources, each tagged:
 *
 * - `schema`: `schema.indexes()` of every model collection, read from the
 *   committed code contracts (packages/db/contracts/code). The drift sweep
 *   keeps those equal to describeModelCollections, so they carry the same
 *   `autoIndex_effective`.
 * - `migration-const`: the index tables that out-of-band migrations own, the
 *   exported constants of apps/api/src `*-index.migration.ts`,
 *   `*-index.contract.ts` and `*.indexes.ts` (hot-query-index.migration.ts is
 *   one). These modules are loaded with `require`; they only declare
 *   constants and functions. A table entry states its options in full,
 *   because its runner forwards them, so an absent `unique` means
 *   non-unique. A single constant such as TELEGRAM_ID_INDEX names the index
 *   and its key, and the createIndex call that uses it supplies the options,
 *   so the options it does not carry are listed in `unstated` and never
 *   compared.
 * - `create-index-call`: literal `<receiver>.createIndex(key, options)` calls
 *   in non-spec apps/api/src and apps/api/scripts, read with swc and never
 *   executed. Object literals, consts (same file or imported) and const
 *   members are resolved. The collection comes from the receiver chain:
 *   `<x>.collection(<literal or const>)`, directly or through a const.
 * - Everything else, a parameter, a loop variable, a Mongoose model's
 *   `.collection` or a computed value, is reported in `unresolvedSites` with
 *   a reason and never guessed. `<model>.createIndexes()` calls, which build
 *   a schema's indexes at runtime even under autoIndex:false, are listed in
 *   `modelCreateIndexesSites`.
 *
 * Nothing here connects to a database.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

import { normalizeIndexSpec } from '../export-mongo-index-baseline';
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
import { readCommittedContracts } from './build-contracts';
import {
  calleeMember,
  lookupBinding,
  memberPropName,
  unwrap,
  type AstNode,
} from './collection-sites';

export type CodeIndexSource =
  'schema' | 'migration-const' | 'create-index-call';

export type IndexOption =
  | 'unique'
  | 'sparse'
  | 'partialFilterExpression'
  | 'expireAfterSeconds'
  | 'collation';

export type KeyDirection = number | string;

export interface CodeIndexDeclaration {
  collection: string;
  name: string;
  /** True when the source names no index and Mongo's default name was used. */
  defaultName: boolean;
  /** Ordered [field, direction] pairs, as listIndexes reports them. */
  key: [string, KeyDirection][];
  unique: boolean;
  sparse: boolean;
  partialFilterExpression: Record<string, unknown> | null;
  expireAfterSeconds: number | null;
  collation: Record<string, unknown> | null;
  /** Options this source leaves to another source; never compared. */
  unstated: IndexOption[];
  /** Other names the source accepts for this index (acceptedLegacyNames). */
  aliases: string[];
  source: CodeIndexSource;
  /**
   * schema `<file>#<export>`, migration-const `<file>#<export>[<i>]`,
   * create-index-call `<file>:<line>`. Files are repository-relative.
   */
  ref: string;
  /** schema only: whether Mongoose builds it at boot. Null for other sources. */
  autoIndex_effective: boolean | null;
}

export interface UnresolvedCreateIndexSite {
  /** Repository-relative path. */
  file: string;
  /** 1-based line of the `createIndex` property. */
  line: number;
  /** Source text of the receiver, cut at 120 characters. */
  receiver: string;
  /** The collection when the receiver resolved, else null. */
  collection: string | null;
  reason: string;
}

export interface UnresolvedMigrationExport {
  file: string;
  /** `<export>` or `<export>[<i>]`. */
  exportName: string;
  reason: string;
}

export interface CodeIndexSurvey {
  /** Committed code contracts read for the schema source. */
  schemaContracts: number;
  schemaIndexes: number;
  /** Files matched by the migration-table globs. */
  migrationFiles: number;
  /** Index-shaped exports: a table counts once. */
  migrationExports: number;
  migrationIndexes: number;
  /** Files with at least one createIndex call. */
  createIndexFiles: number;
  createIndexCalls: number;
  resolvedCalls: number;
  unresolvedCalls: number;
  /**
   * `<model>.createIndexes()` calls. They build a schema's declared indexes
   * at runtime even under autoIndex:false; listed for review, not modelled.
   */
  modelCreateIndexesCalls: number;
}

export interface CodeIndexInventory {
  /** Every collection the code reaches, sorted: contracts plus index sources. */
  collections: string[];
  /** Sorted by collection, name, source and ref. */
  declarations: CodeIndexDeclaration[];
  unresolvedSites: UnresolvedCreateIndexSite[];
  unresolvedExports: UnresolvedMigrationExport[];
  /** `<model>.createIndexes()` calls, for review (see the survey field). */
  modelCreateIndexesSites: ModelCreateIndexesSite[];
  survey: CodeIndexSurvey;
}

export interface ModelCreateIndexesSite {
  file: string;
  line: number;
  receiver: string;
}

export interface CreateIndexScan {
  declarations: CodeIndexDeclaration[];
  unresolved: UnresolvedCreateIndexSite[];
  /** Files with at least one createIndex call. */
  files: number;
  calls: number;
  modelCreateIndexesSites: ModelCreateIndexesSite[];
}

const INDEX_OPTIONS: readonly IndexOption[] = [
  'unique',
  'sparse',
  'partialFilterExpression',
  'expireAfterSeconds',
  'collation',
];
/** Accepted and ignored: a no-op since MongoDB 4.2. */
const IGNORED_CALL_OPTIONS = new Set(['background']);
const SPECIAL_DIRECTIONS = new Set([
  'text',
  '2dsphere',
  '2d',
  'geoHaystack',
  'hashed',
]);
const SCAN_ROOTS: readonly {
  readonly dir: string;
  readonly extensions: readonly string[];
}[] = [
  { dir: 'apps/api/src', extensions: ['.ts'] },
  { dir: 'apps/api/scripts', extensions: ['.ts', '.mjs', '.cjs', '.js'] },
];
const EXCLUDED_FILE = /\.spec\.ts$|\.test\.[^/]+$|\.d\.ts$/;
const MIGRATION_FILE = /(?:-index\.migration|-index\.contract|\.indexes)\.ts$/;
const MAX_DEPTH = 24;

const compareText = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function repoRelative(repoRoot: string, file: string): string {
  return relative(repoRoot, file).split(sep).join('/');
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 117)}...` : flat;
}

// ---------------------------------------------------------------------------
// One declaration from a key and options
// ---------------------------------------------------------------------------

type Built =
  | {
      readonly ok: true;
      readonly declaration: CodeIndexDeclaration;
      readonly reason?: undefined;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly declaration?: undefined;
    };

function validDirection(value: unknown): value is KeyDirection {
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  return typeof value === 'string' && SPECIAL_DIRECTIONS.has(value);
}

/** Mongo's default index name: `<field>_<direction>` joined by `_`. */
function defaultIndexName(
  key: readonly (readonly [string, KeyDirection])[],
): string {
  return key.map(([field, direction]) => `${field}_${direction}`).join('_');
}

interface DeclarationInput {
  readonly collection: string;
  readonly key: unknown;
  readonly name: unknown;
  readonly options: Readonly<Record<string, unknown>>;
  readonly unstated: readonly IndexOption[];
  readonly aliases: readonly string[];
  readonly source: CodeIndexSource;
  readonly ref: string;
  readonly autoIndex: boolean | null;
}

/**
 * Builds a declaration and normalizes it through the baseline exporter's
 * normalizeIndexSpec, so both sides of the diff share one shape.
 */
function buildDeclaration(input: DeclarationInput): Built {
  if (!isRecord(input.key))
    return { ok: false, reason: 'key is not an object' };
  const pairs = Object.entries(input.key);
  if (pairs.length === 0) return { ok: false, reason: 'key is empty' };
  for (const [field, direction] of pairs) {
    if (!validDirection(direction)) {
      return {
        ok: false,
        reason: `key field ${field} has an unsupported direction`,
      };
    }
  }
  if (input.name !== undefined && typeof input.name !== 'string') {
    return { ok: false, reason: 'name is not a string' };
  }
  const key = pairs as [string, KeyDirection][];
  const defaultName = input.name === undefined || input.name === '';
  const name = defaultName ? defaultIndexName(key) : (input.name as string);
  const raw: Record<string, unknown> = { name, key: input.key };
  for (const option of INDEX_OPTIONS) {
    const value = input.options[option];
    if (value === undefined || value === null) continue;
    if (
      (option === 'unique' || option === 'sparse') &&
      typeof value !== 'boolean'
    ) {
      return { ok: false, reason: `${option} is not a boolean` };
    }
    if (
      option === 'expireAfterSeconds' &&
      (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    ) {
      return {
        ok: false,
        reason: 'expireAfterSeconds is not a non-negative integer',
      };
    }
    if (
      (option === 'partialFilterExpression' || option === 'collation') &&
      !isRecord(value)
    ) {
      return { ok: false, reason: `${option} is not an object` };
    }
    raw[option] = value;
  }
  const normalized = normalizeIndexSpec(raw);
  return {
    ok: true,
    declaration: {
      collection: input.collection,
      name: normalized.name,
      defaultName,
      key: normalized.key,
      unique: normalized.unique,
      sparse: normalized.sparse,
      partialFilterExpression: normalized.partialFilterExpression,
      expireAfterSeconds: normalized.expireAfterSeconds,
      collation: normalized.collation,
      unstated: [...input.unstated],
      aliases: [...input.aliases].sort(compareText),
      source: input.source,
      ref: input.ref,
      autoIndex_effective: input.autoIndex,
    },
  };
}

// ---------------------------------------------------------------------------
// Source (a): schema indexes from the committed code contracts
// ---------------------------------------------------------------------------

function schemaDeclarations(repoRoot: string): {
  declarations: CodeIndexDeclaration[];
  contracts: number;
  collections: string[];
} {
  const contracts = readCommittedContracts(repoRoot);
  const declarations: CodeIndexDeclaration[] = [];
  for (const contract of contracts.values()) {
    const owner = contract.code_refs.find(
      (ref) => ref.kind === 'createForClass',
    );
    for (const index of contract.indexes) {
      const options: Record<string, unknown> = {
        unique: index.unique,
        sparse: index.sparse,
        partialFilterExpression: index.partialFilterExpression,
        expireAfterSeconds: index.expireAfterSeconds,
        collation: index.collation,
      };
      const built = buildDeclaration({
        collection: contract.namespace.collection,
        key: Object.fromEntries(index.key),
        name: index.name,
        options,
        unstated: [],
        aliases: [],
        source: 'schema',
        ref:
          owner === undefined
            ? `packages/db/contracts/code/${contract.namespace.collection}.json`
            : `${owner.file}#${owner.symbol}`,
        autoIndex: index.autoIndex_effective,
      });
      if (!built.ok) {
        throw new Error(
          `SCHEMA_INDEX_INVALID ${contract.namespace.collection}.${index.name}: ${built.reason}`,
        );
      }
      declarations.push(built.declaration);
    }
  }
  return {
    declarations,
    contracts: contracts.size,
    collections: [...contracts.keys()],
  };
}

// ---------------------------------------------------------------------------
// Source (b): migration-owned index tables
// ---------------------------------------------------------------------------

function indexKeyOf(value: Record<string, unknown>): unknown {
  return value.key ?? value.keys ?? value.spec;
}

function looksLikeIndex(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && isRecord(indexKeyOf(value));
}

function migrationDeclaration(
  repoFile: string,
  exportName: string,
  value: Record<string, unknown>,
  table: boolean,
): Built {
  if (typeof value.collection !== 'string' || value.collection === '') {
    return { ok: false, reason: 'no collection' };
  }
  const nested = isRecord(value.options) ? value.options : {};
  const options: Record<string, unknown> = {};
  const unstated: IndexOption[] = [];
  for (const option of INDEX_OPTIONS) {
    const stated = value[option] !== undefined ? value[option] : nested[option];
    if (stated === undefined && !table) unstated.push(option);
    options[option] = stated;
  }
  const legacy = value.acceptedLegacyNames;
  const aliases = Array.isArray(legacy)
    ? legacy.filter((name): name is string => typeof name === 'string')
    : [];
  return buildDeclaration({
    collection: value.collection,
    key: indexKeyOf(value),
    name: value.name ?? nested.name,
    options,
    unstated,
    aliases,
    source: 'migration-const',
    ref: `${repoFile}#${exportName}`,
    autoIndex: null,
  });
}

/** The index declarations among one migration module's exports. */
export function migrationIndexesOf(
  repoFile: string,
  moduleExports: Record<string, unknown>,
): {
  declarations: CodeIndexDeclaration[];
  unresolved: UnresolvedMigrationExport[];
  exports: number;
} {
  const declarations: CodeIndexDeclaration[] = [];
  const unresolved: UnresolvedMigrationExport[] = [];
  let exports = 0;
  const take = (exportName: string, value: unknown, table: boolean): void => {
    if (!looksLikeIndex(value)) return;
    const built = migrationDeclaration(repoFile, exportName, value, table);
    if (built.ok) declarations.push(built.declaration);
    else unresolved.push({ file: repoFile, exportName, reason: built.reason });
  };
  for (const exportName of Object.keys(moduleExports).sort(compareText)) {
    const value = moduleExports[exportName];
    if (Array.isArray(value)) {
      if (!value.some(looksLikeIndex)) continue;
      exports += 1;
      value.forEach((entry, index) =>
        take(`${exportName}[${index}]`, entry, true),
      );
    } else if (looksLikeIndex(value)) {
      exports += 1;
      take(exportName, value, false);
    }
  }
  return { declarations, unresolved, exports };
}

function listFiles(dir: string, extensions: readonly string[]): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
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
  return out.sort(compareText);
}

/** Absolute paths of the migration-table modules under apps/api/src. */
function migrationIndexFiles(repoRoot: string): string[] {
  return listFiles(join(repoRoot, 'apps/api/src'), ['.ts']).filter((file) =>
    MIGRATION_FILE.test(file),
  );
}

// ---------------------------------------------------------------------------
// Source (c): createIndex call sites, statically
// ---------------------------------------------------------------------------

interface EvalContext {
  readonly parsed: ParsedFile;
  readonly ancestors: readonly AstNode[];
  readonly imports: Map<string, ImportBinding>;
}

type Evaluated =
  | { readonly ok: true; readonly value: unknown; readonly reason?: undefined }
  | { readonly ok: false; readonly reason: string; readonly value?: undefined };

const ok = (value: unknown): Evaluated => ({ ok: true, value });
const fail = (reason: string): Evaluated => ({ ok: false, reason });
const spanOf = (node: unknown): { start: number; end: number } =>
  (node as { span: { start: number; end: number } }).span;

function statementsOf(node: AstNode): AstNode[] {
  if (node.type === 'Module') return node.body as AstNode[];
  if (node.type === 'BlockStatement') return node.stmts as AstNode[];
  return [];
}

/** The ancestors down to the scope that declares `init`, so its names resolve there. */
function declaringScope(
  ancestors: readonly AstNode[],
  init: unknown,
): readonly AstNode[] {
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    for (const statement of statementsOf(ancestors[i]!)) {
      const declaration =
        statement.type === 'ExportDeclaration'
          ? (statement.declaration as AstNode)
          : statement;
      if (declaration.type !== 'VariableDeclaration') continue;
      for (const declarator of declaration.declarations as AstNode[]) {
        if (declarator.init === init) return ancestors.slice(0, i + 1);
      }
    }
  }
  return ancestors;
}

class ModuleContexts {
  private readonly cache = new Map<string, EvalContext | null>();

  constructor(private readonly apiRoot: string) {}

  remember(parsed: ParsedFile): EvalContext {
    const context: EvalContext = {
      parsed,
      ancestors: [parsed.module as unknown as AstNode],
      imports: importsOf(parsed),
    };
    this.cache.set(parsed.file, context);
    return context;
  }

  private load(file: string): EvalContext | null {
    if (!this.cache.has(file)) {
      let parsed: ParsedFile | null = null;
      try {
        parsed = parseFile(file);
      } catch {
        parsed = null;
      }
      if (parsed === null) this.cache.set(file, null);
      else this.remember(parsed);
    }
    return this.cache.get(file)!;
  }

  /** An exported const's init and its module scope, following two re-export hops. */
  exported(
    fromFile: string,
    binding: ImportBinding,
    hops = 2,
  ): { init: unknown; context: EvalContext } | null {
    if (binding.imported === '*' || binding.imported === 'default') return null;
    const target = resolveSpecifier(fromFile, binding.source, this.apiRoot);
    if (target === null) return null;
    const context = this.load(target);
    if (context === null) return null;
    const exported = exportsOf(context.parsed).get(binding.imported);
    if (exported === undefined) return null;
    if (exported.kind === 'reexport') {
      return hops === 0
        ? null
        : this.exported(
            target,
            {
              local: binding.imported,
              imported: exported.imported,
              source: exported.source,
            },
            hops - 1,
          );
    }
    const init = topLevelConsts(context.parsed).get(exported.local);
    if (init !== undefined) return { init, context };
    const imported = context.imports.get(exported.local);
    return imported === undefined || hops === 0
      ? null
      : this.exported(target, imported, hops - 1);
  }
}

type Next = (child: unknown, scope?: EvalContext) => Evaluated;

/**
 * Statically evaluates an expression to a JSON-like value: literals, object
 * and array literals (with spreads), consts, imported consts, const members
 * and conditionals with a static test. Anything else fails with a reason.
 */
class StaticEvaluator {
  constructor(readonly modules: ModuleContexts) {}

  evaluate(value: unknown, context: EvalContext, depth = 0): Evaluated {
    if (depth > MAX_DEPTH) return fail('expression nests too deeply');
    const node = unwrap(value);
    if (node === null) return fail('missing expression');
    const next: Next = (child, scope = context) =>
      this.evaluate(child, scope, depth + 1);
    switch (node.type) {
      case 'StringLiteral':
      case 'BooleanLiteral':
      case 'NumericLiteral':
        return ok(node.value);
      case 'NullLiteral':
        return ok(null);
      case 'TemplateLiteral': {
        const quasis = node.quasis as { cooked?: string | null }[];
        return (node.expressions as unknown[]).length === 0 &&
          quasis.length === 1 &&
          typeof quasis[0]!.cooked === 'string'
          ? ok(quasis[0]!.cooked)
          : fail('template literal with expressions');
      }
      case 'UnaryExpression': {
        const operand = next(node.argument);
        if (!operand.ok) return operand;
        if (node.operator === '-' && typeof operand.value === 'number') {
          return ok(-operand.value);
        }
        if (node.operator === '!') return ok(!operand.value);
        return fail(`unary ${String(node.operator)}`);
      }
      case 'ConditionalExpression': {
        const test = next(node.test);
        if (!test.ok) return fail(`conditional test: ${test.reason}`);
        return next(test.value ? node.consequent : node.alternate);
      }
      case 'ArrayExpression':
        return this.array(node, next);
      case 'ObjectExpression':
        return this.object(node, next);
      case 'Identifier':
        return this.identifier(node.value as string, context, next);
      case 'MemberExpression':
        return this.member(node, next);
      case 'ThisExpression':
        return fail('this');
      default:
        return fail(node.type);
    }
  }

  private array(node: AstNode, next: Next): Evaluated {
    const out: unknown[] = [];
    for (const element of node.elements as (null | {
      spread: unknown;
      expression: unknown;
    })[]) {
      if (element === null) return fail('array hole');
      const item = next(element.expression);
      if (!item.ok) return item;
      if (!element.spread) out.push(item.value);
      else if (Array.isArray(item.value)) out.push(...item.value);
      else return fail('spread of a non-array');
    }
    return ok(out);
  }

  private object(node: AstNode, next: Next): Evaluated {
    const out: Record<string, unknown> = {};
    for (const property of node.properties as AstNode[]) {
      if (property.type === 'SpreadElement') {
        const spread = next(property.arguments);
        if (!spread.ok) return spread;
        if (!isRecord(spread.value)) return fail('spread of a non-object');
        Object.assign(out, spread.value);
        continue;
      }
      if (property.type === 'Identifier') {
        const shorthand = next(property);
        if (!shorthand.ok) return shorthand;
        out[property.value as string] = shorthand.value;
        continue;
      }
      if (property.type !== 'KeyValueProperty') {
        return fail(`unsupported object member ${property.type}`);
      }
      const key = this.propertyKey(property.key as AstNode, next);
      if (!key.ok) return key;
      const item = next(property.value);
      if (!item.ok) return item;
      if (item.value === undefined) delete out[key.value as string];
      else out[key.value as string] = item.value;
    }
    return ok(out);
  }

  private propertyKey(key: AstNode, next: Next): Evaluated {
    if (key.type === 'Identifier' || key.type === 'StringLiteral') {
      return ok(key.value as string);
    }
    if (key.type === 'NumericLiteral') return ok(String(key.value));
    if (key.type === 'Computed') {
      const computed = next(key.expression);
      return computed.ok &&
        (typeof computed.value === 'string' ||
          typeof computed.value === 'number')
        ? ok(String(computed.value))
        : fail('computed property name');
    }
    return fail(`unsupported property key ${key.type}`);
  }

  private member(node: AstNode, next: Next): Evaluated {
    const object = next(node.object);
    if (!object.ok) return object;
    const prop = memberPropName(node);
    if (prop === null) return fail('computed member');
    if (isRecord(object.value)) {
      return ok(
        Object.prototype.hasOwnProperty.call(object.value, prop)
          ? object.value[prop]
          : undefined,
      );
    }
    if (Array.isArray(object.value) && /^\d+$/.test(prop)) {
      return ok(object.value[Number(prop)]);
    }
    return fail(`member ${prop} of a non-object`);
  }

  private identifier(
    name: string,
    context: EvalContext,
    next: Next,
  ): Evaluated {
    if (name === 'undefined') return ok(undefined);
    const binding = lookupBinding(name, context.ancestors, context.imports);
    if (binding?.kind === 'const') {
      return next(binding.init, {
        ...context,
        ancestors: declaringScope(context.ancestors, binding.init),
      });
    }
    if (binding?.kind === 'import') {
      const target = this.modules.exported(
        context.parsed.file,
        binding.binding,
      );
      return target === null
        ? fail(`${name} is not an exported const`)
        : next(target.init, target.context);
    }
    return fail(`${name} is not a const (a parameter, loop variable or let)`);
  }

  /**
   * The collection a receiver reaches through `.collection(<static>)`,
   * directly or through a const, or why it does not.
   */
  receiverCollection(
    receiver: unknown,
    context: EvalContext,
    depth = 0,
  ): { name: string } | { reason: string } {
    let node = unwrap(receiver);
    if (node?.type === 'AwaitExpression') node = unwrap(node.argument);
    if (node === null || depth > 4) return { reason: 'unsupported receiver' };
    if (node.type === 'CallExpression') {
      const member = calleeMember(node.callee);
      const args = node.arguments as { spread: unknown; expression: unknown }[];
      if (
        member === null ||
        memberPropName(member) !== 'collection' ||
        args.length !== 1 ||
        args[0]!.spread
      ) {
        return { reason: 'a call other than .collection(<name>)' };
      }
      const name = this.evaluate(args[0]!.expression, context);
      if (!name.ok) return { reason: `collection name: ${name.reason}` };
      return typeof name.value === 'string' && name.value !== ''
        ? { name: name.value }
        : { reason: 'collection name is not a non-empty string' };
    }
    if (node.type !== 'Identifier') {
      return {
        reason:
          'not .collection(<name>) or a const bound to it (a model collection, a property or a method result)',
      };
    }
    const binding = lookupBinding(
      node.value as string,
      context.ancestors,
      context.imports,
    );
    if (binding?.kind !== 'const') {
      return {
        reason: `${String(node.value)} is not a const (a parameter, loop variable or let)`,
      };
    }
    return this.receiverCollection(
      binding.init,
      {
        ...context,
        ancestors: declaringScope(context.ancestors, binding.init),
      },
      depth + 1,
    );
  }
}

function callOptions(
  value: unknown,
):
  | { ok: true; options: Record<string, unknown>; reason?: undefined }
  | { ok: false; reason: string; options?: undefined } {
  if (value === undefined) return { ok: true, options: {} };
  if (!isRecord(value))
    return { ok: false, reason: 'options is not an object' };
  for (const option of Object.keys(value)) {
    if (
      option !== 'name' &&
      !(INDEX_OPTIONS as readonly string[]).includes(option) &&
      !IGNORED_CALL_OPTIONS.has(option)
    ) {
      return { ok: false, reason: `unsupported option ${option}` };
    }
  }
  return { ok: true, options: value };
}

function sitesOfFile(
  parsed: ParsedFile,
  repoFile: string,
  evaluator: StaticEvaluator,
  scan: CreateIndexScan,
): void {
  const fileContext = evaluator.modules.remember(parsed);
  let calls = 0;
  walk(parsed.module, (node, ancestors) => {
    if (node.type !== 'CallExpression') return;
    const member = calleeMember(node.callee);
    const method = member === null ? null : memberPropName(member);
    if (method !== 'createIndex' && method !== 'createIndexes') return;
    const line = lineOf(parsed, spanOf(member!.property).start);
    const receiverText = clip(textOf(parsed, spanOf(member!.object)));
    if (method === 'createIndexes') {
      if ((node.arguments as unknown[]).length === 0) {
        scan.modelCreateIndexesSites.push({
          file: repoFile,
          line,
          receiver: receiverText,
        });
      }
      return;
    }
    calls += 1;
    const context: EvalContext = { ...fileContext, ancestors };
    const receiver = evaluator.receiverCollection(member!.object, context);
    const collection = 'name' in receiver ? receiver.name : null;
    const report = (reason: string): void => {
      scan.unresolved.push({
        file: repoFile,
        line,
        receiver: receiverText,
        collection,
        reason,
      });
    };
    const args = node.arguments as { spread: unknown; expression: unknown }[];
    if (args.length === 0 || args.length > 2) {
      report(`createIndex with ${args.length} arguments`);
      return;
    }
    if (args.some((arg) => arg.spread)) {
      report('spread argument');
      return;
    }
    if ('reason' in receiver) {
      report(`receiver: ${receiver.reason}`);
      return;
    }
    const key = evaluator.evaluate(args[0]!.expression, context);
    if (!key.ok) {
      report(`key: ${key.reason}`);
      return;
    }
    let optionsValue: unknown;
    if (args.length === 2) {
      const evaluated = evaluator.evaluate(args[1]!.expression, context);
      if (!evaluated.ok) {
        report(`options: ${evaluated.reason}`);
        return;
      }
      optionsValue = evaluated.value;
    }
    const options = callOptions(optionsValue);
    if (!options.ok) {
      report(`options: ${options.reason}`);
      return;
    }
    const built = buildDeclaration({
      collection,
      key: key.value,
      name: options.options.name,
      options: options.options,
      unstated: [],
      aliases: [],
      source: 'create-index-call',
      ref: `${repoFile}:${line}`,
      autoIndex: null,
    });
    if (built.ok) scan.declarations.push(built.declaration);
    else report(built.reason);
  });
  scan.calls += calls;
  if (calls > 0) scan.files += 1;
}

/** Every createIndex call in non-spec apps/api/src and apps/api/scripts. */
export function scanCreateIndexSites(repoRoot: string): CreateIndexScan {
  const evaluator = new StaticEvaluator(
    new ModuleContexts(join(repoRoot, 'apps/api')),
  );
  const scan: CreateIndexScan = {
    declarations: [],
    unresolved: [],
    files: 0,
    calls: 0,
    modelCreateIndexesSites: [],
  };
  for (const root of SCAN_ROOTS) {
    for (const path of listFiles(join(repoRoot, root.dir), root.extensions)) {
      const source = readFileSync(path, 'utf8');
      if (!source.includes('createIndex')) continue;
      const repoFile = repoRelative(repoRoot, path);
      let parsed: ParsedFile;
      try {
        parsed = parseSource(path, source);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `CREATE_INDEX_SCAN_PARSE_ERROR ${repoFile}: ${message}`,
        );
      }
      sitesOfFile(parsed, repoFile, evaluator, scan);
    }
  }
  scan.unresolved.sort(
    (a, b) => compareText(a.file, b.file) || a.line - b.line,
  );
  return scan;
}

// ---------------------------------------------------------------------------
// The inventory
// ---------------------------------------------------------------------------

function compareDeclarations(
  a: CodeIndexDeclaration,
  b: CodeIndexDeclaration,
): number {
  return (
    compareText(a.collection, b.collection) ||
    compareText(a.name, b.name) ||
    compareText(a.source, b.source) ||
    compareText(a.ref, b.ref)
  );
}

/** All four sources for the repository at `repoRoot`. Reads files only. */
export function collectCodeIndexes(repoRoot: string): CodeIndexInventory {
  const schema = schemaDeclarations(repoRoot);

  const migrationFiles = migrationIndexFiles(repoRoot);
  const migration: CodeIndexDeclaration[] = [];
  const unresolvedExports: UnresolvedMigrationExport[] = [];
  let migrationExports = 0;
  for (const file of migrationFiles) {
    const loaded = require(file) as Record<string, unknown>;
    const found = migrationIndexesOf(repoRelative(repoRoot, file), loaded);
    migration.push(...found.declarations);
    unresolvedExports.push(...found.unresolved);
    migrationExports += found.exports;
  }

  const calls = scanCreateIndexSites(repoRoot);
  const declarations = [
    ...schema.declarations,
    ...migration,
    ...calls.declarations,
  ].sort(compareDeclarations);
  const collections = new Set(schema.collections);
  for (const declaration of declarations)
    collections.add(declaration.collection);

  return {
    collections: [...collections].sort(compareText),
    declarations,
    unresolvedSites: calls.unresolved,
    unresolvedExports,
    modelCreateIndexesSites: calls.modelCreateIndexesSites,
    survey: {
      schemaContracts: schema.contracts,
      schemaIndexes: schema.declarations.length,
      migrationFiles: migrationFiles.length,
      migrationExports,
      migrationIndexes: migration.length,
      createIndexFiles: calls.files,
      createIndexCalls: calls.calls,
      resolvedCalls: calls.declarations.length,
      unresolvedCalls: calls.unresolved.length,
      modelCreateIndexesCalls: calls.modelCreateIndexesSites.length,
    },
  };
}
