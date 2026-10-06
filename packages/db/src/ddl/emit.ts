// D1 draft DDL from one contract (plan §4). A draft: #3026 finalizes it from
// live contracts. While Mongo owns a table, Postgres enforces only what live
// Mongo enforces (§4.1), so NOT NULL, enum CHECKs, foreign keys and uniques
// Mongo is not known to enforce are never emitted; they go to `deferred`.
// Anything the draft cannot map exactly is deferred too, never guessed, and
// every deferred line starts with a bracketed reason code. A unique over a
// Mixed or multi-typed path, and a multi-typed _id, is keyed on
// (type_class, canonical_value) through ./mongo-key.ts. A nested key under a
// subdocument or Mixed field is an expression on its derived jsonb (a unique:
// the class key of the path in <f>_ejson), and a text index on string fields
// is a pg_trgm GIN index, whose extension `extensions` lists.

import type {
  BsonTypeName,
  Contract,
  ContractIndex,
  ContractPath,
} from "../contract.ts";
import { fieldGroup, splitGroupNames, type TableSplit } from "./domains.ts";
import {
  MAX_IDENTIFIER_BYTES,
  nameAllocator,
  quoteIdent,
} from "./identifiers.ts";
import {
  keyExpression,
  KEY_OVERLOADS,
  type KeyArguments,
  type KeyOverload,
} from "./mongo-key.ts";
import {
  presenceTest,
  translatePartialFilter,
  UnsupportedFilterError,
  type ColumnKind,
  type FilterColumn,
} from "./partial-filter.ts";
import { DraftRuleError, presenceTrigger } from "./triggers.ts";

export interface EmitOptions {
  /** The Postgres schema (domain) the table belongs to. */
  readonly schema: string;
  /**
   * Split tables (plan §4): each field group owns `_null_present_<group>`,
   * `_row_hash_<group>` and `_src_ts_<group>`. The combined `_null_present`,
   * `_row_hash` and `_src_ts` stay so the encoder can keep writing them until
   * the per-group bind lands. `_extra_*` stays unsplit until W7.
   */
  readonly split?: TableSplit;
}

/**
 * Where one Mongo path lives, value-free: the table (parent or child), the
 * name _null_present records for it, and its columns, all unquoted.
 */
export interface ColumnLayout {
  readonly table: string;
  /** Dotted contract segments; "*" is an array element. */
  readonly mongoPath: string;
  /** The last segment: the name the row's _null_present lists. */
  readonly presenceName: string;
  /**
   * The presence-bearing column: the value or <f>_text, whose NULL means no
   * value, or for an array kept in a child table its <f>_state, where
   * 'missing' (not NULL) means absent.
   */
  readonly column: string;
  readonly kind: ColumnKind;
  readonly typeTag: string | null;
  /** Set when presence lives in <f>_state rather than in _null_present. */
  readonly state: string | null;
  /** The json fidelity column holding the source value, when there is one. */
  readonly fidelity: string | null;
  /**
   * Every column the path occupies, in table order. Its codec cells
   * (<c>_neg_zero, <c>__subtype) are named from these and not listed.
   */
  readonly columns: readonly string[];
}

export interface EmitResult {
  readonly sql: string;
  /** What the draft leaves out and why, one line each, value-free. */
  readonly deferred: string[];
  /** Every relation `sql` and `keyIndexes` create (tables, indexes), in order. */
  readonly relations: string[];
  /** Every declared path's columns, parent table first, then child tables. */
  readonly layout: ColumnLayout[];
  /** The §4.2 presence trigger of every table in `sql`, applied after it. */
  readonly triggers: string;
  /** Code-declared uniques deferred as [unique-not-live], by index name. */
  readonly uniqueNotLive: string[];
  /**
   * The unique indexes on the (type_class, canonical_value) key (plan §4):
   * a multi-typed _id's, and every live unique over a Mixed or multi-typed
   * path. They call the schema's key functions, so they apply after `sql`
   * once ./mongo-key.ts keyFunctions(schema, keyFunctions) has run; "" when
   * the table has none. They are kept out of `sql`, which stays plain DDL.
   */
  readonly keyIndexes: string;
  /** The key function overloads `keyIndexes` calls. */
  readonly keyFunctions: readonly KeyOverload[];
  /**
   * The extensions `sql` needs, by name, sorted: CREATE EXTENSION IF NOT
   * EXISTS runs for each before it (pg_trgm for a text index).
   */
  readonly extensions: readonly string[];
}

type FieldLayout = Omit<ColumnLayout, "table">;

const OBJECT_ID_CHECK = (column: string) =>
  `CHECK (${column} ~ '^[0-9a-f]{24}$')`;
const STATE_CHECK = (column: string) =>
  `CHECK (${column} IN ('missing', 'null', 'empty', 'value'))`;

const NUMERIC: ReadonlySet<BsonTypeName> = new Set([
  "double",
  "int",
  "long",
  "decimal",
]);

const SCALAR: Readonly<Partial<Record<BsonTypeName, string>>> = {
  double: "double precision",
  int: "integer",
  long: "bigint",
  decimal: "numeric",
  string: "text",
  objectId: 'text COLLATE "C"',
  bool: "boolean",
  date: "timestamptz(3)",
  binData: "bytea",
  timestamp: "bigint",
  regex: "text",
  symbol: "text",
  javascript: "text",
};

/**
 * Columns every table carries, reserved before any Mongo field is named.
 * `_extra_bson` is the codec's verbatim-bytes envelope (key order, irregular
 * extras, an _id the typed columns cannot carry), a fidelity column like
 * `_extra_ejson`.
 */
const METADATA = [
  "_null_present text[] NOT NULL DEFAULT '{}'",
  "_extra_ejson json",
  "_extra_bson bytea",
  "_extra jsonb",
  "_src_ts bigint",
  "_image_source text",
  "_migrated_at timestamptz(3)",
  "_row_hash bytea",
];
const METADATA_NAMES = METADATA.map((column) => column.split(" ")[0]!);
/** Kinds that get a `_<group>` copy on a split table, matching METADATA order. */
const GROUP_METADATA = [
  ["_null_present", "text[] NOT NULL DEFAULT '{}'"],
  ["_src_ts", "bigint"],
  ["_row_hash", "bytea"],
] as const;
const TTL_COLUMN = "_ttl_expires_at";

function groupMetadataNames(split: TableSplit): string[] {
  return splitGroupNames(split).flatMap((group) =>
    GROUP_METADATA.map(([kind]) => `${kind}_${group}`),
  );
}

function groupMetadataSql(split: TableSplit): string[] {
  return splitGroupNames(split).flatMap((group) =>
    GROUP_METADATA.map(([kind, sql]) => {
      const name = `${kind}_${group}`;
      if (Buffer.byteLength(name, "utf8") > MAX_IDENTIFIER_BYTES) {
        throw new DraftRuleError("GROUP_METADATA_UNAVAILABLE", name);
      }
      return `${name} ${sql}`;
    }),
  );
}
const CHILD_RESERVED = [
  "parent_id",
  "ordinal",
  "_null_present",
  "_extra_ejson",
  "_extra_bson",
];

/**
 * The cells packages/data-model toPg writes beside a typed column, named
 * from the column's own name: <c>_neg_zero for a Double -0 in a numeric or
 * text column, whose text is '0' (decision 12), and <c>__subtype for a
 * non-zero binary subtype in a bytea column.
 */
type CodecSuffix = "_neg_zero" | "__subtype";
const CODEC_TYPE: Readonly<Record<CodecSuffix, string>> = {
  _neg_zero: "boolean",
  __subtype: "smallint",
};

/**
 * The codec cells of a single-typed column. Only a money double's numeric
 * column needs the -0 flag: a double precision column keeps -0 itself, an
 * integer has none, and the codec keeps a Decimal128 -0 in _extra_bson
 * because numeric has no negative zero. A tagged column always needs it,
 * because the codec writes any number it meets there as its shortest text.
 */
function scalarCodec(
  type: BsonTypeName | undefined,
  money: boolean,
): CodecSuffix[] {
  if (money && type === "double") return ["_neg_zero"];
  return type === "binData" ? ["__subtype"] : [];
}

/**
 * Takes a codec cell's name from the table's allocator. The codec writes the
 * name it derives, so a name already held by a Mongo field (case-insensitively)
 * or over 63 bytes cannot be suffixed or truncated: it fails closed.
 */
function takeCodec(take: (name: string) => string, name: string): string {
  if (take(name) !== name) {
    throw new DraftRuleError("CODEC_COLUMN_UNAVAILABLE", name);
  }
  return name;
}

const moneyMixed = (at: string) =>
  `[money-mixed] money ${at}: the schema types it Mixed, so its numeric column is decided in #3026`;

const isMoney = (path: ContractPath | undefined) =>
  path?.money !== null && path?.money !== undefined;

/**
 * §4: a money value stored as a string keeps the original in <f>_text and
 * gets a derived numeric column (numeric(78,0) for on-chain base units).
 */
function isMoneyText(path: ContractPath | undefined): boolean {
  const types = valueTypes(path);
  return (
    isMoney(path) &&
    types.includes("string") &&
    types.every((type) => type === "string" || NUMERIC.has(type))
  );
}

const moneyNumeric = (path: ContractPath) =>
  path.money?.scale_kind === "on-chain" ? "numeric(78,0)" : "numeric";

const moneyText = (at: string, text: string, value: string) =>
  `[money-text] money ${at}: the original string is kept in ${text}; ${value} is derived from it in #3025 (§4)`;

/** Value types: declared plus observed, without null and undefined. */
function valueTypes(path: ContractPath | undefined): BsonTypeName[] {
  if (path === undefined) return [];
  const observed = Object.keys(path.observed_types ?? {}) as BsonTypeName[];
  return [...new Set([...path.declared_types, ...observed])].filter(
    (type) => type !== "null" && type !== "undefined",
  );
}

const dotted = (path: ContractPath) => path.segments.join(".");

interface Field {
  readonly name: string;
  readonly path: ContractPath | undefined;
  readonly nested: ContractPath[];
}

function fieldsOf(contract: Contract): Field[] {
  const byName = new Map<string, Field>();
  for (const path of contract.paths) {
    const name = path.segments[0]!;
    const field = byName.get(name) ?? { name, path: undefined, nested: [] };
    byName.set(
      name,
      path.segments.length === 1
        ? { ...field, path }
        : { ...field, nested: [...field.nested, path] },
    );
  }
  return [...byName.values()];
}

type Shape =
  /** An array whose elements hold money: one child row per element. */
  | { readonly kind: "money-array" }
  /** Mixed, object or array: <f>_ejson is the source of truth, <f> derived jsonb. */
  | {
      readonly kind: "structured";
      readonly array: boolean;
      readonly mixed: boolean;
    }
  /** More than one value type: a __t tag beside a numeric or text column. */
  | { readonly kind: "tagged"; readonly numeric: boolean }
  | { readonly kind: "scalar"; readonly type: BsonTypeName | undefined };

function shapeOf(field: Field): Shape {
  const types = valueTypes(field.path);
  if (field.nested.some((path) => path.segments[1] === "*" && path.money)) {
    return { kind: "money-array" };
  }
  const unmapped = types.some((type) => SCALAR[type] === undefined);
  if (
    unmapped ||
    (field.path !== undefined && field.path.fidelity !== "none") ||
    field.nested.length > 0
  ) {
    return {
      kind: "structured",
      array:
        types.includes("array") ||
        field.nested.some((path) => path.segments[1] === "*"),
      mixed: types.includes("mixed") || types.length === 0,
    };
  }
  if (types.length > 1 || field.path?.type_tag === true) {
    return {
      kind: "tagged",
      numeric: types.length > 0 && types.every((type) => NUMERIC.has(type)),
    };
  }
  return { kind: "scalar", type: types[0] };
}

/** What an index or filter needs to know about one Mongo field. */
interface Column {
  readonly filter: FilterColumn;
  readonly shape: Shape;
  /** A text column holding strings (not ObjectIds): its btree key width is unknown. */
  readonly wideKey: boolean;
  /**
   * How a unique keys the field on (type_class, canonical_value): a tagged
   * column (or tagged money string) by its __t and value, a Mixed field by
   * its <f>_ejson and <f>_state; null for a single-typed column, which a
   * unique keys by the column itself.
   */
  readonly key: KeyArguments | null;
}

function scalarSql(
  type: BsonTypeName | undefined,
  money: boolean,
  column: string,
): string {
  if (type === undefined) return "text";
  if (money && type === "double") return "numeric";
  const sql = SCALAR[type]!;
  return type === "objectId" ? `${sql} ${OBJECT_ID_CHECK(column)}` : sql;
}

interface IdKey {
  readonly columns: string[];
  readonly primaryKey: string | null;
  readonly filter: Column | null;
}

/**
 * A multi-typed _id as a unique key field: its (id__t, id) cells, keyed by
 * class. The (id__t, id) primary key stays the row key the codec, the loader
 * and the bridge write by; the key index beside it adds Mongo's own _id
 * equality (Int32 5 = Double 5.0), which the tag in the primary key keeps
 * apart.
 */
const ID_KEY: Column = {
  filter: {
    column: "id",
    presenceName: "_id",
    typeTag: "id__t",
    kind: "tagged",
  },
  shape: { kind: "tagged", numeric: false },
  wideKey: true,
  key: { overload: "text", args: ["id__t", "id"] },
};

function idKey(id: Field | undefined): IdKey {
  const types = valueTypes(id?.path);
  if (types.length === 1 && id?.nested.length === 0) {
    const type = types[0];
    if (type === "objectId" || type === "string") {
      return {
        columns: [
          `id text COLLATE "C" PRIMARY KEY${type === "objectId" ? ` ${OBJECT_ID_CHECK("id")}` : ""}`,
        ],
        primaryKey: null,
        filter: {
          filter: {
            column: "id",
            presenceName: "_id",
            typeTag: null,
            kind: "scalar",
            bsonTypes: [type],
          },
          shape: { kind: "scalar", type },
          wideKey: type === "string",
          key: null,
        },
      };
    }
  }
  // §4: a key Mongo can hold in several type classes is (type_class, value):
  // the (id__t, id) row key, plus the ID_KEY unique index emitContract adds.
  return {
    columns: ["id__t smallint NOT NULL", 'id text COLLATE "C" NOT NULL'],
    primaryKey: "PRIMARY KEY (id__t, id)",
    filter: null,
  };
}

interface Built {
  readonly columns: string[];
  readonly childTables: {
    readonly field: string;
    readonly body: string[];
    readonly layout: FieldLayout[];
  }[];
  readonly byField: Map<string, Column>;
  readonly deferred: string[];
  readonly layout: FieldLayout[];
}

function childTableBody(field: Field): {
  body: string[];
  deferred: string[];
  layout: FieldLayout[];
} {
  const deferred: string[] = [];
  const leaves = new Map<string, { path?: ContractPath; deeper: boolean }>();
  let element: ContractPath | undefined;
  for (const path of field.nested) {
    if (path.segments[1] !== "*") continue;
    if (path.segments.length === 2) {
      element = path;
      continue;
    }
    const leaf = path.segments[2]!;
    const entry = leaves.get(leaf) ?? { deeper: false };
    leaves.set(
      leaf,
      path.segments.length === 3
        ? { ...entry, path }
        : { ...entry, deeper: true },
    );
  }
  const columns: {
    name: string;
    sql: (column: string) => string;
    /** A codec cell: its owner's position in `columns`; named from the owner. */
    codecOf?: number;
  }[] = [];
  /** The leaf column at `owner` gets these codec cells, after the leaf's columns. */
  const codec = (owner: number, suffixes: readonly CodecSuffix[]) => {
    for (const suffix of suffixes) {
      columns.push({
        name: suffix,
        sql: () => CODEC_TYPE[suffix],
        codecOf: owner,
      });
    }
  };
  /** Each leaf's columns, as positions in `columns`, until names are allocated. */
  const leafColumns: {
    mongoPath: string;
    presenceName: string;
    kind: ColumnKind;
    column: number;
    typeTag: number | null;
    fidelity: boolean;
    all: number[];
  }[] = [];
  const addLeaf = (
    name: string,
    path: ContractPath | undefined,
    deeper: boolean,
  ) => {
    const types = valueTypes(path);
    const money = isMoney(path);
    const first = columns.length;
    const record = (
      kind: ColumnKind,
      column: number,
      typeTag: number | null,
      fidelity = false,
    ) =>
      leafColumns.push({
        mongoPath:
          name === "value" && leaves.size === 0
            ? `${field.name}.*`
            : `${field.name}.*.${name}`,
        presenceName: name === "value" && leaves.size === 0 ? "*" : name,
        kind,
        column,
        typeTag,
        fidelity,
        all: columns.map((_, position) => position).slice(first),
      });
    if (!deeper && path !== undefined && isMoneyText(path)) {
      if (types.length > 1)
        columns.push({ name: `${name}__t`, sql: () => "smallint" });
      columns.push({ name: `${name}_text`, sql: () => "text" });
      columns.push({ name, sql: () => moneyNumeric(path) });
      deferred.push(
        moneyText(dotted(path), quoteIdent(`${name}_text`), quoteIdent(name)),
      );
      const tagged = types.length > 1;
      record(
        tagged ? "tagged" : "scalar",
        first + (tagged ? 1 : 0),
        tagged ? first : null,
      );
      // Only a tagged money string can hold a number, and so a -0.
      if (tagged) codec(first + 1, ["_neg_zero"]);
      return;
    }
    if (deeper || types.some((type) => SCALAR[type] === undefined)) {
      columns.push({ name: `${name}_ejson`, sql: () => "json" });
      // Money is never only in json (§4, #3026): a Mixed money leaf keeps its
      // value in <leaf>_ejson, authoritative until the flip, and the codec
      // copies a number to a derived numeric <leaf> beside it (shortest
      // decimal, registered when not exact at its scale). No typmod: the copy
      // is never rounded. A money leaf with deeper paths stays deferred.
      if (money && !deeper) columns.push({ name, sql: () => "numeric" });
      else if (money) deferred.push(moneyMixed(dotted(path!)));
      record("structured", first, null, true);
    } else if (types.length > 1 || path?.type_tag === true) {
      columns.push({ name: `${name}__t`, sql: () => "smallint" });
      columns.push({
        name,
        sql: () =>
          types.length > 0 && types.every((type) => NUMERIC.has(type))
            ? "numeric"
            : "text",
      });
      record("tagged", first + 1, first);
      codec(first + 1, ["_neg_zero"]);
    } else {
      columns.push({
        name,
        sql: (column) => scalarSql(types[0], money, column),
      });
      record("scalar", first, null);
      codec(first, scalarCodec(types[0], money));
    }
  };
  // A scalar element is the value itself; an element with leaves is a
  // document whose leaves get columns and whose rest lands in _extra_ejson.
  if (element !== undefined && leaves.size === 0) {
    addLeaf("value", element, false);
  }
  for (const leaf of [...leaves.keys()].sort()) {
    const entry = leaves.get(leaf)!;
    addLeaf(leaf, entry.path, entry.deeper);
  }
  const take = nameAllocator();
  for (const reserved of CHILD_RESERVED) take(reserved);
  const names: string[] = [];
  for (const { name, codecOf } of columns) {
    names.push(
      codecOf === undefined
        ? take(name)
        : takeCodec(take, `${names[codecOf]!}${name}`),
    );
  }
  const body = [
    '  parent_id text COLLATE "C" NOT NULL',
    "  ordinal integer NOT NULL",
    ...columns.map(({ sql }, position) => {
      const column = quoteIdent(names[position]!);
      return `  ${column} ${sql(column)}`;
    }),
    "  _null_present text[] NOT NULL DEFAULT '{}'",
    "  _extra_ejson json",
    "  _extra_bson bytea",
    "  PRIMARY KEY (parent_id, ordinal)",
  ];
  const layout = leafColumns.map((leaf) => ({
    mongoPath: leaf.mongoPath,
    presenceName: leaf.presenceName,
    column: names[leaf.column]!,
    kind: leaf.kind,
    typeTag: leaf.typeTag === null ? null : names[leaf.typeTag]!,
    state: null,
    fidelity: leaf.fidelity ? names[leaf.column]! : null,
    columns: leaf.all.map((position) => names[position]!),
  }));
  return { body, deferred, layout };
}

function buildFields(
  fields: readonly Field[],
  reserved: readonly string[],
): Built {
  const take = nameAllocator();
  for (const name of reserved) take(name);
  const out: Built = {
    columns: [],
    childTables: [],
    byField: new Map(),
    deferred: [],
    layout: [],
  };
  /** The codec cells of the column named `owner`, right after the field's columns. */
  const codec = (owner: string, suffixes: readonly CodecSuffix[]) => {
    for (const suffix of suffixes) {
      const name = takeCodec(take, `${owner}${suffix}`);
      out.columns.push(`${quoteIdent(name)} ${CODEC_TYPE[suffix]}`);
    }
  };
  const lay = (
    field: Field,
    entry: Omit<FieldLayout, "mongoPath" | "presenceName">,
  ) =>
    out.layout.push({
      mongoPath: field.name,
      presenceName: field.name,
      ...entry,
    });

  for (const field of fields) {
    const shape = shapeOf(field);
    const types = valueTypes(field.path);
    if (shape.kind === "money-array") {
      const stateName = take(`${field.name}_state`);
      const state = quoteIdent(stateName);
      out.columns.push(`${state} text ${STATE_CHECK(state)}`);
      const child = childTableBody(field);
      out.childTables.push({
        field: field.name,
        body: child.body,
        layout: child.layout,
      });
      out.deferred.push(...child.deferred);
      lay(field, {
        column: stateName,
        kind: "array",
        typeTag: null,
        state: stateName,
        fidelity: null,
        columns: [stateName],
      });
      out.byField.set(field.name, {
        filter: {
          column: state,
          presenceName: field.name,
          typeTag: null,
          kind: "array",
          state,
          bsonTypes: types,
        },
        shape,
        wideKey: false,
        key: null,
      });
      continue;
    }
    if (shape.kind === "structured") {
      const ejsonName = take(`${field.name}_ejson`);
      const valueName = take(field.name);
      const stateName = take(`${field.name}_state`);
      const physical = [ejsonName, valueName, stateName];
      const ejson = quoteIdent(ejsonName);
      const value = quoteIdent(valueName);
      const state = quoteIdent(stateName);
      out.columns.push(`${ejson} json`, `${value} jsonb`);
      out.columns.push(`${state} text ${STATE_CHECK(state)}`);
      if (isMoney(field.path)) out.deferred.push(moneyMixed(field.name));
      for (const path of field.nested) {
        if (path.money === null) continue;
        if (valueTypes(path).some((type) => !NUMERIC.has(type))) {
          out.deferred.push(moneyMixed(dotted(path)));
          continue;
        }
        if (path.segments.includes("*")) {
          out.deferred.push(
            `[money-subdocument] money ${dotted(path)}: inside a nested array, mapped in #3026`,
          );
          continue;
        }
        // §4, decided in #3026: <f>_ejson stays authoritative until the
        // flip; the copy is derived from it and I3 checks it per value.
        const copyName = take(path.segments.join("__"));
        physical.push(copyName);
        out.columns.push(`${quoteIdent(copyName)} numeric`);
      }
      if (
        shape.array &&
        field.nested.some(
          (path) => path.segments[1] === "*" && path.segments.length >= 3,
        )
      ) {
        out.deferred.push(
          `[subdocument-array] subdocument array ${field.name}: kept as jsonb, child table pending #3026 (§4)`,
        );
      }
      out.byField.set(field.name, {
        filter: {
          column: value,
          presenceName: field.name,
          typeTag: null,
          kind: shape.array ? "array" : "structured",
          state,
          bsonTypes: types,
          jsonb: value,
        },
        shape,
        wideKey: true,
        key: { overload: "ejson", args: [ejson, state] },
      });
      lay(field, {
        column: valueName,
        kind: shape.array ? "array" : "structured",
        typeTag: null,
        state: stateName,
        fidelity: ejsonName,
        columns: physical,
      });
      continue;
    }
    if (field.path !== undefined && isMoneyText(field.path)) {
      const tagName = types.length > 1 ? take(`${field.name}__t`) : null;
      const textName = take(`${field.name}_text`);
      const valueName = take(field.name);
      const tag = tagName === null ? null : quoteIdent(tagName);
      const text = quoteIdent(textName);
      const value = quoteIdent(valueName);
      lay(field, {
        column: textName,
        kind: tag === null ? "scalar" : "tagged",
        typeTag: tagName,
        state: null,
        fidelity: null,
        columns: [...(tagName === null ? [] : [tagName]), textName, valueName],
      });
      if (tag !== null) out.columns.push(`${tag} smallint`);
      out.columns.push(`${text} text`, `${value} ${moneyNumeric(field.path)}`);
      // Only a tagged money string can hold a number, and so a -0.
      if (tag !== null) codec(textName, ["_neg_zero"]);
      out.deferred.push(moneyText(field.name, text, value));
      out.byField.set(field.name, {
        filter: {
          column: text,
          presenceName: field.name,
          typeTag: tag,
          kind: tag === null ? "scalar" : "tagged",
          bsonTypes: types,
        },
        shape,
        wideKey: true,
        key: tag === null ? null : { overload: "text", args: [tag, text] },
      });
      continue;
    }
    if (shape.kind === "tagged") {
      const tagName = take(`${field.name}__t`);
      const valueName = take(field.name);
      const tag = quoteIdent(tagName);
      const value = quoteIdent(valueName);
      lay(field, {
        column: valueName,
        kind: "tagged",
        typeTag: tagName,
        state: null,
        fidelity: null,
        columns: [tagName, valueName],
      });
      out.columns.push(`${tag} smallint`);
      out.columns.push(`${value} ${shape.numeric ? "numeric" : "text"}`);
      codec(valueName, ["_neg_zero"]);
      out.byField.set(field.name, {
        filter: {
          column: value,
          presenceName: field.name,
          typeTag: tag,
          kind: "tagged",
          bsonTypes: types,
        },
        shape,
        wideKey: !shape.numeric,
        key: {
          overload: shape.numeric ? "numeric" : "text",
          args: [tag, value],
        },
      });
      continue;
    }
    const valueName = take(field.name);
    const value = quoteIdent(valueName);
    lay(field, {
      column: valueName,
      kind: "scalar",
      typeTag: null,
      state: null,
      fidelity: null,
      columns: [valueName],
    });
    const money = field.path?.money !== null && field.path?.money !== undefined;
    out.columns.push(`${value} ${scalarSql(shape.type, money, value)}`);
    codec(valueName, scalarCodec(shape.type, money));
    out.byField.set(field.name, {
      filter: {
        column: value,
        presenceName: field.name,
        typeTag: null,
        kind: "scalar",
        bsonTypes: types,
      },
      shape,
      wideKey: shape.type === undefined || SCALAR[shape.type] === "text",
      key: null,
    });
  }
  return out;
}

const isArrayColumn = (column: Column) =>
  column.shape.kind === "money-array" ||
  (column.shape.kind === "structured" && column.shape.array);

function keyFamily(direction: ContractIndex["key"][number][1]): string | null {
  if (direction === "text") return "text";
  if (direction === "2dsphere" || direction === "hashed") return direction;
  if (typeof direction === "string") return direction;
  return null;
}

interface IndexContext {
  readonly table: string;
  readonly schema: string;
  readonly columns: Map<string, Column>;
  readonly id: IdKey;
  readonly relation: (name: string) => string;
  /** The contract's paths: they show an array below a nested key's root. */
  readonly paths: readonly ContractPath[];
}

type ColumnContext = Pick<IndexContext, "columns" | "id">;

function columnFor(context: ColumnContext, field: string): Column | undefined {
  if (field === "_id") return context.id.filter ?? undefined;
  return context.columns.get(field);
}

function filterColumnFor(context: ColumnContext) {
  return (field: string): FilterColumn => {
    if (field.includes(".")) {
      throw new UnsupportedFilterError(
        field,
        "nested-filter",
        "nested filter path",
      );
    }
    const column = columnFor(context, field);
    if (column === undefined) {
      throw new UnsupportedFilterError(
        field,
        "undeclared-field",
        "a filter on a field the contract does not declare",
      );
    }
    return column.filter;
  };
}

/** A contract segment for a stored name: JSON-Pointer-escaped. */
const pointerSegment = (name: string) =>
  name.replaceAll("~", "~0").replaceAll("/", "~1");

const multikey = (label: string) =>
  `[multikey] ${label}: an array path is multikey in Mongo, mapped in #3026`;

/**
 * A nested key field (`a.b`) under a subdocument or Mixed field: the derived
 * jsonb at the path, `("a" -> 'b')`, and for a unique the class key of the
 * path in <f>_ejson. Mongo keys an array on the path element by element, so
 * a root or a step the contract declares as an array is multikey; an
 * undeclared array fails closed in the class key (MK002). Anything else the
 * draft cannot read exactly is a deferred line, returned as a string.
 */
function nestedColumn(
  context: IndexContext,
  field: string,
  label: string,
): Column | string {
  const segments = field.split(".");
  const [root, ...below] = segments as [string, ...string[]];
  if (segments.some((segment) => segment === "" || /^[0-9]+$/.test(segment))) {
    return `[nested-key] ${label}: a positional or empty path segment, needs review`;
  }
  const column = context.columns.get(root);
  if (column === undefined) {
    return `[undeclared-field] ${label}: the key names a field the contract does not declare`;
  }
  if (isArrayColumn(column)) return multikey(label);
  const jsonb = column.filter.jsonb;
  if (
    column.shape.kind !== "structured" ||
    jsonb === undefined ||
    column.key?.overload !== "ejson"
  ) {
    return `[nested-key] ${label}: the path's root is not a subdocument or Mixed field, needs review`;
  }
  const pointer = segments.map(pointerSegment);
  for (let depth = 2; depth <= pointer.length; depth += 1) {
    const prefix = pointer.slice(0, depth);
    const array = context.paths.some((path) => {
      const head = path.segments.slice(0, depth);
      if (head.length !== depth || head.some((s, i) => s !== prefix[i])) {
        return false;
      }
      return path.segments.length === depth
        ? valueTypes(path).includes("array")
        : path.segments[depth] === "*";
    });
    if (array) return multikey(label);
  }
  const step = (part: string) => `'${part.replaceAll("'", "''")}'`;
  return {
    filter: {
      column: `(${below.reduce((expression, part) => `${expression} -> ${step(part)}`, jsonb)})`,
      presenceName: field,
      typeTag: null,
      kind: "structured",
    },
    shape: { kind: "structured", array: false, mixed: true },
    wideKey: true,
    key: { overload: "path", args: column.key.args, path: below.join(".") },
  };
}

/**
 * A text index (§4: text index → pg_trgm): a GIN index with gin_trgm_ops on
 * each key's string column. Only text keys on single-typed string fields
 * map; a compound with other keys, a nested or non-string field, or a unique
 * stays `[text-index]`.
 */
function emitTextIndex(
  index: ContractIndex,
  context: IndexContext,
): { sql?: string; deferred: string[]; extensions?: string[] } {
  const label = `index ${index.name}`;
  const defer = (why: string) => ({
    deferred: [`[text-index] ${label}: ${why}, needs review (§4)`],
  });
  if (index.unique) return defer("a unique text index");
  if (index.key.some(([, direction]) => direction !== "text")) {
    return defer("a text index with other keys");
  }
  const columns: Column[] = [];
  for (const [field] of index.key) {
    const column = field.includes(".") ? undefined : columnFor(context, field);
    if (
      column === undefined ||
      column.shape.kind !== "scalar" ||
      column.shape.type !== "string"
    ) {
      return defer("a text key on a field that is not a single-typed string");
    }
    columns.push(column);
  }
  const predicates: string[] = [];
  if (index.sparse) {
    const tests = columns.map((column) => presenceTest(column.filter));
    predicates.push(tests.length === 1 ? tests[0]! : `(${tests.join(" OR ")})`);
  }
  if (index.partialFilterExpression) {
    try {
      predicates.push(
        translatePartialFilter(
          index.partialFilterExpression,
          filterColumnFor(context),
        ),
      );
    } catch (error) {
      if (error instanceof UnsupportedFilterError) {
        return {
          deferred: [`[${error.code}] ${label}: ${error.message}, needs review`],
        };
      }
      throw error;
    }
  }
  const name = quoteIdent(context.relation(`${context.table}__${index.name}`));
  const target = `${quoteIdent(context.schema)}.${quoteIdent(context.table)}`;
  const where =
    predicates.length > 0 ? ` WHERE ${predicates.join(" AND ")}` : "";
  const keys = columns.map((column) => `${column.filter.column} gin_trgm_ops`);
  return {
    sql: `CREATE INDEX ${name} ON ${target} USING gin (${keys.join(", ")})${where};`,
    deferred: [],
    extensions: ["pg_trgm"],
  };
}

function emitIndex(
  index: ContractIndex,
  context: IndexContext,
): {
  sql?: string;
  deferred: string[];
  uniqueNotLive?: true;
  /** The key function overloads `sql` calls. */
  keys?: KeyOverload[];
  /** The extensions `sql` needs. */
  extensions?: string[];
} {
  const deferred: string[] = [];
  const defer = (line: string) => ({ deferred: [...deferred, line] });
  const label = `index ${index.name}`;

  if (index.key.some(([, direction]) => keyFamily(direction) === "text")) {
    return emitTextIndex(index, context);
  }
  for (const [, direction] of index.key) {
    const family = keyFamily(direction);
    if (family !== null) {
      return defer(`[geo-or-hashed] ${label}: ${family} key, mapped in #3026`);
    }
  }
  // Nested keys first, so their reason wins as it always has.
  const nested = new Map<string, Column>();
  for (const [field] of index.key) {
    if (!field.includes(".")) continue;
    const column = nestedColumn(context, field, label);
    if (typeof column === "string") return defer(column);
    nested.set(field, column);
  }
  if (nested.size > 0 && index.sparse) {
    return defer(
      `[nested-key] ${label}: a sparse index over a nested key, needs review`,
    );
  }
  const keyColumns: Column[] = [];
  for (const [field] of index.key) {
    const inner = nested.get(field);
    if (inner !== undefined) {
      keyColumns.push(inner);
      continue;
    }
    if (field === "_id" && context.id.filter === null) {
      // A unique keys a multi-typed _id by class; another index has no key yet.
      if (index.unique) {
        keyColumns.push(ID_KEY);
        continue;
      }
      return defer(
        `[id-multi-type] ${label}: the key includes _id, which has a multi-type key`,
      );
    }
    const column = columnFor(context, field);
    if (column === undefined) {
      return defer(
        `[undeclared-field] ${label}: the key names a field the contract does not declare`,
      );
    }
    keyColumns.push(column);
  }
  const arrayKey = keyColumns.some(isArrayColumn);
  const gin =
    arrayKey &&
    keyColumns.length === 1 &&
    !index.unique &&
    keyColumns[0]!.shape.kind === "structured";
  if (arrayKey && !gin) {
    return defer(
      `[multikey] ${label}: an array path is multikey in Mongo, mapped in #3026`,
    );
  }

  let fold = false;
  const collation = index.collation as
    | (Record<string, unknown> & {
        strength?: number;
        caseLevel?: boolean;
        locale?: string;
      })
    | undefined;
  if (collation !== undefined && collation.locale !== "simple") {
    const extra = Object.keys(collation).filter(
      (key) => !["locale", "strength", "caseLevel"].includes(key),
    );
    const strength = collation.strength ?? 3;
    if (extra.length > 0) {
      return defer(
        `[collation] ${label}: collation options ${extra.sort().join(", ")} need review (§4)`,
      );
    }
    if (strength < 3) {
      if (strength !== 2 || collation.caseLevel === true) {
        return defer(
          `[collation] ${label}: collation strength ${strength}${collation.caseLevel === true ? " with caseLevel" : ""} needs a nondeterministic ICU collation (§4)`,
        );
      }
      if (keyColumns.some((column) => column.shape.kind === "structured")) {
        return defer(
          `[collation] ${label}: collation on a non-text column needs review (§4)`,
        );
      }
      fold = true;
    }
  }

  if (index.unique) {
    if (index.source !== "live") {
      return {
        ...defer(
          `[unique-not-live] unique ${index.name}: not live-confirmed, so not enforced while Mongo owns the table (§4.1)`,
        ),
        uniqueNotLive: true,
      };
    }
  }
  // §4: a unique over a Mixed or multi-typed path keys each such field on
  // (type_class, canonical_value), the census's key, never on its column.
  const keyOf = (column: Column) => (index.unique ? column.key : null);

  const predicates: string[] = [];
  if (index.sparse) {
    const tests = keyColumns.map((column) => presenceTest(column.filter));
    predicates.push(tests.length === 1 ? tests[0]! : `(${tests.join(" OR ")})`);
  }
  if (index.partialFilterExpression) {
    try {
      predicates.push(
        translatePartialFilter(
          index.partialFilterExpression,
          filterColumnFor(context),
        ),
      );
    } catch (error) {
      if (error instanceof UnsupportedFilterError) {
        return defer(
          `[${error.code}] ${label}: ${error.message}, needs review`,
        );
      }
      throw error;
    }
  }

  const name = quoteIdent(context.relation(`${context.table}__${index.name}`));
  const target = `${quoteIdent(context.schema)}.${quoteIdent(context.table)}`;
  const where =
    predicates.length > 0 ? ` WHERE ${predicates.join(" AND ")}` : "";
  if (gin) {
    return {
      sql: `CREATE INDEX ${name} ON ${target} USING gin (${keyColumns[0]!.filter.column} jsonb_path_ops)${where};`,
      deferred,
    };
  }
  const overloads = new Set<KeyOverload>();
  const keys = index.key.map(([, direction], position) => {
    const column = keyColumns[position]!;
    const key = keyOf(column);
    const text =
      column.shape.kind === "scalar" && column.shape.type === "string";
    let expression = column.filter.column;
    if (key !== null) {
      overloads.add(key.overload);
      expression = keyExpression(context.schema, key, fold);
    } else if (fold && text) {
      expression = `lower(${column.filter.column})`;
    }
    return direction === -1 ? `${expression} DESC` : expression;
  });
  // A class key is text whatever the column holds.
  if (keyColumns.some((column) => column.wideKey || keyOf(column) !== null)) {
    deferred.push(
      `[key-width] ${label}: key width unverified; the census must show max indexed bytes < 2704 (§4.1)`,
    );
  }
  const unique = index.unique ? "UNIQUE " : "";
  const nulls = index.unique ? " NULLS NOT DISTINCT" : "";
  return {
    sql: `CREATE ${unique}INDEX ${name} ON ${target} (${keys.join(", ")})${nulls}${where};`,
    deferred,
    ...(overloads.size > 0 ? { keys: [...overloads] } : {}),
  };
}

function ttlLine(index: ContractIndex, context: IndexContext): string {
  const field = index.key[0]?.[0] ?? "";
  const column = columnFor(context, field);
  const source = column?.filter.column ?? `${quoteIdent(field)} (undeclared)`;
  let where = "";
  if (index.partialFilterExpression) {
    try {
      where = ` WHERE ${translatePartialFilter(index.partialFilterExpression, filterColumnFor(context))}`;
    } catch (error) {
      if (!(error instanceof UnsupportedFilterError)) throw error;
      where = " WHERE (partial filter needs review)";
    }
  }
  return `[ttl] ttl ${index.name}: ${TTL_COLUMN} = ${source} + ${index.expireAfterSeconds}s${where}; purge enabled only at the flip, with a canary (§4)`;
}

/** Drops exact repeats; a name declared with two definitions is reported. */
function dedupeIndexes(indexes: readonly ContractIndex[]): {
  kept: ContractIndex[];
  conflicts: string[];
} {
  const byName = new Map<string, ContractIndex[]>();
  for (const index of indexes) {
    byName.set(index.name, [...(byName.get(index.name) ?? []), index]);
  }
  const kept: ContractIndex[] = [];
  const conflicts: string[] = [];
  for (const [name, group] of byName) {
    const first = JSON.stringify(group[0]);
    if (group.every((index) => JSON.stringify(index) === first)) {
      kept.push(group[0]!);
    } else {
      conflicts.push(
        `[index-name-conflict] index ${name}: declared more than once with different definitions`,
      );
    }
  }
  return { kept, conflicts };
}

/** The table's columns, named in one table-wide pass (shared by every caller). */
function prepare(
  contract: Contract,
  split?: TableSplit,
): {
  readonly id: IdKey;
  readonly ttl: boolean;
  readonly built: Built;
} {
  const fields = fieldsOf(contract);
  const id = idKey(fields.find((field) => field.name === "_id"));
  const ttl = contract.indexes.some(
    (index) => index.expireAfterSeconds !== undefined,
  );
  const reserved = [
    ...(id.primaryKey === null ? ["id"] : ["id__t", "id"]),
    ...(ttl ? [TTL_COLUMN] : []),
    ...METADATA_NAMES,
    ...(split === undefined ? [] : groupMetadataNames(split)),
  ];
  const built = buildFields(
    fields.filter((field) => field.name !== "_id"),
    reserved,
  );
  return { id, ttl, built };
}

/**
 * Translates one partialFilterExpression against the contract's own columns,
 * exactly as the emitter resolves them, without the index rules that may defer
 * the index first. Throws UnsupportedFilterError for anything not exact.
 */
export function translateIndexFilter(
  contract: Contract,
  filter: Record<string, unknown>,
): string {
  const { id, built } = prepare(contract);
  return translatePartialFilter(
    filter,
    filterColumnFor({ columns: built.byField, id }),
  );
}

export function emitContract(
  contract: Contract,
  options: EmitOptions,
): EmitResult {
  const collection = contract.namespace.collection;
  if (contract.collection_disposition === "exclude-ephemeral") {
    return {
      sql: "",
      deferred: [
        `[exclude-ephemeral] collection ${collection}: excluded, no table (plan §3)`,
      ],
      relations: [],
      layout: [],
      triggers: "",
      uniqueNotLive: [],
      keyIndexes: "",
      keyFunctions: [],
      extensions: [],
    };
  }
  const relation = nameAllocator();
  const relations: string[] = [];
  const allocate = (name: string) => {
    const allocated = relation(name);
    relations.push(allocated);
    return allocated;
  };
  const table = allocate(collection);
  const { id, ttl, built } = prepare(contract, options.split);

  const deferred: string[] = [];
  if (contract.collection_disposition === "unknown") {
    deferred.push(
      `[disposition-unknown] collection ${collection}: disposition unknown blocks the D0 exit (plan §3)`,
    );
  }
  // Postgres rejects btree entries over 2704 bytes and Mongo does not, so a
  // text key needs the census to bound the longest _id.
  if (id.primaryKey !== null || id.filter?.wideKey === true) {
    deferred.push(
      "[key-width] primary key _id: key width unverified; the census must show max _id bytes < 2704 (§4.1)",
    );
  }
  for (const path of contract.paths) {
    if (path.disposition === "unknown") {
      deferred.push(
        `[disposition-unknown] path ${dotted(path)}: disposition unknown blocks the D0 exit (plan §3)`,
      );
    }
    for (const constraint of path.constraints) {
      if (constraint.kind === "unique") continue;
      deferred.push(
        `[constraint] ${constraint.kind} ${dotted(path)}: added at the flip (§4.1)`,
      );
    }
  }
  deferred.push(...built.deferred);

  const target = (name: string) =>
    `${quoteIdent(options.schema)}.${quoteIdent(name)}`;
  const statements = [
    [
      `CREATE TABLE ${target(table)} (`,
      [
        ...id.columns,
        ...built.columns,
        ...(ttl ? [`${TTL_COLUMN} timestamptz(3)`] : []),
        ...METADATA,
        ...(options.split === undefined
          ? []
          : groupMetadataSql(options.split)),
        ...(id.primaryKey === null ? [] : [id.primaryKey]),
      ]
        .map((column) => `  ${column}`)
        .join(",\n"),
      ");",
    ].join("\n"),
  ];
  const layout: ColumnLayout[] = [
    {
      table,
      mongoPath: "_id",
      presenceName: "_id",
      column: "id",
      kind: id.primaryKey === null ? "scalar" : "tagged",
      typeTag: id.primaryKey === null ? null : "id__t",
      state: null,
      fidelity: null,
      columns: id.primaryKey === null ? ["id"] : ["id__t", "id"],
    },
    ...built.layout.map((entry) => ({ table, ...entry })),
  ];
  const tables = [table];
  for (const child of built.childTables) {
    const name = allocate(`${table}__${child.field}`);
    tables.push(name);
    layout.push(...child.layout.map((entry) => ({ table: name, ...entry })));
    statements.push(
      [`CREATE TABLE ${target(name)} (`, child.body.join(",\n"), ");"].join(
        "\n",
      ),
    );
  }

  const context: IndexContext = {
    table,
    schema: options.schema,
    columns: built.byField,
    id,
    relation: allocate,
    paths: contract.paths,
  };
  const keyIndexes: string[] = [];
  const overloads = new Set<KeyOverload>();
  if (id.primaryKey !== null) {
    // Mongo's _id index on a multi-typed _id: the (id__t, id) key keeps
    // Int32 5 and Double 5.0 apart, so the class key enforces their equality.
    const name = quoteIdent(allocate(`${table}___id_`));
    overloads.add("text");
    keyIndexes.push(
      `CREATE UNIQUE INDEX ${name} ON ${target(table)} (${keyExpression(options.schema, ID_KEY.key!, false)}) NULLS NOT DISTINCT;`,
    );
  }
  const { kept, conflicts } = dedupeIndexes(contract.indexes);
  deferred.push(...conflicts);
  const uniqueNotLive: string[] = [];
  const extensions = new Set<string>();
  for (const index of kept) {
    if (index.name === "_id_") continue;
    if (index.expireAfterSeconds !== undefined)
      deferred.push(ttlLine(index, context));
    const result = emitIndex(index, context);
    if (result.sql) {
      (result.keys === undefined ? statements : keyIndexes).push(result.sql);
    }
    for (const overload of result.keys ?? []) overloads.add(overload);
    for (const extension of result.extensions ?? []) extensions.add(extension);
    if (result.uniqueNotLive) uniqueNotLive.push(index.name);
    deferred.push(...result.deferred);
  }
  // Named last, so every table and index keeps the name it had before the
  // triggers existed; functions are not relations, so they stay out of
  // `relations`.
  const parentPresence = layout
    .filter(
      (entry) =>
        entry.table === table &&
        entry.state === null &&
        entry.mongoPath !== "_id",
    )
    .map((entry) => entry.presenceName);
  const splitBags =
    options.split === undefined
      ? undefined
      : [
          { column: "_null_present", names: parentPresence },
          ...splitGroupNames(options.split).map((group) => ({
            column: `_null_present_${group}`,
            names: parentPresence.filter(
              (name) => fieldGroup(options.split!, name) === group,
            ),
          })),
        ];
  const triggers = tables.map((name) =>
    presenceTrigger({
      schema: options.schema,
      table: name,
      name: relation(`${name}__presence`),
      layout,
      ...(name === table && splitBags !== undefined
        ? { presenceBags: splitBags }
        : {}),
    }),
  );
  return {
    sql: `${statements.join("\n\n")}\n`,
    deferred,
    relations,
    layout,
    triggers: `${triggers.join("\n\n")}\n`,
    uniqueNotLive,
    keyIndexes: keyIndexes.length === 0 ? "" : `${keyIndexes.join("\n\n")}\n`,
    keyFunctions: KEY_OVERLOADS.filter((overload) => overloads.has(overload)),
    extensions: [...extensions].sort(),
  };
}
