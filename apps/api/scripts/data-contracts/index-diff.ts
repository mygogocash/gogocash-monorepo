/**
 * Code-vs-live index diff (#3044 S5): classifies every (collection, index)
 * between the code-declared indexes (code-indexes.ts) and a baselineVersion 2
 * live baseline written by export-mongo-index-baseline (#3033).
 *
 * Both sides go through that exporter's normalizeIndexSpec, so a code key is
 * compared with the live key in the same shape, and an unnamed code index
 * carries Mongo's default name (`<field>_<direction>` joined by `_`).
 *
 * Classes, per live index first and then per declared name nothing matched:
 * - match: every code source with this name agrees with the live definition,
 *   and a schema declares it (`_id_` counts as declared by every collection
 *   the code reaches).
 * - migration-owned: the same, but only migration tables or createIndex calls
 *   declare it, never a schema.
 * - definition-mismatch: a code source with this name disagrees with it.
 * - name-mismatch: no code source has this name, but one with the same
 *   definition has another name.
 * - live-undeclared: no code source has this name or this definition.
 * - declared-absent-auto: declared, absent live, and an auto-indexed schema
 *   declares it, so Mongoose builds it at the next boot.
 * - declared-absent-inert: declared and absent live, but only an
 *   autoIndex:false schema, a migration table or a createIndex call declares
 *   it, so only an explicit step creates it.
 *
 * The baseline writes partial-filter constants as relaxed EJSON, which drops
 * the Int32/Long/Double distinction, so numeric constants are compared by
 * value and every row that compared one says so. A text index is compared on
 * its fields (weights and language are not compared). A code collation is
 * compared on the fields the code sets, because the server reports every ICU
 * default. `hidden` and other live options are noted, never compared.
 *
 * The report holds index definitions, collection names and code references.
 * It never carries the baseline's target, document counts, multikey probe or
 * index build metadata: parseIndexBaseline keeps only definitions.
 */
import { normalizeIndexSpec } from '../export-mongo-index-baseline';
import type {
  CodeIndexDeclaration,
  CodeIndexInventory,
  CodeIndexSource,
  CodeIndexSurvey,
  IndexOption,
  KeyDirection,
  ModelCreateIndexesSite,
  UnresolvedCreateIndexSite,
  UnresolvedMigrationExport,
} from './code-indexes';

export const INDEX_DIFF_CLASSES = [
  'match',
  'name-mismatch',
  'definition-mismatch',
  'live-undeclared',
  'declared-absent-auto',
  'declared-absent-inert',
  'migration-owned',
] as const;

export type IndexDiffClass = (typeof INDEX_DIFF_CLASSES)[number];

/** One live index definition; nothing volatile or data-derived. */
export interface LiveIndex {
  name: string;
  key: [string, KeyDirection][];
  unique: boolean;
  sparse: boolean;
  partialFilterExpression: Record<string, unknown> | null;
  expireAfterSeconds: number | null;
  collation: Record<string, unknown> | null;
  hidden: boolean;
  otherOptions: Record<string, unknown>;
}

export interface LiveCollection {
  name: string;
  type: string;
  /** Null when the exporter skipped the collection (a view, for example). */
  indexes: LiveIndex[] | null;
  skipped: string | null;
}

export interface LiveBaseline {
  baselineVersion: 2;
  collections: LiveCollection[];
}

export interface DeclaredIndexView {
  source: CodeIndexSource | 'implicit';
  ref: string;
  name: string;
  key: [string, KeyDirection][];
  unique: boolean;
  sparse: boolean;
  partialFilterExpression: Record<string, unknown> | null;
  expireAfterSeconds: number | null;
  collation: Record<string, unknown> | null;
  unstated: IndexOption[];
  autoIndex_effective: boolean | null;
  /** Whether this source agrees with the live index; null when absent live. */
  agrees: boolean | null;
  differences: string[];
}

export interface IndexDiffRow {
  collection: string;
  /** The live name, or the declared name when absent live. */
  name: string;
  class: IndexDiffClass;
  live: LiveIndex | null;
  declared: DeclaredIndexView[];
  /** Definition fields some declaring source disagrees on. */
  differences: string[];
  notes: string[];
}

export interface IndexDiffReport {
  reportVersion: 1;
  baselineVersion: 2;
  classCounts: Record<IndexDiffClass, number>;
  comparison: {
    /** Rows whose partial filters held a numeric constant. */
    numericConstantsComparedTypeInsensitively: number;
    note: string;
  };
  collections: {
    /** Collections with live indexes that were compared. */
    compared: number;
    /** Live collections no code reaches. */
    liveOnly: string[];
    /** Code collections with declared indexes that the baseline lacks. */
    codeOnly: string[];
    /** Live collections the exporter skipped; their declarations are not judged. */
    notCompared: {
      collection: string;
      reason: string;
      declaredIndexes: number;
    }[];
  };
  rows: IndexDiffRow[];
  /** Pairs of code sources that declare one name differently. */
  codeConflicts: {
    collection: string;
    name: string;
    refs: [string, string];
    differences: string[];
  }[];
  codeSources: {
    survey: CodeIndexSurvey;
    unresolvedSites: UnresolvedCreateIndexSite[];
    unresolvedExports: UnresolvedMigrationExport[];
    modelCreateIndexesSites: ModelCreateIndexesSite[];
  };
}

const NUMERIC_NOTE =
  'The baseline writes partial-filter constants as relaxed EJSON, which drops the Int32/Long/Double distinction, so numeric constants were compared by value.';
const TEXT_OPTIONS = new Set([
  'weights',
  'default_language',
  'language_override',
  'textIndexVersion',
]);
const NUMBER_WRAPPERS = new Set([
  '$numberInt',
  '$numberLong',
  '$numberDouble',
  '$numberDecimal',
]);

const compareText = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// The baseline
// ---------------------------------------------------------------------------

function invalid(path: string): never {
  throw new Error(`BASELINE_INVALID ${path}`);
}

function parseIndex(value: unknown, at: string): LiveIndex {
  if (!isRecord(value)) invalid(at);
  if (typeof value.name !== 'string' || value.name === '') {
    invalid(`${at}.name`);
  }
  if (
    !Array.isArray(value.key) ||
    value.key.length === 0 ||
    !value.key.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === 'string' &&
        (typeof pair[1] === 'number' || typeof pair[1] === 'string'),
    )
  ) {
    invalid(`${at}.key`);
  }
  for (const flag of ['unique', 'sparse'] as const) {
    if (typeof value[flag] !== 'boolean') invalid(`${at}.${flag}`);
  }
  if (value.hidden !== undefined && typeof value.hidden !== 'boolean') {
    invalid(`${at}.hidden`);
  }
  for (const field of ['partialFilterExpression', 'collation'] as const) {
    if (value[field] !== null && !isRecord(value[field])) {
      invalid(`${at}.${field}`);
    }
  }
  if (
    value.expireAfterSeconds !== null &&
    typeof value.expireAfterSeconds !== 'number'
  ) {
    invalid(`${at}.expireAfterSeconds`);
  }
  if (value.otherOptions !== undefined && !isRecord(value.otherOptions)) {
    invalid(`${at}.otherOptions`);
  }
  const pairs = value.key as [string, KeyDirection][];
  const key = Object.fromEntries(pairs);
  if (
    Object.keys(key).join('\u0000') !== pairs.map(([f]) => f).join('\u0000')
  ) {
    // An integer-like field name would reorder in a JS object.
    invalid(`${at}.key order`);
  }
  const raw: Record<string, unknown> = {
    ...(value.otherOptions as Record<string, unknown> | undefined),
    name: value.name,
    key,
    unique: value.unique,
    sparse: value.sparse,
    hidden: value.hidden === true,
  };
  if (value.partialFilterExpression !== null) {
    raw.partialFilterExpression = value.partialFilterExpression;
  }
  if (value.expireAfterSeconds !== null) {
    raw.expireAfterSeconds = value.expireAfterSeconds;
  }
  if (value.collation !== null) raw.collation = value.collation;
  const normalized = normalizeIndexSpec(raw);
  return {
    name: normalized.name,
    key: normalized.key,
    unique: normalized.unique,
    sparse: normalized.sparse,
    partialFilterExpression: normalized.partialFilterExpression,
    expireAfterSeconds: normalized.expireAfterSeconds,
    collation: normalized.collation,
    hidden: normalized.hidden,
    otherOptions: normalized.otherOptions,
  };
}

/**
 * Validates a baselineVersion 2 document and keeps only the index
 * definitions. Throws BASELINE_VERSION_UNSUPPORTED or BASELINE_INVALID
 * <path>; messages name paths, never values.
 */
export function parseIndexBaseline(value: unknown): LiveBaseline {
  if (!isRecord(value)) invalid('root');
  if (value.baselineVersion !== 2) {
    const shown =
      typeof value.baselineVersion === 'number'
        ? String(value.baselineVersion)
        : typeof value.baselineVersion;
    throw new Error(
      `BASELINE_VERSION_UNSUPPORTED baselineVersion ${shown}: this diff reads only baselineVersion 2 (export-mongo-index-baseline --json)`,
    );
  }
  if (!Array.isArray(value.collections)) invalid('collections');
  const seen = new Set<string>();
  const collections = value.collections.map((entry, i): LiveCollection => {
    const at = `collections[${i}]`;
    if (!isRecord(entry)) invalid(at);
    if (typeof entry.name !== 'string' || entry.name === '') {
      invalid(`${at}.name`);
    }
    if (seen.has(entry.name)) invalid(`${at}.name duplicate`);
    seen.add(entry.name);
    if (entry.indexes !== null && !Array.isArray(entry.indexes)) {
      invalid(`${at}.indexes`);
    }
    if (entry.skipped !== null && typeof entry.skipped !== 'string') {
      invalid(`${at}.skipped`);
    }
    return {
      name: entry.name,
      type: typeof entry.type === 'string' ? entry.type : 'collection',
      indexes:
        entry.indexes === null
          ? null
          : (entry.indexes as unknown[]).map((index, j) =>
              parseIndex(index, `${at}.indexes[${j}]`),
            ),
      skipped:
        entry.indexes === null
          ? typeof entry.skipped === 'string'
            ? entry.skipped
            : 'skipped by the exporter'
          : null,
    };
  });
  return {
    baselineVersion: 2,
    collections: collections.sort((a, b) => compareText(a.name, b.name)),
  };
}

// ---------------------------------------------------------------------------
// Comparing two definitions
// ---------------------------------------------------------------------------

interface Comparable {
  readonly key: readonly (readonly [string, KeyDirection])[];
  readonly unique: boolean;
  readonly sparse: boolean;
  readonly partialFilterExpression: Record<string, unknown> | null;
  readonly expireAfterSeconds: number | null;
  readonly collation: Record<string, unknown> | null;
  readonly unstated?: readonly IndexOption[];
  readonly otherOptions?: Record<string, unknown>;
}

interface Comparison {
  readonly differences: string[];
  readonly notes: string[];
  readonly numeric: boolean;
}

function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (
      keys.length === 1 &&
      NUMBER_WRAPPERS.has(keys[0]!) &&
      typeof value[keys[0]!] === 'string'
    ) {
      return Number(value[keys[0]!]);
    }
  }
  return null;
}

function holdsNumber(value: unknown): boolean {
  if (numberOf(value) !== null) return true;
  if (Array.isArray(value)) return value.some(holdsNumber);
  if (isRecord(value)) return Object.values(value).some(holdsNumber);
  return false;
}

/** Deep equality with key order ignored and numbers compared by value. */
function looseEqual(a: unknown, b: unknown): boolean {
  const left = numberOf(a);
  const right = numberOf(b);
  if (left !== null || right !== null) {
    return (
      left !== null &&
      right !== null &&
      (left === right || (Number.isNaN(left) && Number.isNaN(right)))
    );
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => looseEqual(item, b[i]))
    );
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(b, key) &&
          looseEqual(a[key], b[key]),
      )
    );
  }
  return a === b;
}

/**
 * Key tokens with a text index folded to one `$text` token over its sorted
 * fields: the code writes `{ shopName: 'text' }`, listIndexes reports
 * `{ _fts: 'text', _ftsx: 1 }` with the fields in `weights`.
 */
function keyTokens(index: Comparable): {
  tokens: [string, KeyDirection][];
  text: boolean;
} {
  const tokens: [string, KeyDirection][] = [];
  const textFields: string[] = [];
  let textAt = -1;
  for (const [field, direction] of index.key) {
    const liveText = field === '_fts' || field === '_ftsx';
    if (direction === 'text' || liveText) {
      if (!liveText) textFields.push(field);
      if (textAt === -1) {
        textAt = tokens.length;
        tokens.push(['$text', '']);
      }
      continue;
    }
    tokens.push([field, direction]);
  }
  if (textAt !== -1) {
    const weights = index.otherOptions?.weights;
    const fields = isRecord(weights) ? Object.keys(weights) : textFields;
    tokens[textAt] = ['$text', [...fields].sort(compareText).join(',')];
  }
  return { tokens, text: textAt !== -1 };
}

/**
 * Compares a code declaration with a live index (`mode: 'live'`) or with
 * another code declaration (`mode: 'code'`). Options either code side leaves
 * unstated are skipped.
 */
function compareDefinitions(
  code: Comparable,
  other: Comparable,
  mode: 'live' | 'code',
): Comparison {
  const unstated = new Set<IndexOption>([
    ...(code.unstated ?? []),
    ...(other.unstated ?? []),
  ]);
  const differences: string[] = [];
  const notes: string[] = [];
  const codeKey = keyTokens(code);
  const otherKey = keyTokens(other);
  if (!looseEqual(codeKey.tokens, otherKey.tokens)) differences.push('key');
  else if (codeKey.text && mode === 'live') {
    notes.push('text-index-compared-on-fields');
  }
  for (const flag of ['unique', 'sparse'] as const) {
    if (!unstated.has(flag) && code[flag] !== other[flag]) {
      differences.push(flag);
    }
  }
  let numeric = false;
  if (!unstated.has('partialFilterExpression')) {
    const a = code.partialFilterExpression;
    const b = other.partialFilterExpression;
    if (a !== null && b !== null) {
      numeric = mode === 'live' && (holdsNumber(a) || holdsNumber(b));
      if (!looseEqual(a, b)) differences.push('partialFilterExpression');
    } else if (a !== b) differences.push('partialFilterExpression');
  }
  if (
    !unstated.has('expireAfterSeconds') &&
    !looseEqual(code.expireAfterSeconds, other.expireAfterSeconds)
  ) {
    differences.push('expireAfterSeconds');
  }
  if (!unstated.has('collation')) {
    const a = code.collation;
    const b = other.collation;
    if (mode === 'code' || a === null) {
      const simple = (value: Record<string, unknown> | null) =>
        value === null || (mode === 'live' && value.locale === 'simple');
      if (!(simple(a) && simple(b)) && !looseEqual(a, b)) {
        differences.push('collation');
      }
    } else if (
      b === null ||
      !Object.keys(a).every((field) => looseEqual(a[field], b[field]))
    ) {
      differences.push('collation');
    } else {
      notes.push('collation-compared-on-declared-fields');
    }
  }
  if (numeric) notes.push('numeric-constants-type-insensitive');
  return { differences, notes, numeric };
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

type Declared = CodeIndexDeclaration | ImplicitDeclaration;

interface ImplicitDeclaration extends Omit<
  CodeIndexDeclaration,
  'source' | 'autoIndex_effective'
> {
  source: 'implicit';
  autoIndex_effective: null;
}

function implicitId(collection: string): ImplicitDeclaration {
  return {
    collection,
    name: '_id_',
    defaultName: false,
    key: [['_id', 1]],
    unique: false,
    sparse: false,
    partialFilterExpression: null,
    expireAfterSeconds: null,
    collation: null,
    unstated: [],
    aliases: [],
    source: 'implicit',
    ref: 'mongodb: every collection has _id_',
    autoIndex_effective: null,
  };
}

function view(
  declaration: Declared,
  comparison: Comparison | null,
): DeclaredIndexView {
  return {
    source: declaration.source,
    ref: declaration.ref,
    name: declaration.name,
    key: declaration.key,
    unique: declaration.unique,
    sparse: declaration.sparse,
    partialFilterExpression: declaration.partialFilterExpression,
    expireAfterSeconds: declaration.expireAfterSeconds,
    collation: declaration.collation,
    unstated: [...declaration.unstated],
    autoIndex_effective: declaration.autoIndex_effective,
    agrees: comparison === null ? null : comparison.differences.length === 0,
    differences: comparison === null ? [] : [...comparison.differences],
  };
}

function liveNotes(index: LiveIndex): string[] {
  const notes: string[] = [];
  if (index.hidden) notes.push('live-hidden');
  const other = Object.keys(index.otherOptions).filter(
    (option) => !TEXT_OPTIONS.has(option),
  );
  if (other.length > 0)
    notes.push(`live-options-not-compared: ${other.join(',')}`);
  return notes;
}

const uniqueSorted = (items: Iterable<string>): string[] =>
  [...new Set(items)].sort(compareText);

const isSchemaish = (declaration: Declared): boolean =>
  declaration.source === 'schema' || declaration.source === 'implicit';

function classifyCollection(
  collection: string,
  liveIndexes: readonly LiveIndex[],
  declarations: readonly Declared[],
): IndexDiffRow[] {
  const groups = new Map<string, Declared[]>();
  for (const declaration of declarations) {
    const group = groups.get(declaration.name);
    if (group === undefined) groups.set(declaration.name, [declaration]);
    else group.push(declaration);
  }
  const aliases = new Map<string, string>();
  for (const declaration of declarations) {
    for (const alias of declaration.aliases) {
      if (!groups.has(alias) && !aliases.has(alias)) {
        aliases.set(alias, declaration.name);
      }
    }
  }

  const rows: IndexDiffRow[] = [];
  const consumed = new Set<string>();
  const unmatched: LiveIndex[] = [];

  for (const index of liveIndexes) {
    const viaAlias = !groups.has(index.name) && aliases.has(index.name);
    const groupName = viaAlias ? aliases.get(index.name)! : index.name;
    const group = groups.get(groupName);
    if (group === undefined) {
      unmatched.push(index);
      continue;
    }
    consumed.add(groupName);
    const comparisons = group.map((declaration) =>
      compareDefinitions(declaration, index, 'live'),
    );
    const agreeing = comparisons.every(
      (comparison) => comparison.differences.length === 0,
    );
    const notes = [
      ...(viaAlias ? ['accepted-legacy-name'] : []),
      ...comparisons.flatMap((comparison) => comparison.notes),
      ...liveNotes(index),
    ];
    rows.push({
      collection,
      name: index.name,
      class: agreeing
        ? group.some(isSchemaish)
          ? 'match'
          : 'migration-owned'
        : 'definition-mismatch',
      live: index,
      declared: group.map((declaration, i) =>
        view(declaration, comparisons[i]!),
      ),
      differences: uniqueSorted(
        comparisons.flatMap((comparison) => comparison.differences),
      ),
      notes: uniqueSorted(notes),
    });
  }

  for (const index of unmatched) {
    let renamed: {
      name: string;
      group: Declared[];
      comparisons: Comparison[];
      exact: boolean;
    } | null = null;
    // A rename is a group every source agrees with, as for a match. A group
    // only some sources agree with is still the likely counterpart, but the
    // disagreeing sources make it a definition mismatch, not a rename.
    for (const exact of [true, false]) {
      for (const [name, group] of groups) {
        if (consumed.has(name)) continue;
        const comparisons = group.map((declaration) =>
          compareDefinitions(declaration, index, 'live'),
        );
        const agree = (comparison: Comparison) =>
          comparison.differences.length === 0;
        if (exact ? comparisons.every(agree) : comparisons.some(agree)) {
          renamed = { name, group, comparisons, exact };
          break;
        }
      }
      if (renamed !== null) break;
    }
    if (renamed === null) {
      rows.push({
        collection,
        name: index.name,
        class: 'live-undeclared',
        live: index,
        declared: [],
        differences: [],
        notes: liveNotes(index),
      });
      continue;
    }
    consumed.add(renamed.name);
    rows.push({
      collection,
      name: index.name,
      class: renamed.exact ? 'name-mismatch' : 'definition-mismatch',
      live: index,
      declared: renamed.group.map((declaration, i) =>
        view(declaration, renamed!.comparisons[i]!),
      ),
      differences: uniqueSorted([
        'name',
        ...renamed.comparisons.flatMap((comparison) => comparison.differences),
      ]),
      notes: uniqueSorted([
        ...renamed.comparisons.flatMap((comparison) => comparison.notes),
        ...liveNotes(index),
      ]),
    });
  }

  for (const [name, group] of groups) {
    if (
      consumed.has(name) ||
      group.every((entry) => entry.source === 'implicit')
    ) {
      continue;
    }
    // The migration runners treat an identical index under another name as
    // satisfied (creating it again fails with IndexOptionsConflict), so a
    // declaration that some live index fully satisfies is not absent.
    const satisfier = liveIndexes.find((index) =>
      group.every(
        (declaration) =>
          compareDefinitions(declaration, index, 'live').differences.length ===
          0,
      ),
    );
    if (satisfier !== undefined) {
      rows.push({
        collection,
        name,
        class: 'name-mismatch',
        live: satisfier,
        declared: group.map((declaration) =>
          view(declaration, compareDefinitions(declaration, satisfier, 'live')),
        ),
        differences: ['name'],
        notes: uniqueSorted([`satisfied-by:${satisfier.name}`]),
      });
      continue;
    }
    const auto = group.some(
      (declaration) =>
        declaration.source === 'schema' &&
        declaration.autoIndex_effective === true,
    );
    rows.push({
      collection,
      name,
      class: auto ? 'declared-absent-auto' : 'declared-absent-inert',
      live: null,
      declared: group.map((declaration) => view(declaration, null)),
      differences: [],
      // A createIndex call site may run at boot (for example from
      // onModuleInit), so an inert row it declares can still appear.
      notes:
        !auto &&
        group.some((declaration) => declaration.source === 'create-index-call')
          ? ['may-build-at-boot']
          : [],
    });
  }
  return rows;
}

function codeConflictsOf(
  declarations: readonly CodeIndexDeclaration[],
): IndexDiffReport['codeConflicts'] {
  const groups = new Map<string, CodeIndexDeclaration[]>();
  for (const declaration of declarations) {
    const id = `${declaration.collection}\u0000${declaration.name}`;
    const group = groups.get(id);
    if (group === undefined) groups.set(id, [declaration]);
    else group.push(declaration);
  }
  const conflicts: IndexDiffReport['codeConflicts'] = [];
  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const { differences } = compareDefinitions(
          group[i]!,
          group[j]!,
          'code',
        );
        if (differences.length === 0) continue;
        conflicts.push({
          collection: group[i]!.collection,
          name: group[i]!.name,
          refs: [group[i]!.ref, group[j]!.ref],
          differences,
        });
      }
    }
  }
  return conflicts;
}

/** Classifies every (collection, index) of the code against the baseline. */
export function diffIndexes(
  inventory: CodeIndexInventory,
  baseline: LiveBaseline,
): IndexDiffReport {
  const codeCollections = new Set(inventory.collections);
  const byCollection = new Map<string, CodeIndexDeclaration[]>();
  for (const declaration of inventory.declarations) {
    codeCollections.add(declaration.collection);
    const group = byCollection.get(declaration.collection);
    if (group === undefined)
      byCollection.set(declaration.collection, [declaration]);
    else group.push(declaration);
  }

  const rows: IndexDiffRow[] = [];
  const liveOnly: string[] = [];
  const notCompared: IndexDiffReport['collections']['notCompared'] = [];
  const liveNames = new Set<string>();
  let compared = 0;
  for (const collection of baseline.collections) {
    liveNames.add(collection.name);
    const declared = byCollection.get(collection.name) ?? [];
    if (collection.indexes === null) {
      notCompared.push({
        collection: collection.name,
        reason: collection.skipped ?? 'skipped by the exporter',
        declaredIndexes: declared.length,
      });
      continue;
    }
    compared += 1;
    const known = codeCollections.has(collection.name);
    if (!known) liveOnly.push(collection.name);
    rows.push(
      ...classifyCollection(collection.name, collection.indexes, [
        ...(known ? [implicitId(collection.name)] : []),
        ...declared,
      ]),
    );
  }
  const codeOnly: string[] = [];
  for (const [collection, declared] of byCollection) {
    if (liveNames.has(collection)) continue;
    codeOnly.push(collection);
    rows.push(...classifyCollection(collection, [], declared));
  }

  rows.sort(
    (a, b) =>
      compareText(a.collection, b.collection) || compareText(a.name, b.name),
  );
  const classCounts = Object.fromEntries(
    INDEX_DIFF_CLASSES.map((name) => [name, 0]),
  ) as Record<IndexDiffClass, number>;
  for (const entry of rows) classCounts[entry.class] += 1;

  return {
    reportVersion: 1,
    baselineVersion: 2,
    classCounts,
    comparison: {
      numericConstantsComparedTypeInsensitively: rows.filter((entry) =>
        entry.notes.includes('numeric-constants-type-insensitive'),
      ).length,
      note: NUMERIC_NOTE,
    },
    collections: {
      compared,
      liveOnly: liveOnly.sort(compareText),
      codeOnly: codeOnly.sort(compareText),
      notCompared: notCompared.sort((a, b) =>
        compareText(a.collection, b.collection),
      ),
    },
    rows,
    codeConflicts: codeConflictsOf(inventory.declarations),
    codeSources: {
      survey: { ...inventory.survey },
      unresolvedSites: inventory.unresolvedSites.map((site) => ({ ...site })),
      unresolvedExports: inventory.unresolvedExports.map((entry) => ({
        ...entry,
      })),
      modelCreateIndexesSites: inventory.modelCreateIndexesSites.map(
        (site) => ({
          ...site,
        }),
      ),
    },
  };
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

const SECTION_ORDER: readonly IndexDiffClass[] = [
  'definition-mismatch',
  'name-mismatch',
  'live-undeclared',
  'declared-absent-auto',
  'migration-owned',
  'declared-absent-inert',
];

function refsOf(row: IndexDiffRow): string {
  const refs = uniqueSorted(
    row.declared
      .filter((entry) => entry.source !== 'implicit')
      .map((entry) => entry.ref),
  );
  return refs.length === 0 ? '' : ` (${refs.join(', ')})`;
}

/** A short markdown summary: class counts, then the rows that need a look. */
export function formatIndexDiffMarkdown(report: IndexDiffReport): string {
  const lines = [
    '# Code-vs-live index diff (#3044)',
    '',
    `Baseline version ${report.baselineVersion}. Compared ${report.collections.compared} live collection(s); ${report.rows.length} row(s).`,
    '',
    '| Class | Count |',
    '| --- | --- |',
    ...INDEX_DIFF_CLASSES.map(
      (name) => `| ${name} | ${report.classCounts[name]} |`,
    ),
    '',
    `Numeric partial-filter constants compared type-insensitively in ${report.comparison.numericConstantsComparedTypeInsensitively} row(s). ${report.comparison.note}`,
  ];
  if (report.collections.liveOnly.length > 0) {
    lines.push(
      '',
      `Live collections no code reaches: ${report.collections.liveOnly.map((name) => `\`${name}\``).join(', ')}.`,
    );
  }
  if (report.collections.notCompared.length > 0) {
    lines.push(
      '',
      `Not compared (skipped by the exporter): ${report.collections.notCompared.map((entry) => `\`${entry.collection}\` (${entry.reason})`).join(', ')}.`,
    );
  }
  // Rows of a collection the baseline lacks are summarized per collection
  // below; the JSON report keeps every row.
  const codeOnly = new Set(report.collections.codeOnly);
  for (const name of SECTION_ORDER) {
    const matching = report.rows.filter(
      (entry) => entry.class === name && !codeOnly.has(entry.collection),
    );
    if (matching.length === 0) continue;
    lines.push('', `## ${name} (${matching.length})`, '');
    for (const entry of matching) {
      const differences =
        entry.differences.length > 0 ? `: ${entry.differences.join(', ')}` : '';
      lines.push(
        `- \`${entry.collection}.${entry.name}\`${differences}${refsOf(entry)}`,
      );
    }
  }
  if (codeOnly.size > 0) {
    lines.push(
      '',
      `## Collections with declared indexes that the baseline lacks (${codeOnly.size})`,
      '',
    );
    for (const collection of report.collections.codeOnly) {
      const declared = report.rows.filter(
        (entry) => entry.collection === collection,
      );
      const auto = declared.filter(
        (entry) => entry.class === 'declared-absent-auto',
      ).length;
      lines.push(
        `- \`${collection}\`: ${declared.length} declared (${auto} declared-absent-auto, ${declared.length - auto} declared-absent-inert)`,
      );
    }
  }
  if (report.codeConflicts.length > 0) {
    lines.push(
      '',
      `## Code sources that disagree (${report.codeConflicts.length})`,
      '',
    );
    for (const conflict of report.codeConflicts) {
      lines.push(
        `- \`${conflict.collection}.${conflict.name}\`: ${conflict.differences.join(', ')} (${conflict.refs.join(' vs ')})`,
      );
    }
  }
  const { unresolvedSites, unresolvedExports, modelCreateIndexesSites } =
    report.codeSources;
  lines.push(
    '',
    `## Unresolved createIndex sites (${unresolvedSites.length})`,
    '',
  );
  lines.push(
    'These calls are not read. A call that loops over an exported migration table is covered by that table (migration-const); an index only such a call creates shows as live-undeclared.',
    '',
  );
  for (const site of unresolvedSites) {
    lines.push(`- ${site.file}:${site.line}: ${site.reason}`);
  }
  if (unresolvedExports.length > 0) {
    lines.push(
      '',
      `## Unresolved migration exports (${unresolvedExports.length})`,
      '',
    );
    for (const entry of unresolvedExports) {
      lines.push(`- ${entry.file}#${entry.exportName}: ${entry.reason}`);
    }
  }
  if (modelCreateIndexesSites.length > 0) {
    lines.push(
      '',
      `## Model createIndexes() calls (${modelCreateIndexesSites.length})`,
      '',
      "Each builds its schema's declared indexes at runtime, even under autoIndex:false, so a declared-absent-inert row on that collection may be built by this call.",
      '',
    );
    for (const site of modelCreateIndexesSites) {
      lines.push(`- ${site.file}:${site.line}: ${site.receiver}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
