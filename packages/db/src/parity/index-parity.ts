// Index parity (#3026, plan §4): every Mongo index in a baseline against the
// indexes Postgres holds once the DDL is applied. The baseline is definitions
// only, from the code contracts (codeBaseline) or from
// export-mongo-index-baseline --json (fromBaselineV2); document counts,
// build metadata and multikey probes never enter it.
//
// The expected Postgres definition is derived from the Mongo spec here,
// independently of the emitter, so an emitter regression shows up as a
// mismatch instead of agreeing with itself. Indexes the emitter deliberately
// leaves out are waived by its own reason code; anything else needs an entry
// with a reason in waivers/index-parity.json, and an entry that no longer
// covers a failure fails as stale.
//
// Only tables derived from contracts are in scope: sync tables, link-owner
// tables, child tables and trigger functions are someone else's contract.

import type { BsonTypeName, Contract, ContractPath } from "../contract.ts";
import { resolveDomain, type Domains } from "../ddl/domains.ts";
import { emitContract } from "../ddl/emit.ts";
import { pgName } from "../ddl/identifiers.ts";
import type { CatalogIndex, CatalogIndexKey } from "./pg-catalog.ts";

export interface BaselineIndex {
  readonly collection: string;
  readonly name: string;
  readonly key: readonly (readonly [string, number | string])[];
  readonly unique: boolean;
  readonly sparse: boolean;
  readonly partialFilterExpression?: Record<string, unknown>;
  readonly expireAfterSeconds?: number;
  readonly collation?: Record<string, unknown>;
}

export type ParityClass = "match" | "missing" | "definition-mismatch" | "extra";

export interface ParityRow {
  readonly collection: string;
  /** The Mongo index name; for an extra index, the Postgres index name. */
  readonly index: string;
  readonly class: ParityClass;
  /** `schema.name` of the Postgres index compared, or null when none is. */
  readonly pgIndex: string | null;
  /** The Postgres predicate text, recorded; its semantics are the translator's tests. */
  readonly predicate: string | null;
  readonly differences: readonly string[];
  /** Why a non-match is accepted: the emitter's reason code or a waiver's reason. */
  readonly waiver: {
    readonly by: "emitter" | "waiver";
    readonly reason: string;
  } | null;
}

export interface ParityReport {
  /** Every baseline index, then every extra index, by collection and name. */
  readonly rows: readonly ParityRow[];
  /** Rows that are not a match and that nothing waives. */
  readonly failures: readonly ParityRow[];
  /** Waivers that cover no failure, one line each. */
  readonly staleWaivers: readonly string[];
  readonly ok: boolean;
}

export interface ParityOptions {
  /** The contracts the DDL was generated from: they decide the tables in scope. */
  readonly contracts: readonly Contract[];
  readonly domains: Domains;
  /** The parsed waivers/index-parity.json document; validated here. */
  readonly waivers: unknown;
}

class IndexParityError extends Error {
  constructor(code: string, detail: string) {
    super(`${code} ${detail}`);
    this.name = "IndexParityError";
  }
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Mongo stores the binary `simple` collation as none at all. */
function collationOf(
  collation: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
  if (!isRecord(collation) || collation.locale === "simple") return undefined;
  return collation;
}

function definition(
  collection: string,
  index: {
    name: string;
    key: readonly (readonly [string, number | string])[];
    unique: boolean;
    sparse: boolean;
    partialFilterExpression?: Record<string, unknown> | null;
    expireAfterSeconds?: number | null;
    collation?: Record<string, unknown> | null;
  },
): BaselineIndex {
  const collation = collationOf(index.collation);
  return {
    collection,
    name: index.name,
    key: index.key.map(([field, direction]) => [field, direction] as const),
    unique: index.unique,
    sparse: index.sparse,
    ...(isRecord(index.partialFilterExpression)
      ? { partialFilterExpression: index.partialFilterExpression }
      : {}),
    ...(typeof index.expireAfterSeconds === "number"
      ? { expireAfterSeconds: index.expireAfterSeconds }
      : {}),
    ...(collation === undefined ? {} : { collation }),
  };
}

const byCollectionAndName = (a: BaselineIndex, b: BaselineIndex) =>
  compareText(a.collection, b.collection) || compareText(a.name, b.name);

/**
 * The code-declared indexes of every contract, plus the `_id_` index Mongo
 * always has. Exact repeats are dropped; a name declared twice with two
 * definitions stays twice, as the emitter reports it.
 */
export function codeBaseline(contracts: readonly Contract[]): BaselineIndex[] {
  const out: BaselineIndex[] = [];
  for (const contract of contracts) {
    const collection = contract.namespace.collection;
    const declared = contract.indexes.map((index) =>
      definition(collection, index),
    );
    if (!declared.some((index) => index.name === "_id_")) {
      declared.unshift(
        definition(collection, {
          name: "_id_",
          key: [["_id", 1]],
          unique: false,
          sparse: false,
        }),
      );
    }
    const seen = new Set<string>();
    for (const index of declared) {
      const text = JSON.stringify(index);
      if (seen.has(text)) continue;
      seen.add(text);
      out.push(index);
    }
  }
  return out.sort(byCollectionAndName);
}

/**
 * Adapts export-mongo-index-baseline --json (baselineVersion 2 only) to
 * definitions. target, estimatedDocumentCount, summary, meta, hidden,
 * otherOptions, uniqueNulls, pgTraits and the multikey probes are dropped.
 */
export function fromBaselineV2(json: unknown): BaselineIndex[] {
  const invalid = (at: string): never => {
    throw new IndexParityError("BASELINE_INVALID", at);
  };
  if (!isRecord(json)) invalid("root is not an object");
  const root = json as Record<string, unknown>;
  if (root.baselineVersion !== 2) {
    const shown =
      typeof root.baselineVersion === "number"
        ? String(root.baselineVersion)
        : typeof root.baselineVersion;
    throw new IndexParityError(
      "BASELINE_VERSION_UNSUPPORTED",
      `baselineVersion ${shown}: only baselineVersion 2 (export-mongo-index-baseline --json) is read`,
    );
  }
  if (!Array.isArray(root.collections)) invalid("collections");
  const out: BaselineIndex[] = [];
  const collections = new Set<string>();
  (root.collections as unknown[]).forEach((entry, i) => {
    const at = `collections[${i}]`;
    if (!isRecord(entry)) return invalid(at);
    if (typeof entry.name !== "string" || entry.name === "") {
      return invalid(`${at}.name`);
    }
    if (collections.has(entry.name)) invalid(`${at}.name duplicate`);
    collections.add(entry.name);
    if (entry.indexes === null) return;
    if (!Array.isArray(entry.indexes)) return invalid(`${at}.indexes`);
    entry.indexes.forEach((raw: unknown, j: number) => {
      const where = `${at}.indexes[${j}]`;
      if (!isRecord(raw)) return invalid(where);
      if (typeof raw.name !== "string" || raw.name === "") {
        return invalid(`${where}.name`);
      }
      const key = raw.key;
      if (
        !Array.isArray(key) ||
        key.length === 0 ||
        !key.every(
          (part: unknown) =>
            Array.isArray(part) &&
            part.length === 2 &&
            typeof part[0] === "string" &&
            (typeof part[1] === "number" || typeof part[1] === "string"),
        )
      ) {
        return invalid(`${where}.key`);
      }
      if (typeof raw.unique !== "boolean") invalid(`${where}.unique`);
      if (typeof raw.sparse !== "boolean") invalid(`${where}.sparse`);
      const optional = (field: string, ok: (value: unknown) => boolean) => {
        const value = raw[field];
        if (value !== undefined && value !== null && !ok(value)) {
          invalid(`${where}.${field}`);
        }
      };
      optional("partialFilterExpression", isRecord);
      optional("expireAfterSeconds", (value) => typeof value === "number");
      optional("collation", isRecord);
      out.push(
        definition(entry.name as string, {
          name: raw.name,
          key: key as [string, number | string][],
          unique: raw.unique as boolean,
          sparse: raw.sparse as boolean,
          partialFilterExpression: raw.partialFilterExpression as
            Record<string, unknown> | null | undefined,
          expireAfterSeconds: raw.expireAfterSeconds as
            number | null | undefined,
          collation: raw.collation as
            Record<string, unknown> | null | undefined,
        }),
      );
    });
  });
  return out.sort(byCollectionAndName);
}

// ---------------------------------------------------------------------------
// Waivers
// ---------------------------------------------------------------------------

interface IndexWaiver {
  readonly collection: string;
  readonly index: string;
  readonly reason: string;
  readonly issue: string;
}

const WAIVER_KEYS = ["collection", "index", "reason", "issue"] as const;

function parseWaivers(value: unknown): IndexWaiver[] {
  const fail = (detail: string): never => {
    throw new IndexParityError("INDEX_WAIVERS_INVALID", detail);
  };
  if (!isRecord(value)) fail("root is not an object");
  const doc = value as Record<string, unknown>;
  for (const key of Object.keys(doc)) {
    if (key !== "version" && key !== "waivers") fail(`unknown key ${key}`);
  }
  if (doc.version !== 1) fail("version must be 1");
  if (!Array.isArray(doc.waivers)) fail("waivers must be an array");
  const seen = new Set<string>();
  return (doc.waivers as unknown[]).map((entry, i) => {
    const at = `waivers[${i}]`;
    if (!isRecord(entry)) return fail(`${at} is not an object`);
    for (const key of Object.keys(entry)) {
      if (!(WAIVER_KEYS as readonly string[]).includes(key)) {
        fail(`${at} unknown key ${key}`);
      }
    }
    for (const key of WAIVER_KEYS) {
      const field = entry[key];
      if (typeof field !== "string" || field.trim() === "") {
        fail(`${at}.${key} is required`);
      }
    }
    if (!/^#\d+$/.test(entry.issue as string)) {
      fail(`${at}.issue must name an issue as #<number>`);
    }
    const id = `${entry.collection as string}.${entry.index as string}`;
    if (seen.has(id)) fail(`${at} repeats ${id}`);
    seen.add(id);
    return entry as unknown as IndexWaiver;
  });
}

// ---------------------------------------------------------------------------
// The expected Postgres definition, derived from the Mongo spec
// ---------------------------------------------------------------------------

interface ExpectedKey {
  readonly field: string;
  readonly column: string;
  readonly lower: boolean;
  readonly desc: boolean;
  /**
   * For a unique over a Mixed or multi-typed path (plan §4), the
   * (type_class, canonical_value) key: `mongo_key(<a>, <b>, <folded>)` over
   * the field's two cells, unquoted; null for a key on the column itself.
   */
  readonly key: string | null;
}

interface Expected {
  readonly method: "btree" | "gin";
  readonly keys: readonly ExpectedKey[];
  readonly unique: boolean;
  readonly nullsNotDistinct: boolean;
  /** Why a predicate must exist, or null for a full index. */
  readonly predicate: string | null;
}

const NUMERIC: ReadonlySet<BsonTypeName> = new Set([
  "double",
  "int",
  "long",
  "decimal",
]);
/** The types a typed column holds (plan §4); any other type is Mixed storage. */
const SCALAR: ReadonlySet<BsonTypeName> = new Set([
  ...NUMERIC,
  "string",
  "objectId",
  "bool",
  "date",
  "binData",
  "timestamp",
  "regex",
  "symbol",
  "javascript",
]);
const keyOf = (a: string, b: string, folded: boolean) =>
  `mongo_key(${a}, ${b}, ${folded})`;

function valueTypes(path: ContractPath | undefined): BsonTypeName[] {
  if (path === undefined) return [];
  const observed = Object.keys(path.observed_types ?? {}) as BsonTypeName[];
  return [...new Set([...path.declared_types, ...observed])].filter(
    (type) => type !== "null" && type !== "undefined",
  );
}

class Underivable extends Error {}

function expectedFor(index: BaselineIndex, contract: Contract): Expected {
  const top = new Map(
    contract.paths
      .filter((path) => path.segments.length === 1)
      .map((path) => [path.segments[0]!, path]),
  );
  const isArray = (field: string) =>
    valueTypes(top.get(field)).includes("array") ||
    contract.paths.some(
      (path) => path.segments[0] === field && path.segments[1] === "*",
    );

  const collation = index.collation;
  let fold = false;
  if (collation !== undefined) {
    const strength =
      typeof collation.strength === "number" ? collation.strength : 3;
    if (strength < 2 || (strength === 2 && collation.caseLevel === true)) {
      throw new Underivable(
        `collation strength ${strength} needs a nondeterministic ICU collation`,
      );
    }
    fold = strength === 2;
  }

  const keys = index.key.map(([field, direction]): ExpectedKey => {
    if (typeof direction === "string") {
      throw new Underivable(`a ${direction} key`);
    }
    if (field.includes(".")) throw new Underivable("a nested key");
    const desc = direction === -1;
    if (field === "_id") {
      const types = valueTypes(top.get("_id"));
      const plain =
        types.length === 1 &&
        (types[0] === "objectId" || types[0] === "string");
      // A multi-typed _id is (id__t, id); a unique keys it by class.
      const key = !plain && index.unique ? keyOf("id__t", "id", fold) : null;
      return { field, column: "id", lower: false, desc, key };
    }
    const path = top.get(field);
    if (path === undefined) {
      throw new Underivable("a key field the contract does not declare");
    }
    const types = valueTypes(path);
    const moneyText =
      path.money !== null &&
      types.includes("string") &&
      types.every((type) => type === "string" || NUMERIC.has(type));
    const column = pgName(moneyText ? `${field}_text` : field);
    const mixed =
      types.length === 0 ||
      types.some((type) => !SCALAR.has(type)) ||
      path.fidelity !== "none" ||
      contract.paths.some(
        (other) => other.segments.length > 1 && other.segments[0] === field,
      );
    const tagged = types.length > 1 || path.type_tag;
    let key: string | null = null;
    if (index.unique && mixed) {
      key = keyOf(pgName(`${field}_ejson`), pgName(`${field}_state`), fold);
    } else if (index.unique && tagged) {
      key = keyOf(pgName(`${field}__t`), column, fold);
    }
    return {
      field,
      column,
      lower: fold && types.length === 1 && types[0] === "string",
      desc,
      key,
    };
  });

  const arrayKey = keys.some(
    (key) => key.field !== "_id" && isArray(key.field),
  );
  const gin = arrayKey && keys.length === 1 && !index.unique;
  if (arrayKey && !gin) {
    throw new Underivable("an array key in a compound or unique index");
  }
  const reasons = [
    ...(index.sparse ? ["sparse"] : []),
    ...(index.partialFilterExpression ? ["partial filter"] : []),
  ];
  return {
    method: gin ? "gin" : "btree",
    keys,
    unique: index.unique,
    nullsNotDistinct: index.unique,
    predicate: reasons.length > 0 ? reasons.join(" and ") : null,
  };
}

function unquote(identifier: string): string {
  return identifier.startsWith('"') && identifier.endsWith('"')
    ? identifier.slice(1, -1).replaceAll('""', '"')
    : identifier;
}

/** A call of a mongo_key overload, schema-qualified or not, as pg_get_indexdef prints it. */
const MONGO_KEY_CALL =
  /^(?:(?:"(?:[^"]|"")+"|[^".(),]+)\.)?mongo_key\(((?:"(?:[^"]|"")+"|[^",()]+)(?:, (?:"(?:[^"]|"")+"|[^",()]+))*)\)$/;
const ARGUMENT = /"(?:[^"]|"")+"|[^",()]+/g;

function describeFound(key: CatalogIndexKey): string {
  if (key.column !== null) return `column ${key.column}`;
  const lower = /^lower\((.+)\)$/.exec(key.definition);
  if (lower !== null) return `lower(${unquote(lower[1]!)})`;
  const call = MONGO_KEY_CALL.exec(key.definition);
  if (call !== null) {
    const args = call[1]!.match(ARGUMENT)!.map((arg) => unquote(arg.trim()));
    return `mongo_key(${args.join(", ")})`;
  }
  return `expression ${key.definition}`;
}

function differencesOf(expected: Expected, found: CatalogIndex): string[] {
  const out: string[] = [];
  if (found.method !== expected.method) {
    out.push(`method: expected ${expected.method}, found ${found.method}`);
  }
  if (found.keys.length !== expected.keys.length) {
    out.push(
      `keys: expected ${expected.keys.length}, found ${found.keys.length}`,
    );
  }
  expected.keys.forEach((key, position) => {
    const actual = found.keys[position];
    if (actual === undefined) return;
    const label = `key ${position + 1}`;
    const want =
      key.key ?? (key.lower ? `lower(${key.column})` : `column ${key.column}`);
    const have = describeFound(actual);
    if (want !== have) out.push(`${label}: expected ${want}, found ${have}`);
    if (expected.method === "gin") {
      if (actual.opclass !== "jsonb_path_ops") {
        out.push(
          `${label} (${key.field}) operator class: expected jsonb_path_ops, found ${actual.opclass ?? "none"}`,
        );
      }
    } else if (actual.desc !== key.desc) {
      out.push(
        `${label} (${key.field}): expected ${key.desc ? "DESC" : "ASC"}, found ${actual.desc ? "DESC" : "ASC"}`,
      );
    }
  });
  if (found.unique !== expected.unique) {
    out.push(`unique: expected ${expected.unique}, found ${found.unique}`);
  }
  if (found.nullsNotDistinct !== expected.nullsNotDistinct) {
    out.push(
      `nulls not distinct: expected ${expected.nullsNotDistinct}, found ${found.nullsNotDistinct}`,
    );
  }
  if (expected.predicate !== null && found.predicate === null) {
    out.push(`predicate: expected one (${expected.predicate}), found none`);
  }
  if (expected.predicate === null && found.predicate !== null) {
    out.push(`predicate: expected none, found ${found.predicate}`);
  }
  return out;
}

const isTaggedPrimary = (found: CatalogIndex) =>
  found.keys.length === 2 &&
  found.keys[0]!.column === "id__t" &&
  found.keys[1]!.column === "id";

/** Mongo's _id index on a multi-typed _id, beside the (id__t, id) primary key. */
const ID_KEY_INDEX: Expected = {
  method: "btree",
  keys: [
    {
      field: "_id",
      column: "id",
      lower: false,
      desc: false,
      key: keyOf("id__t", "id", false),
    },
  ],
  unique: true,
  nullsNotDistinct: true,
  predicate: null,
};

/**
 * The primary key stands for `_id_`: its last key column is id. A
 * (id__t, id) key keeps Int32 5 and Double 5.0 apart, so Mongo's _id equality
 * needs its (type_class, canonical_value) unique index `<table>___id_` too.
 */
function primaryDifferences(
  found: CatalogIndex,
  idKey: CatalogIndex | null,
  idKeyName: string,
): string[] {
  const columns = found.keys.map((key) => key.column);
  const plain = columns.length === 1 && columns[0] === "id";
  if (!plain && !isTaggedPrimary(found)) {
    return [
      `primary key: expected (id) or (id__t, id), found (${columns.join(", ")})`,
    ];
  }
  if (plain) return [];
  if (idKey === null) {
    return [
      `primary key (id__t, id): expected the (type_class, canonical_value) unique index ${idKeyName}, found none`,
    ];
  }
  return differencesOf(ID_KEY_INDEX, idKey).map(
    (difference) => `${idKeyName} ${difference}`,
  );
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

interface Scope {
  readonly contract: Contract;
  /** null for an exclude-ephemeral collection, which has no table. */
  readonly schema: string | null;
  readonly table: string;
  readonly deferred: readonly string[];
}

/** The emitter's reason code for leaving this index out, if it did. */
function deferredCode(scope: Scope, name: string): string | null {
  for (const line of scope.deferred) {
    const code = /^\[([a-z0-9-]+)\] /.exec(line)?.[1];
    if (code === undefined || code === "key-width" || code === "ttl") continue;
    const rest = line.slice(code.length + 3);
    if (
      rest.startsWith(`index ${name}: `) ||
      rest.startsWith(`unique ${name}: `)
    ) {
      return code;
    }
  }
  return null;
}

const tableKey = (schema: string, table: string) => `${schema}\u0000${table}`;

export function compareIndexParity(
  baseline: readonly BaselineIndex[],
  catalog: readonly CatalogIndex[],
  options: ParityOptions,
): ParityReport {
  const waivers = parseWaivers(options.waivers);

  const scopes = new Map<string, Scope>();
  for (const contract of options.contracts) {
    const collection = contract.namespace.collection;
    if (scopes.has(collection)) {
      throw new IndexParityError(
        "INDEX_PARITY_INPUT",
        `two contracts for ${collection}`,
      );
    }
    if (contract.collection_disposition === "exclude-ephemeral") {
      scopes.set(collection, {
        contract,
        schema: null,
        table: "",
        deferred: [],
      });
      continue;
    }
    const schema = resolveDomain(contract, options.domains);
    scopes.set(collection, {
      contract,
      schema,
      table: pgName(collection),
      deferred: emitContract(contract, { schema }).deferred,
    });
  }
  const owner = new Map<string, string>();
  for (const [collection, scope] of scopes) {
    if (scope.schema !== null) {
      owner.set(tableKey(scope.schema, scope.table), collection);
    }
  }
  const onTable = new Map<string, CatalogIndex[]>();
  for (const index of catalog) {
    const key = tableKey(index.schema, index.table);
    if (!owner.has(key)) continue;
    onTable.set(key, [...(onTable.get(key) ?? []), index]);
  }

  interface Pending {
    readonly entry: BaselineIndex;
    readonly scope: Scope | undefined;
    readonly expected: Expected | string;
    found: CatalogIndex | null;
    /** For `_id_` on a (id__t, id) primary key, its class-key unique index. */
    idKey: CatalogIndex | null;
  }
  const claimed = new Set<CatalogIndex>();
  const pending: Pending[] = [...baseline]
    .sort(byCollectionAndName)
    .map((entry) => {
      const scope = scopes.get(entry.collection);
      let expected: Expected | string =
        "no contract derives a table for this collection";
      if (scope !== undefined) {
        try {
          expected = expectedFor(entry, scope.contract);
        } catch (error) {
          if (!(error instanceof Underivable)) throw error;
          expected = `cannot derive the Postgres definition: ${error.message}`;
        }
      }
      return { entry, scope, expected, found: null, idKey: null };
    });

  // By name first: the primary key for _id_, else <table>__<index>.
  for (const item of pending) {
    const { scope, entry } = item;
    if (scope === undefined || scope.schema === null) continue;
    const candidates = onTable.get(tableKey(scope.schema, scope.table)) ?? [];
    const wanted = pgName(`${scope.table}__${entry.name}`);
    const found = candidates.find((index) =>
      entry.name === "_id_"
        ? index.primary
        : !index.primary && index.name === wanted,
    );
    if (found !== undefined && !claimed.has(found)) {
      item.found = found;
      claimed.add(found);
    }
    if (
      entry.name === "_id_" &&
      found !== undefined &&
      isTaggedPrimary(found)
    ) {
      const idKey = candidates.find(
        (index) => !index.primary && index.name === wanted,
      );
      if (idKey !== undefined && !claimed.has(idKey)) {
        item.idKey = idKey;
        claimed.add(idKey);
      }
    }
  }
  // Then by definition, for an index that exists under another name.
  for (const item of pending) {
    const { scope, entry, expected } = item;
    if (item.found !== null || scope === undefined || scope.schema === null) {
      continue;
    }
    if (entry.name === "_id_" || typeof expected === "string") continue;
    const found = (onTable.get(tableKey(scope.schema, scope.table)) ?? [])
      .filter((index) => !index.primary && !claimed.has(index))
      .find((index) => differencesOf(expected, index).length === 0);
    if (found !== undefined) {
      item.found = found;
      claimed.add(found);
    }
  }

  const rows: ParityRow[] = pending.map((item) => {
    const { entry, scope, expected, found } = item;
    let parityClass: ParityClass = "missing";
    let differences: string[] = [];
    if (found !== null) {
      differences =
        entry.name === "_id_"
          ? primaryDifferences(
              found,
              item.idKey,
              `${found.schema}.${pgName(`${scope!.table}___id_`)}`,
            )
          : typeof expected === "string"
            ? [expected]
            : differencesOf(expected, found);
      parityClass = differences.length === 0 ? "match" : "definition-mismatch";
    } else if (typeof expected === "string") {
      differences = [expected];
    }
    // The emitter's reason covers an index it left out, never one that
    // exists under its name with another definition.
    let waiver: ParityRow["waiver"] = null;
    if (parityClass === "missing" && scope !== undefined) {
      const code =
        scope.schema === null
          ? "exclude-ephemeral"
          : deferredCode(scope, entry.name);
      if (code !== null) waiver = { by: "emitter", reason: code };
    }
    return {
      collection: entry.collection,
      index: entry.name,
      class: parityClass,
      pgIndex: found === null ? null : `${found.schema}.${found.name}`,
      predicate: found?.predicate ?? null,
      differences,
      waiver,
    };
  });

  for (const [key, indexes] of onTable) {
    for (const index of indexes) {
      if (index.primary || claimed.has(index)) continue;
      rows.push({
        collection: owner.get(key)!,
        index: index.name,
        class: "extra",
        pgIndex: `${index.schema}.${index.name}`,
        predicate: index.predicate,
        differences: [],
        waiver: null,
      });
    }
  }
  rows.sort(
    (a, b) =>
      compareText(a.collection, b.collection) || compareText(a.index, b.index),
  );

  const staleWaivers: string[] = [];
  const waived = rows.map((row) => {
    const entry = waivers.find(
      (waiver) =>
        waiver.collection === row.collection && waiver.index === row.index,
    );
    if (entry === undefined || row.class === "match" || row.waiver !== null)
      return row;
    return { ...row, waiver: { by: "waiver" as const, reason: entry.reason } };
  });
  for (const waiver of waivers) {
    const id = `${waiver.collection}.${waiver.index}`;
    const matching = rows.filter(
      (row) =>
        row.collection === waiver.collection && row.index === waiver.index,
    );
    if (matching.length === 0) {
      staleWaivers.push(`${id}: matches no index`);
    } else if (matching.every((row) => row.class === "match")) {
      staleWaivers.push(`${id}: the index now matches`);
    } else if (
      matching.every((row) => row.class === "match" || row.waiver !== null)
    ) {
      const codes = [
        ...new Set(
          matching.flatMap((row) => (row.waiver ? [row.waiver.reason] : [])),
        ),
      ];
      staleWaivers.push(
        `${id}: the emitter already defers it (${codes.join(", ")})`,
      );
    }
  }
  staleWaivers.sort(compareText);

  const failures = waived.filter(
    (row) => row.class !== "match" && row.waiver === null,
  );
  return {
    rows: waived,
    failures,
    staleWaivers,
    ok: failures.length === 0 && staleWaivers.length === 0,
  };
}
