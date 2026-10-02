/**
 * Describes runtime Mongoose schemas as data-contract paths, indexes and
 * options (#3044, design "Contract content rules").
 *
 * Everything comes from the loaded Schema objects, never from decorator text:
 * @nestjs/mongoose rewrites several declarations at runtime (for example
 * `type: Types.ObjectId` becomes Mixed), and some options are set after
 * construction with `Schema.set`. Money scales, code_refs and versions are
 * not decided here; build:contracts adds them. `money` is emitted as null so
 * that every path already carries contract.ts key order.
 *
 * The types below mirror packages/db/src/contract.ts. apps/api does not import
 * packages/db at runtime; the committed JSON contracts are the interface.
 */
import { resolve } from 'node:path';
import type { Schema } from 'mongoose';

import {
  type ModelFinding,
  type Registration,
  resolveCollections,
  scanRegistrations,
} from './registrations';
import {
  type SchemaExport,
  defaultRepoRoot,
  discoverSchemaFiles,
  loadSchemaModules,
  schemaKey,
} from './schema-modules';

export type BsonTypeName =
  | 'double'
  | 'string'
  | 'object'
  | 'array'
  | 'binData'
  | 'objectId'
  | 'bool'
  | 'date'
  | 'null'
  | 'int'
  | 'long'
  | 'decimal'
  | 'mixed';

export interface ContractConstraint {
  /** `required`, `enum`, `default-null` or `ref:<ModelName>`. */
  kind: string;
  /** Mongoose enforces these in the app; index-backed rules live in `indexes`. */
  mongo_enforced: 'no';
  /** `<repo-relative schema file>#<SchemaExport>`; never a line number. */
  ref: string;
}

export interface ContractPath {
  /** JSON-Pointer-escaped; `*` marks an array element. */
  segments: string[];
  declared_types: BsonTypeName[];
  observed_types: Record<string, number> | null;
  presence: null;
  disposition: 'migrate';
  null_meaning_post_flip: 'undecided';
  fidelity: 'none' | 'ejson';
  type_tag: boolean;
  /** Always null here; build:contracts joins MONEY_FIELD_INVENTORY. */
  money: null;
  constraints: ContractConstraint[];
  source: 'code';
}

export type IndexDirection = 1 | -1 | 'text' | '2dsphere' | 'hashed';

export interface ContractIndex {
  name: string;
  key: [string, IndexDirection][];
  unique: boolean;
  sparse: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  collation?: Record<string, unknown>;
  source: 'code';
  autoIndex_effective: boolean;
}

export interface SchemaOptionsDescription {
  timestamps: boolean;
  autoIndex: boolean;
  versionKey: string | false;
  strict: boolean | string;
}

export interface SchemaDescription {
  options: SchemaOptionsDescription;
  paths: ContractPath[];
  indexes: ContractIndex[];
}

/** The constraint kinds this module emits, for consumers that validate them. */
const INSTANCE_TYPES: Readonly<Record<string, readonly BsonTypeName[]>> = {
  String: ['string'],
  // js-bson stores an integer-valued number inside the int32 range as int32
  // and any other number as double, so one Number path holds both.
  Number: ['double', 'int'],
  Date: ['date'],
  Boolean: ['bool'],
  ObjectId: ['objectId'],
  Mixed: ['mixed'],
  Buffer: ['binData'],
  Decimal128: ['decimal'],
  BigInt: ['long'],
  Double: ['double'],
  Int32: ['int'],
  UUID: ['binData'],
  Embedded: ['object'],
  Array: ['array'],
};

const INDEX_DIRECTIONS: ReadonlySet<unknown> = new Set([
  1,
  -1,
  'text',
  '2dsphere',
  'hashed',
]);
const KEPT_INDEX_OPTIONS = new Set([
  'name',
  'unique',
  'sparse',
  'partialFilterExpression',
  'expireAfterSeconds',
  'collation',
]);
const STRIPPED_INDEX_OPTIONS = new Set(['_autoIndex', 'background']);

/** The runtime SchemaType surface this module reads. */
interface RuntimeSchemaType {
  readonly instance: string;
  readonly path: string;
  readonly options?: {
    ref?: unknown;
    enum?: unknown;
    immutable?: unknown;
    min?: unknown;
    max?: unknown;
    match?: unknown;
  };
  readonly isRequired?: boolean;
  readonly defaultValue?: unknown;
  readonly enumValues?: unknown[];
  readonly schema?: Schema;
  readonly embeddedSchemaType?: RuntimeSchemaType;
  readonly $isMongooseDocumentArray?: boolean;
  readonly $isMongooseArray?: boolean;
  readonly $isSingleNested?: boolean;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSegments(a: readonly string[], b: readonly string[]): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const order = compareText(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function escapeSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      );
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function timestampsOn(option: unknown): boolean {
  if (option === true) return true;
  if (typeof option === 'object' && option !== null) {
    const { createdAt, updatedAt } = option as {
      createdAt?: unknown;
      updatedAt?: unknown;
    };
    return createdAt !== false || updatedAt !== false;
  }
  return false;
}

function describeOptions(schema: Schema): SchemaOptionsDescription {
  const options = schema.options as {
    timestamps?: unknown;
    autoIndex?: unknown;
    versionKey?: unknown;
    strict?: unknown;
  };
  const strict = options.strict;
  return {
    timestamps: timestampsOn(options.timestamps),
    autoIndex: options.autoIndex !== false,
    versionKey:
      options.versionKey === false
        ? false
        : typeof options.versionKey === 'string'
          ? options.versionKey
          : '__v',
    strict:
      typeof strict === 'boolean' || typeof strict === 'string' ? strict : true,
  };
}

function refName(ref: unknown, at: string): string {
  if (typeof ref === 'string' && ref !== '') return ref;
  const modelName = (ref as { modelName?: unknown } | null)?.modelName;
  if (typeof ref === 'function' && typeof modelName === 'string')
    return modelName;
  throw new Error(
    `UNSUPPORTED_REF ${at}: only a model name or Model is modelled`,
  );
}

function hasEnum(type: RuntimeSchemaType): boolean {
  if (Array.isArray(type.enumValues) && type.enumValues.length > 0) return true;
  const option = type.options?.enum;
  if (Array.isArray(option)) return option.length > 0;
  return typeof option === 'object' && option !== null;
}

class PathCollector {
  private readonly paths = new Map<string, ContractPath>();

  constructor(private readonly ref: string) {}

  add(
    segments: readonly string[],
    types: readonly BsonTypeName[],
    kinds: readonly string[],
    nullable = false,
  ): void {
    const escaped = segments.map(escapeSegment);
    const id = JSON.stringify(escaped);
    if (this.paths.has(id))
      throw new Error(`DUPLICATE_PATH ${escaped.join('/')}`);
    const declared = [
      ...new Set<BsonTypeName>([
        ...types,
        ...(nullable ? (['null'] as const) : []),
      ]),
    ].sort(compareText);
    const valueTypes = declared.filter((type) => type !== 'null');
    this.paths.set(id, {
      segments: escaped,
      declared_types: declared,
      observed_types: null,
      presence: null,
      disposition: 'migrate',
      null_meaning_post_flip: 'undecided',
      fidelity: declared.includes('mixed') ? 'ejson' : 'none',
      type_tag: valueTypes.length > 1,
      money: null,
      constraints: [...new Set(kinds)].sort(compareText).map((kind) => ({
        kind,
        mongo_enforced: 'no' as const,
        ref: this.ref,
      })),
      source: 'code',
    });
  }

  sorted(): ContractPath[] {
    return [...this.paths.values()].sort((a, b) =>
      compareSegments(a.segments, b.segments),
    );
  }
}

function typesOf(type: RuntimeSchemaType, at: string): readonly BsonTypeName[] {
  const types = INSTANCE_TYPES[type.instance];
  if (types === undefined) {
    throw new Error(`UNSUPPORTED_SCHEMA_TYPE ${type.instance} at ${at}`);
  }
  return types;
}

function describeElement(
  collector: PathCollector,
  element: RuntimeSchemaType | undefined,
  segments: readonly string[],
  parentRef: unknown,
): void {
  const at = segments.join('.');
  if (element === undefined)
    throw new Error(`UNSUPPORTED_SCHEMA_TYPE array without element at ${at}`);
  if (element.$isMongooseArray || element.instance === 'Array') {
    collector.add(segments, ['array'], []);
    describeElement(
      collector,
      element.embeddedSchemaType,
      [...segments, '*'],
      element.options?.ref,
    );
    return;
  }
  const kinds: string[] = [];
  if (hasEnum(element)) kinds.push('enum');
  const ref = element.options?.ref ?? parentRef;
  if (ref !== undefined && ref !== null) kinds.push(`ref:${refName(ref, at)}`);
  collector.add(segments, typesOf(element, at), kinds);
}

/** Mongoose validators that become CHECKs at the flip (§4.1), never before. */
function validatorKinds(type: RuntimeSchemaType): string[] {
  const options = type.options ?? {};
  const kinds: string[] = [];
  if (options.immutable !== undefined && options.immutable !== false) {
    kinds.push('immutable');
  }
  for (const kind of ['min', 'max', 'match'] as const) {
    if (options[kind] !== undefined && options[kind] !== null) kinds.push(kind);
  }
  return kinds;
}

function describeType(
  collector: PathCollector,
  type: RuntimeSchemaType,
  segments: readonly string[],
): void {
  const at = segments.join('.');
  const kinds: string[] = validatorKinds(type);
  if (type.isRequired) kinds.push('required');
  const defaultNull = type.defaultValue === null;
  if (defaultNull) kinds.push('default-null');

  if (type.$isMongooseDocumentArray) {
    collector.add(segments, ['array'], kinds, defaultNull);
    walkSchema(collector, type.schema!, [...segments, '*']);
    return;
  }
  if (type.$isSingleNested) {
    collector.add(segments, ['object'], kinds, defaultNull);
    walkSchema(collector, type.schema!, segments);
    return;
  }
  if (type.$isMongooseArray || type.instance === 'Array') {
    // Enum and ref apply to the elements, so they live on the `*` path.
    collector.add(segments, ['array'], kinds, defaultNull);
    describeElement(
      collector,
      type.embeddedSchemaType,
      [...segments, '*'],
      type.options?.ref,
    );
    return;
  }
  if (hasEnum(type)) kinds.push('enum');
  const ref = type.options?.ref;
  if (ref !== undefined && ref !== null) kinds.push(`ref:${refName(ref, at)}`);
  collector.add(segments, typesOf(type, at), kinds, defaultNull);
}

function walkSchema(
  collector: PathCollector,
  schema: Schema,
  prefix: readonly string[],
): void {
  const nested =
    (schema as unknown as { nested?: Record<string, unknown> }).nested ?? {};
  for (const name of Object.keys(nested)) {
    collector.add([...prefix, ...name.split('.')], ['object'], []);
  }
  schema.eachPath((name, type) => {
    describeType(collector, type as unknown as RuntimeSchemaType, [
      ...prefix,
      ...name.split('.'),
    ]);
  });
}

function jsonValue(value: unknown, at: string): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((item) => jsonValue(item, at));
  if (
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value))
      out[key] = jsonValue(item, at);
    return out;
  }
  throw new Error(
    `UNSUPPORTED_INDEX_VALUE ${at}: only JSON values are modelled`,
  );
}

function describeIndexes(schema: Schema, autoIndex: boolean): ContractIndex[] {
  const byIdentity = new Map<string, ContractIndex>();
  for (const [fields, rawOptions] of schema.indexes() as [
    Record<string, unknown>,
    Record<string, unknown>,
  ][]) {
    const options = rawOptions ?? {};
    const key: [string, IndexDirection][] = Object.entries(fields).map(
      ([field, direction]) => {
        if (!INDEX_DIRECTIONS.has(direction)) {
          throw new Error(
            `UNSUPPORTED_INDEX_KEY ${field}: ${JSON.stringify(direction)}`,
          );
        }
        return [field, direction as IndexDirection];
      },
    );
    const name =
      typeof options.name === 'string' && options.name !== ''
        ? options.name
        : key.map(([field, direction]) => `${field}_${direction}`).join('_');
    for (const option of Object.keys(options)) {
      if (
        !KEPT_INDEX_OPTIONS.has(option) &&
        !STRIPPED_INDEX_OPTIONS.has(option)
      ) {
        throw new Error(`UNSUPPORTED_INDEX_OPTION ${option} on index ${name}`);
      }
    }
    const index: ContractIndex = {
      name,
      key,
      unique: options.unique === true,
      sparse: options.sparse === true,
      source: 'code',
      autoIndex_effective: autoIndex && options._autoIndex !== false,
    };
    const described: ContractIndex = {
      name: index.name,
      key: index.key,
      unique: index.unique,
      sparse: index.sparse,
    } as ContractIndex;
    if (options.partialFilterExpression != null) {
      described.partialFilterExpression = jsonValue(
        options.partialFilterExpression,
        `${name}.partialFilterExpression`,
      ) as Record<string, unknown>;
    }
    if (options.expireAfterSeconds != null) {
      const seconds = options.expireAfterSeconds;
      if (
        typeof seconds !== 'number' ||
        !Number.isInteger(seconds) ||
        seconds < 0
      ) {
        throw new Error(
          `UNSUPPORTED_INDEX_VALUE ${name}.expireAfterSeconds: not a non-negative integer`,
        );
      }
      described.expireAfterSeconds = seconds;
    }
    if (options.collation != null) {
      described.collation = jsonValue(
        options.collation,
        `${name}.collation`,
      ) as Record<string, unknown>;
    }
    described.source = index.source;
    described.autoIndex_effective = index.autoIndex_effective;
    byIdentity.set(canonicalJson(described), described);
  }
  return [...byIdentity.entries()]
    .sort(
      ([aId, a], [bId, b]) =>
        compareText(a.name, b.name) || compareText(aId, bId),
    )
    .map(([, index]) => index);
}

/**
 * Describes one runtime schema. `ref` is `<repo-relative file>#<export>` of
 * the root schema and is stamped on every constraint.
 */
export function describeSchema(schema: Schema, ref: string): SchemaDescription {
  const options = describeOptions(schema);
  const collector = new PathCollector(ref);
  walkSchema(collector, schema, []);
  if (
    options.versionKey !== false &&
    schema.path(options.versionKey) === undefined
  ) {
    // Mongoose adds the version key when the model compiles, so it is absent
    // from schema.paths; the stored documents still carry it.
    collector.add([options.versionKey], ['int'], []);
  }
  return {
    options,
    paths: collector.sorted(),
    indexes: describeIndexes(schema, options.autoIndex),
  };
}

export interface ClassificationReport {
  /** Exported schema keys registered as a model. */
  readonly roots: readonly string[];
  /** Exported schema keys reachable through childSchemas from a root. */
  readonly embedded: readonly string[];
  /** Exported schema keys that are neither. */
  readonly orphans: readonly string[];
  /** Reachable child schemas that no module exports. */
  readonly anonymousChildren: number;
}

function classifySchemas(
  exports: readonly SchemaExport[],
  roots: ReadonlySet<Schema>,
): ClassificationReport {
  const reachable = new Set<Schema>();
  const visit = (schema: Schema): void => {
    for (const child of schema.childSchemas as { schema: Schema }[]) {
      if (reachable.has(child.schema)) continue;
      reachable.add(child.schema);
      visit(child.schema);
    }
  };
  for (const root of roots) visit(root);
  const exported = new Set(exports.map((entry) => entry.schema));
  const rootKeys: string[] = [];
  const embedded: string[] = [];
  const orphans: string[] = [];
  for (const entry of exports) {
    if (roots.has(entry.schema)) rootKeys.push(entry.key);
    else if (reachable.has(entry.schema)) embedded.push(entry.key);
    else orphans.push(entry.key);
  }
  return {
    roots: rootKeys.sort(compareText),
    embedded: embedded.sort(compareText),
    orphans: orphans.sort(compareText),
    anonymousChildren: [...reachable].filter(
      (schema) => !exported.has(schema) && !roots.has(schema),
    ).length,
  };
}

export interface ModelCollectionDescriptor {
  collection: string;
  /** Sorted, unique. */
  modelNames: string[];
  /** Repository-relative file declaring the schema export. */
  schemaFile: string;
  schemaExport: string;
  collectionResolution: 'explicit' | 'pluralized';
  options: SchemaOptionsDescription & {
    collection_resolution: 'explicit' | 'pluralized';
  };
  paths: ContractPath[];
  indexes: ContractIndex[];
  /** Registration `file:line` sites; diagnostic only, never for contracts. */
  sites: string[];
}

export interface ModelCollectionsResult {
  /** Sorted by collection; conflicted collections are left out. */
  readonly collections: readonly ModelCollectionDescriptor[];
  readonly classification: ClassificationReport;
  /** Empty when the model side is consistent; callers fail closed otherwise. */
  readonly findings: readonly ModelFinding[];
  readonly registrations: readonly Registration[];
  readonly timing: { readonly files: number; readonly loadMs: number };
}

/**
 * The model side of the generator: scans src registrations, loads every
 * schema module once, resolves collections and describes each one.
 */
export function describeModelCollections(
  apiRoot: string,
  options: { readonly repoRoot?: string } = {},
): ModelCollectionsResult {
  const repoRoot = options.repoRoot ?? defaultRepoRoot(apiRoot);
  const scan = scanRegistrations(apiRoot, { repoRoot });
  const files = new Set(discoverSchemaFiles(apiRoot));
  for (const registration of scan.registrations) {
    files.add(resolve(repoRoot, registration.schemaFile));
  }
  const loaded = loadSchemaModules([...files], repoRoot);
  const resolved = resolveCollections(scan.registrations, loaded.byKey);

  const roots = new Set<Schema>();
  for (const registration of scan.registrations) {
    const schema = loaded.byKey.get(
      schemaKey(registration.schemaFile, registration.schemaExport),
    );
    if (schema !== undefined) roots.add(schema);
  }
  const classification = classifySchemas(loaded.exports, roots);

  const collections = resolved.collections.map(
    (entry): ModelCollectionDescriptor => {
      const described = describeSchema(
        entry.schema,
        schemaKey(entry.schemaFile, entry.schemaExport),
      );
      return {
        collection: entry.collection,
        modelNames: [...entry.modelNames],
        schemaFile: entry.schemaFile,
        schemaExport: entry.schemaExport,
        collectionResolution: entry.collectionResolution,
        options: {
          ...described.options,
          collection_resolution: entry.collectionResolution,
        },
        paths: described.paths,
        indexes: described.indexes,
        sites: [...entry.sites],
      };
    },
  );

  return {
    collections,
    classification,
    findings: [
      ...scan.findings,
      ...resolved.findings,
      ...classification.orphans.map((key): ModelFinding => ({
        code: 'ORPHAN_SCHEMA',
        subject: key,
        detail:
          'exported Schema is neither registered nor embedded in a registered schema',
      })),
    ],
    registrations: scan.registrations,
    timing: { files: loaded.files.length, loadMs: loaded.elapsedMs },
  };
}
