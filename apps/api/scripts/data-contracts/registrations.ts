/**
 * Static scan of Mongoose model registrations in apps/api/src (#3044).
 *
 * Registrations in non-spec src files are the authoritative source of model
 * collections; script registrations are not contract sources. Two forms
 * exist: `MongooseModule.forFeature([{ name, schema, collection? }])` entries
 * and `X.model(name, schema, collection?)` calls (generic type arguments
 * included). The scan never loads the files it reads. Anything it cannot
 * resolve becomes a finding rather than a guess, so callers can fail closed.
 *
 * Resolution rules:
 * - Model name: a string literal, `Class.name` (following imports, aliases
 *   and re-exports to the declaring class, whose runtime `.name` is the
 *   declared identifier), or a const identifier in the same file or one
 *   import hop away (plus one `export { X } from` hop).
 * - Schema: an identifier or `ns.X` member, followed through imports and
 *   re-exports to the file that declares the export, giving (file, export).
 * - Collection: the forFeature entry's `collection` property or the third
 *   `model()` argument, as a literal or const identifier.
 */
import { readFileSync } from 'node:fs';
import type { Schema } from 'mongoose';
import mongoose from 'mongoose';

import {
  type ParsedFile,
  exportsOf,
  importsOf,
  lineOf,
  parseSource,
  resolveSpecifier,
  topLevelConsts,
  walk,
} from './ast';
import {
  apiSourceFiles,
  defaultRepoRoot,
  repoRelative,
  schemaKey,
} from './schema-modules';

export interface Registration {
  readonly kind: 'forFeature' | 'model';
  /** Repository-relative registering file. */
  readonly file: string;
  /** Diagnostic only; never written into a contract. */
  readonly line: number;
  readonly modelName: string;
  /** Repository-relative file that declares the schema export. */
  readonly schemaFile: string;
  readonly schemaExport: string;
  /** The registration's explicit collection, or null when it names none. */
  readonly collection: string | null;
}

export type ModelFindingCode =
  | 'UNRESOLVED_REGISTRATION'
  | 'UNSUPPORTED_REGISTRATION'
  | 'SCHEMA_NOT_LOADED'
  | 'COLLECTION_SCHEMA_CONFLICT'
  | 'MODEL_NAME_CONFLICT'
  | 'ORPHAN_SCHEMA';

export interface ModelFinding {
  readonly code: ModelFindingCode;
  /** `file:line`, a collection, a model name or a schema key. */
  readonly subject: string;
  readonly detail: string;
}

export interface RegistrationScan {
  readonly registrations: readonly Registration[];
  readonly findings: readonly ModelFinding[];
}

type AstNode = { type: string; [key: string]: unknown };
type Span = { start: number; end: number };

const REGISTRATION_TEXT = /\bforFeature|\bmodel\s*[<(]/;
const MAX_HOPS = 8;
const ENTRY_KEYS = new Set(['name', 'schema', 'collection']);

class Unresolved extends Error {}

interface ScanContext {
  readonly apiRoot: string;
  readonly repoRoot: string;
  readonly parsed: Map<string, ParsedFile>;
}

function parsedFile(context: ScanContext, file: string): ParsedFile {
  let parsed = context.parsed.get(file);
  if (parsed === undefined) {
    parsed = parseSource(file, readFileSync(file, 'utf8'));
    context.parsed.set(file, parsed);
  }
  return parsed;
}

const WRAPPERS = new Set([
  'TsAsExpression',
  'TsConstAssertion',
  'TsSatisfiesExpression',
  'TsNonNullExpression',
  'TsTypeAssertion',
  'ParenthesisExpression',
]);

function unwrap(node: AstNode): AstNode {
  let current = node;
  while (WRAPPERS.has(current.type)) {
    current = current.expression as AstNode;
  }
  return current;
}

function literalString(node: AstNode): string | null {
  const expression = unwrap(node);
  if (expression.type === 'StringLiteral') return expression.value as string;
  if (expression.type === 'TemplateLiteral') {
    const expressions = expression.expressions as unknown[];
    const quasis = expression.quasis as { cooked?: string | null }[];
    if (expressions.length === 0 && quasis.length === 1) {
      const cooked = quasis[0]!.cooked;
      if (typeof cooked === 'string') return cooked;
    }
  }
  return null;
}

function identifierName(node: AstNode | undefined): string | null {
  if (node === undefined) return null;
  const expression = unwrap(node);
  return expression.type === 'Identifier' ? (expression.value as string) : null;
}

function resolveImport(
  context: ScanContext,
  file: string,
  source: string,
): string {
  const target = resolveSpecifier(file, source, context.apiRoot);
  if (target === null)
    throw new Unresolved(`import '${source}' is not a source file`);
  return target;
}

/** Module-level class declarations by local name, with their runtime name. */
function classNames(parsed: ParsedFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of parsed.module.body as unknown as AstNode[]) {
    const declaration =
      item.type === 'ExportDeclaration' ? (item.declaration as AstNode) : item;
    if (declaration.type === 'ClassDeclaration') {
      const name = (declaration.identifier as { value: string }).value;
      out.set(name, name);
    }
  }
  for (const [local, init] of topLevelConsts(parsed)) {
    const expression = unwrap(init);
    if (expression.type === 'ClassExpression') {
      const identifier = expression.identifier as { value: string } | null;
      out.set(local, identifier ? identifier.value : local);
    }
  }
  return out;
}

function exportAllSources(parsed: ParsedFile): string[] {
  return (parsed.module.body as unknown as AstNode[])
    .filter((item) => item.type === 'ExportAllDeclaration')
    .map((item) => (item.source as { value: string }).value);
}

/** Follows an export to the file and local binding that declare it. */
function declaringBinding(
  context: ScanContext,
  file: string,
  exportName: string,
  hops = 0,
): { file: string; exportName: string; local: string } {
  if (hops > MAX_HOPS)
    throw new Unresolved(`export ${exportName} exceeds ${MAX_HOPS} hops`);
  const parsed = parsedFile(context, file);
  if (exportName === 'default') {
    for (const item of parsed.module.body as unknown as AstNode[]) {
      if (item.type === 'ExportDefaultDeclaration') {
        const declaration = item.decl as AstNode;
        const identifier = declaration.identifier as { value: string } | null;
        if (declaration.type === 'ClassExpression' && identifier) {
          return { file, exportName, local: identifier.value };
        }
      }
    }
    throw new Unresolved(`no default class export in ${file}`);
  }
  const binding = exportsOf(parsed).get(exportName);
  if (binding?.kind === 'local')
    return { file, exportName, local: binding.local };
  if (binding?.kind === 'reexport') {
    return declaringBinding(
      context,
      resolveImport(context, file, binding.source),
      binding.imported,
      hops + 1,
    );
  }
  for (const source of exportAllSources(parsed)) {
    const target = resolveSpecifier(file, source, context.apiRoot);
    if (target === null) continue;
    try {
      return declaringBinding(context, target, exportName, hops + 1);
    } catch (error) {
      if (!(error instanceof Unresolved)) throw error;
    }
  }
  throw new Unresolved(
    `no export ${exportName} in ${repoRelative(context.repoRoot, file)}`,
  );
}

function className(
  context: ScanContext,
  file: string,
  local: string,
  hops = 0,
): string {
  const parsed = parsedFile(context, file);
  const declared = classNames(parsed).get(local);
  if (declared !== undefined) return declared;
  const imported = importsOf(parsed).get(local);
  if (imported === undefined || imported.imported === '*') {
    throw new Unresolved(`class ${local} is not declared or imported`);
  }
  const target = declaringBinding(
    context,
    resolveImport(context, file, imported.source),
    imported.imported,
    hops + 1,
  );
  if (target.exportName === 'default') return target.local;
  return className(context, target.file, target.local, hops + 1);
}

function constString(
  context: ScanContext,
  file: string,
  local: string,
): string {
  const parsed = parsedFile(context, file);
  const init = topLevelConsts(parsed).get(local);
  if (init !== undefined) {
    const value = literalString(init);
    if (value !== null) return value;
    throw new Unresolved(`const ${local} is not a string literal`);
  }
  const imported = importsOf(parsed).get(local);
  if (
    imported === undefined ||
    imported.imported === '*' ||
    imported.imported === 'default'
  ) {
    throw new Unresolved(
      `${local} is not a module-level const or a named import`,
    );
  }
  let target = resolveImport(context, file, imported.source);
  let binding = exportsOf(parsedFile(context, target)).get(imported.imported);
  if (binding?.kind === 'reexport') {
    target = resolveImport(context, target, binding.source);
    binding = exportsOf(parsedFile(context, target)).get(binding.imported);
  }
  if (binding?.kind !== 'local') {
    throw new Unresolved(
      `${local} does not resolve to a const within one import hop`,
    );
  }
  const targetInit = topLevelConsts(parsedFile(context, target)).get(
    binding.local,
  );
  const value = targetInit === undefined ? null : literalString(targetInit);
  if (value === null)
    throw new Unresolved(`${local} is not an exported string const`);
  return value;
}

function stringValue(
  context: ScanContext,
  file: string,
  node: AstNode,
  what: string,
): string {
  const literal = literalString(node);
  if (literal !== null) return literal;
  const name = identifierName(node);
  if (name !== null) return constString(context, file, name);
  throw new Unresolved(`${what} is not a literal or const identifier`);
}

function modelName(context: ScanContext, file: string, node: AstNode): string {
  const expression = unwrap(node);
  if (expression.type === 'MemberExpression') {
    const property = expression.property as AstNode;
    const object = identifierName(expression.object as AstNode);
    if (
      property.type === 'Identifier' &&
      property.value === 'name' &&
      object !== null
    ) {
      return className(context, file, object);
    }
    throw new Unresolved('model name member is not Class.name');
  }
  try {
    return stringValue(context, file, expression, 'model name');
  } catch (error) {
    if (error instanceof Unresolved) {
      throw new Unresolved(`model name: ${error.message}`);
    }
    throw error;
  }
}

function schemaRef(
  context: ScanContext,
  file: string,
  node: AstNode,
): { schemaFile: string; schemaExport: string } {
  const expression = unwrap(node);
  const parsed = parsedFile(context, file);
  const imports = importsOf(parsed);
  let target: { file: string; exportName: string };
  if (expression.type === 'Identifier') {
    const local = expression.value as string;
    const imported = imports.get(local);
    if (imported !== undefined && imported.imported !== '*') {
      target = declaringBinding(
        context,
        resolveImport(context, file, imported.source),
        imported.imported,
      );
    } else {
      const exported = [...exportsOf(parsed)].find(
        ([, binding]) => binding.kind === 'local' && binding.local === local,
      );
      if (exported === undefined) {
        throw new Unresolved(
          `schema ${local} is neither imported nor exported, so it cannot be loaded`,
        );
      }
      target = { file, exportName: exported[0] };
    }
  } else if (expression.type === 'MemberExpression') {
    const namespace = identifierName(expression.object as AstNode);
    const property = expression.property as AstNode;
    const imported = namespace === null ? undefined : imports.get(namespace);
    if (imported?.imported !== '*' || property.type !== 'Identifier') {
      throw new Unresolved('schema member is not a namespace import member');
    }
    target = declaringBinding(
      context,
      resolveImport(context, file, imported.source),
      property.value as string,
    );
  } else {
    throw new Unresolved('schema is not an identifier');
  }
  return {
    schemaFile: repoRelative(context.repoRoot, target.file),
    schemaExport: target.exportName,
  };
}

function propertyKey(property: AstNode): string | null {
  if (property.type === 'Identifier') return property.value as string;
  if (property.type !== 'KeyValueProperty') return null;
  const key = property.key as AstNode;
  if (key.type === 'Identifier' || key.type === 'StringLiteral')
    return key.value as string;
  return null;
}

function isMongooseModule(parsed: ParsedFile, node: AstNode): boolean {
  const name = identifierName(node);
  if (name === null) return false;
  const imported = importsOf(parsed).get(name);
  if (imported !== undefined) {
    return (
      imported.source === '@nestjs/mongoose' &&
      imported.imported === 'MongooseModule'
    );
  }
  return name === 'MongooseModule';
}

function isBareMongooseModel(parsed: ParsedFile, node: AstNode): boolean {
  const name = identifierName(node);
  if (name === null) return false;
  const imported = importsOf(parsed).get(name);
  return imported?.source === 'mongoose' && imported.imported === 'model';
}

interface CallArgument {
  spread: unknown;
  expression: AstNode;
}

function scanFile(
  context: ScanContext,
  file: string,
  registrations: Registration[],
  findings: ModelFinding[],
): void {
  const parsed = parsedFile(context, file);
  const repoFile = repoRelative(context.repoRoot, file);
  const at = (span: Span): string =>
    `${repoFile}:${lineOf(parsed, span.start)}`;
  const record = (
    kind: Registration['kind'],
    span: Span,
    resolve: () => Omit<Registration, 'kind' | 'file' | 'line'>,
  ): void => {
    try {
      registrations.push({
        kind,
        file: repoFile,
        line: lineOf(parsed, span.start),
        ...resolve(),
      });
    } catch (error) {
      if (!(error instanceof Unresolved)) throw error;
      findings.push({
        code: 'UNRESOLVED_REGISTRATION',
        subject: at(span),
        detail: error.message,
      });
    }
  };

  walk(parsed.module, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee as AstNode;
    const args = node.arguments as CallArgument[];
    const span = node.span as Span;
    const member =
      callee.type === 'MemberExpression' &&
      (callee.property as AstNode).type === 'Identifier'
        ? ((callee.property as AstNode).value as string)
        : null;

    if (
      member === 'forFeatureAsync' &&
      isMongooseModule(parsed, callee.object as AstNode)
    ) {
      findings.push({
        code: 'UNSUPPORTED_REGISTRATION',
        subject: at(span),
        detail:
          'forFeatureAsync registrations are not modelled; add support before using it',
      });
      return false;
    }

    if (
      member === 'forFeature' &&
      isMongooseModule(parsed, callee.object as AstNode)
    ) {
      const list = args[0] === undefined ? null : unwrap(args[0].expression);
      if (
        args.length !== 1 ||
        args[0]!.spread ||
        list?.type !== 'ArrayExpression'
      ) {
        findings.push({
          code: 'UNSUPPORTED_REGISTRATION',
          subject: at(span),
          detail:
            'forFeature takes exactly one array literal (no connectionName)',
        });
        return false;
      }
      for (const element of list.elements as (CallArgument | null)[]) {
        const entry = element === null ? null : unwrap(element.expression);
        const entrySpan = (entry?.span as Span | undefined) ?? span;
        if (
          element === null ||
          element.spread ||
          entry?.type !== 'ObjectExpression'
        ) {
          findings.push({
            code: 'UNSUPPORTED_REGISTRATION',
            subject: at(entrySpan),
            detail: 'forFeature entry is not an object literal',
          });
          continue;
        }
        const values = new Map<string, AstNode>();
        let supported = true;
        for (const property of entry.properties as AstNode[]) {
          const key = propertyKey(property);
          if (key === null || !ENTRY_KEYS.has(key)) {
            supported = false;
            break;
          }
          values.set(
            key,
            property.type === 'Identifier'
              ? property
              : (property.value as AstNode),
          );
        }
        if (!supported || !values.has('name') || !values.has('schema')) {
          findings.push({
            code: 'UNSUPPORTED_REGISTRATION',
            subject: at(entrySpan),
            detail:
              'forFeature entry needs exactly name, schema and an optional collection',
          });
          continue;
        }
        record('forFeature', entrySpan, () => ({
          modelName: modelName(context, file, values.get('name')!),
          ...schemaRef(context, file, values.get('schema')!),
          collection: values.has('collection')
            ? stringValue(
                context,
                file,
                values.get('collection')!,
                'collection',
              )
            : null,
        }));
      }
      return false;
    }

    const isModelCall =
      member === 'model' || isBareMongooseModel(parsed, callee);
    if (isModelCall && args.length >= 2) {
      record('model', span, () => {
        if (args.some((arg) => arg.spread))
          throw new Unresolved('model() call spreads arguments');
        const third = args[2]?.expression;
        if (third !== undefined && unwrap(third).type === 'ObjectExpression') {
          throw new Unresolved('model() options object is not modelled');
        }
        return {
          modelName: modelName(context, file, args[0]!.expression),
          ...schemaRef(context, file, args[1]!.expression),
          collection:
            third === undefined
              ? null
              : stringValue(context, file, third, 'collection'),
        };
      });
    }
    return undefined;
  });
}

/** Scans every non-spec `.ts`/`.tsx` file under `<apiRoot>/src`. */
export function scanRegistrations(
  apiRoot: string,
  options: { readonly repoRoot?: string } = {},
): RegistrationScan {
  const context: ScanContext = {
    apiRoot,
    repoRoot: options.repoRoot ?? defaultRepoRoot(apiRoot),
    parsed: new Map(),
  };
  const registrations: Registration[] = [];
  const findings: ModelFinding[] = [];
  for (const file of apiSourceFiles(apiRoot, ['.ts', '.tsx'])) {
    const source = readFileSync(file, 'utf8');
    if (!REGISTRATION_TEXT.test(source)) continue;
    context.parsed.set(file, parseSource(file, source));
    scanFile(context, file, registrations, findings);
  }
  return { registrations, findings };
}

export interface ResolvedCollection {
  readonly collection: string;
  /** Sorted, unique. */
  readonly modelNames: readonly string[];
  readonly schemaFile: string;
  readonly schemaExport: string;
  readonly schema: Schema;
  readonly collectionResolution: 'explicit' | 'pluralized';
  /** `file:line` of each registration; diagnostic only. */
  readonly sites: readonly string[];
}

/** Mongoose's own name-to-collection rule (utils.toCollectionName). */
function pluralizedCollection(modelName: string): string {
  if (modelName === 'system.profile' || modelName === 'system.indexes') {
    return modelName;
  }
  const pluralize = mongoose.pluralize();
  return typeof pluralize === 'function' ? pluralize(modelName) : modelName;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Resolves each registration's collection in Mongoose's order: the
 * registration's collection, then `schema.get('collection')`, then the
 * pluralized model name. A collection backed by two schema objects, or a
 * model name registered against two (schema, collection) pairs, is a finding;
 * a conflicted collection gets no entry.
 */
export function resolveCollections(
  registrations: readonly Registration[],
  schemas: ReadonlyMap<string, Schema>,
): { collections: ResolvedCollection[]; findings: ModelFinding[] } {
  const findings: ModelFinding[] = [];
  interface Row {
    readonly registration: Registration;
    readonly key: string;
    readonly schema: Schema;
    readonly collection: string;
    readonly resolution: 'explicit' | 'pluralized';
  }
  const rows: Row[] = [];
  const missing = new Set<string>();
  for (const registration of registrations) {
    const key = schemaKey(registration.schemaFile, registration.schemaExport);
    const schema = schemas.get(key);
    if (schema === undefined) {
      if (!missing.has(key)) {
        missing.add(key);
        findings.push({
          code: 'SCHEMA_NOT_LOADED',
          subject: key,
          detail: `registered as ${registration.modelName} at ${registration.file}:${registration.line}, but no loaded module exports it as a Schema`,
        });
      }
      continue;
    }
    const option = schema.get('collection') as unknown;
    let collection: string;
    let resolution: Row['resolution'] = 'explicit';
    if (registration.collection !== null) collection = registration.collection;
    else if (typeof option === 'string' && option !== '') collection = option;
    else {
      collection = pluralizedCollection(registration.modelName);
      resolution = 'pluralized';
    }
    rows.push({ registration, key, schema, collection, resolution });
  }

  const byModel = new Map<string, Row[]>();
  const byCollection = new Map<string, Row[]>();
  for (const row of rows) {
    const model = byModel.get(row.registration.modelName) ?? [];
    model.push(row);
    byModel.set(row.registration.modelName, model);
    const group = byCollection.get(row.collection) ?? [];
    group.push(row);
    byCollection.set(row.collection, group);
  }

  for (const [name, group] of byModel) {
    const pairs = new Set(
      group.map((row) => `${row.key} -> ${row.collection}`),
    );
    const objects = new Set(group.map((row) => row.schema));
    const collections = new Set(group.map((row) => row.collection));
    if (objects.size > 1 || collections.size > 1) {
      findings.push({
        code: 'MODEL_NAME_CONFLICT',
        subject: name,
        detail: `registered against ${[...pairs].sort().join(', ')}; Nest keeps only the first`,
      });
    }
  }

  const collections: ResolvedCollection[] = [];
  for (const [collection, group] of byCollection) {
    const objects = new Set(group.map((row) => row.schema));
    if (objects.size > 1) {
      findings.push({
        code: 'COLLECTION_SCHEMA_CONFLICT',
        subject: collection,
        detail: `backed by ${[...new Set(group.map((row) => row.key))].sort().join(', ')}`,
      });
      continue;
    }
    const keys = [...new Set(group.map((row) => row.key))].sort(compareText);
    const [schemaFile, schemaExport] = splitKey(keys[0]!);
    collections.push({
      collection,
      modelNames: [
        ...new Set(group.map((row) => row.registration.modelName)),
      ].sort(compareText),
      schemaFile,
      schemaExport,
      schema: group[0]!.schema,
      // A name pinned by any registration stays put if a pluralized one drifts.
      collectionResolution: group.some((row) => row.resolution === 'explicit')
        ? 'explicit'
        : 'pluralized',
      sites: [
        ...new Set(
          group.map(
            (row) => `${row.registration.file}:${row.registration.line}`,
          ),
        ),
      ].sort(compareText),
    });
  }
  collections.sort((a, b) => compareText(a.collection, b.collection));
  findings.sort(
    (a, b) => compareText(a.code, b.code) || compareText(a.subject, b.subject),
  );
  return { collections, findings };
}

function splitKey(key: string): [string, string] {
  const at = key.lastIndexOf('#');
  return [key.slice(0, at), key.slice(at + 1)];
}
