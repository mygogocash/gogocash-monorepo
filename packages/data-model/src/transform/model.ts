// The transform model: one contract's D1 column layout, resolved into the
// slots the document/row codec fills (D2, plan section 4).
//
// The layout is the emitter's own (packages/db emitContract), so the codec and
// the draft DDL cannot disagree on a column name. The emitter does not export
// its type mapping, so the few rules that decide a column's SQL type are
// mirrored here; test/transform/derived.spec.ts checks every cell name the
// codec writes against the emitted CREATE TABLE statements.

import type {
  BsonTypeName,
  Contract,
  ContractPath,
} from "../../../db/src/contract.ts";
import { emitContract, type ColumnLayout } from "../../../db/src/ddl/emit.ts";
import { BSON_TYPE } from "../bson-walk.ts";
import { nameBytes } from "./bson-bytes.ts";
import { TransformError } from "./rows.ts";

/**
 * Row cells the codec keeps in memory that the D1 emitter has no column for:
 * none since #3026 put the codec cells below in the draft DDL. Pinned empty
 * by test/transform/derived.spec.ts so a gap cannot open silently.
 */
export const ROW_COLUMNS_NOT_IN_DDL: readonly string[] = Object.freeze([]);

// The codec cells, each a D1 column (packages/db emit.ts):
// - the verbatim-bytes envelope: key order, irregular extras, an _id or
//   array element the typed columns cannot carry, on every table;
// - a Double -0 in a numeric or text column, whose text is '0' (decision 12),
//   named from that column;
// - a non-zero binary subtype beside a bytea column, named from that column.
export const EXTRA_BSON = "_extra_bson";
export const negZeroCell = (column: string) => `${column}_neg_zero`;
export const subtypeCell = (column: string) => `${column}__subtype`;

/** How a typed column holds its value (the emitter's SQL type, by class). */
export type SqlClass =
  | "objectId"
  | "text"
  | "integer"
  | "bigint"
  | "double"
  | "numeric"
  | "boolean"
  | "timestamptz"
  | "bytea";

export interface MoneyRule {
  readonly money: NonNullable<ContractPath["money"]>;
  /** Where the currency sits, relative to the slot's own document; null when fixed. */
  readonly currency: readonly string[] | null;
  /** True when `currency` is resolved from the root document instead. */
  readonly currencyFromRoot: boolean;
}

/**
 * A derived numeric copy of a money value whose fidelity column stays
 * authoritative until the flip (#3026): a money leaf below a subdocument, or
 * a Mixed money leaf's own value in a child table (`below` empty, its
 * currency read beside it). toMongo never reads it.
 */
export interface MoneyCopy {
  readonly column: string;
  /** Segments below the structured field, e.g. ['firstTimeBonusAmount']; empty for the slot's own value. */
  readonly below: readonly string[];
  readonly mongoPath: string;
  readonly rule: MoneyRule;
}

export type SlotShape =
  | {
      readonly kind: "id";
      readonly column: string;
      readonly tag: string | null;
      /** The single declared BSON type of a scalar key; null for (id__t, id). */
      readonly declared: number | null;
    }
  | {
      readonly kind: "scalar";
      readonly column: string;
      readonly type: number;
      readonly sql: SqlClass;
    }
  | {
      readonly kind: "tagged";
      readonly column: string;
      readonly tag: string;
      readonly numeric: boolean;
    }
  | {
      readonly kind: "money-text";
      readonly tag: string | null;
      readonly text: string;
      readonly numeric: string;
      /** numeric(78,0): only an integer may be derived. */
      readonly integerOnly: boolean;
    }
  | {
      readonly kind: "structured";
      /** <f>_state on a parent table; null in a child table (presence by _null_present). */
      readonly state: string | null;
      readonly ejson: string;
      /** The derived jsonb column; null in a child table. */
      readonly jsonb: string | null;
      readonly copies: readonly MoneyCopy[];
    }
  | {
      readonly kind: "children";
      readonly state: string;
      readonly child: ChildModel;
    };

export interface SlotModel {
  /** The stored field name ('*' for a scalar array element). */
  readonly name: string;
  readonly nameBytes: Uint8Array;
  /** Dotted contract path, value-free: used in errors. */
  readonly mongoPath: string;
  readonly shape: SlotShape;
  /** Every column the slot occupies; written by the codec as NULL when absent. */
  readonly columns: readonly string[];
  readonly money: MoneyRule | null;
}

export interface ChildModel {
  readonly table: string;
  readonly field: string;
  readonly slots: readonly SlotModel[];
  /** True when elements are scalars kept in one value column ('*'). */
  readonly scalarElement: boolean;
}

export type TtlModel =
  | {
      readonly kind: "field";
      readonly segments: readonly string[];
      readonly offsetMicros: bigint;
    }
  | { readonly kind: "multiple" };

export interface TransformModel {
  readonly namespace: {
    readonly db: string | null;
    readonly collection: string;
  };
  readonly table: string;
  /** Slot 0 is _id, then the parent table's fields in layout order. */
  readonly slots: readonly SlotModel[];
  readonly ttl: TtlModel | null;
  /** The users array that feeds identity.mycashback_link_owner, if any. */
  readonly linkField: string | null;
}

export const TTL_COLUMN = "_ttl_expires_at";
const LINKED_IDS = "mycashback_linked_ids";

const NUMERIC: ReadonlySet<BsonTypeName> = new Set([
  "double",
  "int",
  "long",
  "decimal",
]);

const SQL_CLASS: Readonly<Partial<Record<BsonTypeName, SqlClass>>> = {
  double: "double",
  int: "integer",
  long: "bigint",
  decimal: "numeric",
  string: "text",
  objectId: "objectId",
  bool: "boolean",
  date: "timestamptz",
  binData: "bytea",
  timestamp: "bigint",
  regex: "text",
  symbol: "text",
  javascript: "text",
};

/** Value types: declared plus observed, without null and undefined (as emit.ts). */
function valueTypes(path: ContractPath | undefined): BsonTypeName[] {
  if (path === undefined) return [];
  const observed = Object.keys(path.observed_types ?? {}) as BsonTypeName[];
  return [...new Set([...path.declared_types, ...observed])].filter(
    (type) => type !== "null" && type !== "undefined",
  );
}

/** emit.ts isMoneyText: a money string with an optional numeric cohort. */
function isMoneyText(path: ContractPath | undefined): boolean {
  const types = valueTypes(path);
  return (
    path?.money !== null &&
    path?.money !== undefined &&
    types.includes("string") &&
    types.every((type) => type === "string" || NUMERIC.has(type))
  );
}

/** RFC 6901 pointer escapes (~1, ~0) back to the stored name. */
const unescape = (segment: string) =>
  segment.replaceAll("~1", "/").replaceAll("~0", "~");

function moneyRule(
  path: ContractPath | undefined,
  own: readonly string[],
): MoneyRule | null {
  const money = path?.money;
  if (money === null || money === undefined) return null;
  const field = money.currency_field;
  if (field === undefined || money.scale_kind !== "per-currency") {
    return { money, currency: null, currencyFromRoot: false };
  }
  const segments = field.split(".").map(unescape);
  // A currency beside the value in the same subdocument resolves locally;
  // anything else resolves from the root document.
  const local =
    segments.length === own.length + 1 &&
    own.every((segment, index) => segments[index] === segment);
  return local
    ? {
        money,
        currency: segments.slice(own.length),
        currencyFromRoot: false,
      }
    : { money, currency: segments, currencyFromRoot: true };
}

function sqlClassOf(
  type: BsonTypeName | undefined,
  money: boolean,
): { type: number; sql: SqlClass } {
  if (type === undefined) return { type: BSON_TYPE.string, sql: "text" };
  const sql = money && type === "double" ? "numeric" : SQL_CLASS[type]!;
  return {
    type: BSON_TYPE[type as keyof typeof BSON_TYPE],
    sql,
  };
}

interface Paths {
  readonly byPath: ReadonlyMap<string, ContractPath>;
  readonly all: readonly ContractPath[];
}

function slotFor(
  entry: ColumnLayout,
  paths: Paths,
  name: string,
  /** Segments of the slot's own document, e.g. ['balance', '*']. */
  own: readonly string[],
  child: ChildModel | null,
): SlotModel {
  const path = paths.byPath.get(entry.mongoPath);
  const money = moneyRule(path, own);
  const base = {
    name,
    nameBytes: nameBytes(name),
    mongoPath: entry.mongoPath,
    columns: entry.columns,
    money,
  };
  if (entry.mongoPath === "_id") {
    const types = valueTypes(path);
    return {
      ...base,
      shape: {
        kind: "id",
        column: entry.column,
        tag: entry.typeTag,
        declared:
          entry.typeTag === null
            ? BSON_TYPE[(types[0] ?? "objectId") as keyof typeof BSON_TYPE]
            : null,
      },
    };
  }
  if (child !== null) {
    return {
      ...base,
      shape: { kind: "children", state: entry.state!, child },
    };
  }
  if (entry.kind === "structured" || entry.kind === "array") {
    return {
      ...base,
      shape: {
        kind: "structured",
        state: entry.state,
        ejson: entry.fidelity!,
        jsonb: entry.state === null ? null : entry.column,
        copies: copiesFor(entry, paths, name, own),
      },
    };
  }
  if (isMoneyText(path)) {
    return {
      ...base,
      shape: {
        kind: "money-text",
        tag: entry.typeTag,
        text: entry.column,
        numeric: entry.columns[entry.columns.length - 1]!,
        integerOnly: path!.money!.scale_kind === "on-chain",
      },
    };
  }
  if (entry.kind === "tagged") {
    const types = valueTypes(path);
    return {
      ...base,
      shape: {
        kind: "tagged",
        column: entry.column,
        tag: entry.typeTag!,
        numeric: types.length > 0 && types.every((type) => NUMERIC.has(type)),
      },
    };
  }
  const { type, sql } = sqlClassOf(valueTypes(path)[0], money !== null);
  return {
    ...base,
    shape: { kind: "scalar", column: entry.column, type, sql },
  };
}

/**
 * The structured field's money subdocument copies, in the emitter's order:
 * every nested money path of numeric types outside an array (emit.ts
 * buildFields). They follow the ejson, jsonb and state columns. In a child
 * table (no state), a Mixed money leaf's derived numeric follows its ejson
 * (emit.ts childTableBody) and copies the leaf's own value.
 */
function copiesFor(
  entry: ColumnLayout,
  paths: Paths,
  name: string,
  own: readonly string[],
): MoneyCopy[] {
  if (entry.state === null) {
    // Only the ejson: not money, or a money leaf with deeper paths, which the
    // emitter defers.
    if (entry.columns.length === 1) return [];
    const path = paths.byPath.get(entry.mongoPath);
    if (path?.money === null || path?.money === undefined || entry.columns.length !== 2) {
      throw new TransformError("layout-drift", entry.mongoPath);
    }
    return [
      {
        column: entry.columns[1]!,
        below: [],
        mongoPath: entry.mongoPath,
        rule: moneyRule(path, own)!,
      },
    ];
  }
  const nested = paths.all.filter(
    (path) =>
      path.segments.length > 1 &&
      unescape(path.segments[0]!) === name &&
      path.money !== null &&
      valueTypes(path).every((type) => NUMERIC.has(type)) &&
      !path.segments.includes("*"),
  );
  const columns = entry.columns.slice(3);
  if (columns.length !== nested.length) {
    throw new TransformError("layout-drift", entry.mongoPath);
  }
  return nested.map((path, index) => {
    const segments = path.segments.map(unescape);
    return {
      column: columns[index]!,
      below: segments.slice(1),
      mongoPath: path.segments.join("."),
      rule: moneyRule(path, [])!,
    };
  });
}

function childModel(
  field: string,
  entries: readonly ColumnLayout[],
  paths: Paths,
): ChildModel {
  const table = entries[0]!.table;
  const scalarElement =
    entries.length === 1 && entries[0]!.presenceName === "*";
  const own = [field, "*"];
  return {
    table,
    field,
    scalarElement,
    slots: entries.map((entry) =>
      slotFor(entry, paths, unescape(entry.presenceName), own, null),
    ),
  };
}

function ttlOf(contract: Contract): TtlModel | null {
  const names = new Set<string>();
  let found: TtlModel | null = null;
  for (const index of contract.indexes) {
    if (index.expireAfterSeconds === undefined || names.has(index.name)) {
      continue;
    }
    names.add(index.name);
    found = {
      kind: "field",
      segments: (index.key[0]?.[0] ?? "").split(".").map(unescape),
      offsetMicros: BigInt(index.expireAfterSeconds) * 1_000_000n,
    };
  }
  return names.size > 1 ? { kind: "multiple" } : found;
}

const cache = new WeakMap<Contract, TransformModel>();

/**
 * The codec model of one code contract, cached per contract object. Throws a
 * TransformError for an excluded collection (it has no table) and when the
 * emitter's layout no longer matches the rules mirrored here.
 */
export function modelFor(contract: Contract): TransformModel {
  const cached = cache.get(contract);
  if (cached !== undefined) return cached;
  if (contract.collection_disposition === "exclude-ephemeral") {
    throw new TransformError("exclude-ephemeral", "");
  }
  const { layout } = emitContract(contract, { schema: "d2" });
  const paths: Paths = {
    byPath: new Map(
      contract.paths.map((path) => [path.segments.join("."), path]),
    ),
    all: contract.paths,
  };
  const table = layout[0]!.table;
  const childEntries = new Map<string, ColumnLayout[]>();
  for (const entry of layout) {
    if (entry.table === table) continue;
    const field = entry.mongoPath.split(".")[0]!;
    const group = childEntries.get(field);
    if (group === undefined) childEntries.set(field, [entry]);
    else group.push(entry);
  }
  const slots = layout
    .filter((entry) => entry.table === table)
    .map((entry) => {
      const name = unescape(entry.presenceName);
      const children = childEntries.get(entry.mongoPath);
      const child =
        entry.kind === "array" && entry.fidelity === null
          ? childModel(name, children ?? [], paths)
          : null;
      if (child !== null && child.slots.length === 0) {
        throw new TransformError("layout-drift", entry.mongoPath);
      }
      return slotFor(entry, paths, name, [], child);
    });
  const linkField =
    contract.namespace.collection === "users" &&
    slots.some((slot) => slot.name === LINKED_IDS)
      ? LINKED_IDS
      : null;
  const model: TransformModel = {
    namespace: {
      db: contract.namespace.db,
      collection: contract.namespace.collection,
    },
    table,
    slots,
    ttl: ttlOf(contract),
    linkField,
  };
  cache.set(contract, model);
  return model;
}

/**
 * A namespace with no contract: no declared paths, so every field but _id
 * lands in the row's fidelity columns, keyed by (id__t, id).
 */
export function rawOnlyModel(namespace: {
  readonly db: string | null;
  readonly collection: string;
}): TransformModel {
  const id: ColumnLayout = {
    table: namespace.collection,
    mongoPath: "_id",
    presenceName: "_id",
    column: "id",
    kind: "tagged",
    typeTag: "id__t",
    state: null,
    fidelity: null,
    columns: ["id__t", "id"],
  };
  const paths: Paths = { byPath: new Map(), all: [] };
  return {
    namespace: { db: namespace.db, collection: namespace.collection },
    table: namespace.collection,
    slots: [slotFor(id, paths, "_id", [], null)],
    ttl: null,
    linkField: null,
  };
}
