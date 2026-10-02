// D1 draft DDL from one contract (plan §4). A draft: #3026 finalizes it from
// live contracts. While Mongo owns a table, Postgres enforces only what live
// Mongo enforces (§4.1), so NOT NULL, enum CHECKs, foreign keys and uniques
// Mongo is not known to enforce are never emitted; they go to `deferred`.
// Anything the draft cannot map exactly is deferred too, never guessed, and
// every deferred line starts with a bracketed reason code.

import type {
  BsonTypeName,
  Contract,
  ContractIndex,
  ContractPath,
} from "../contract.ts";
import { nameAllocator, quoteIdent } from "./identifiers.ts";
import {
  presenceTest,
  translatePartialFilter,
  UnsupportedFilterError,
  type FilterColumn,
} from "./partial-filter.ts";

export interface EmitOptions {
  /** The Postgres schema (domain) the table belongs to. */
  readonly schema: string;
}

export interface EmitResult {
  readonly sql: string;
  /** What the draft leaves out and why, one line each, value-free. */
  readonly deferred: string[];
  /** Every relation the SQL creates (table, child tables, indexes), in order. */
  readonly relations: string[];
}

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

/** Columns every table carries, reserved before any Mongo field is named. */
const METADATA = [
  "_null_present text[] NOT NULL DEFAULT '{}'",
  "_extra_ejson json",
  "_extra jsonb",
  "_src_ts bigint",
  "_image_source text",
  "_migrated_at timestamptz(3)",
  "_row_hash bytea",
];
const METADATA_NAMES = METADATA.map((column) => column.split(" ")[0]!);
const TTL_COLUMN = "_ttl_expires_at";
const CHILD_RESERVED = [
  "parent_id",
  "ordinal",
  "_null_present",
  "_extra_ejson",
];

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
  readonly deferred: string | null;
}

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
        },
        deferred: null,
      };
    }
  }
  // §4: a key Mongo can hold in several type classes is (type_class, value).
  const declared =
    types.length === 0 ? "not declared" : `declared ${types.join(", ")}`;
  return {
    columns: ["id__t smallint NOT NULL", 'id text COLLATE "C" NOT NULL'],
    primaryKey: "PRIMARY KEY (id__t, id)",
    filter: null,
    deferred: `[id-multi-type] _id: ${declared}; the key becomes (type_class, canonical_value) in #3026 (§4)`,
  };
}

interface Built {
  readonly columns: string[];
  readonly childTables: { readonly field: string; readonly body: string[] }[];
  readonly byField: Map<string, Column>;
  readonly deferred: string[];
}

function childTableBody(field: Field): {
  body: string[];
  deferred: string[];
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
  const columns: { name: string; sql: (column: string) => string }[] = [];
  const addLeaf = (
    name: string,
    path: ContractPath | undefined,
    deeper: boolean,
  ) => {
    const types = valueTypes(path);
    const money = isMoney(path);
    if (!deeper && path !== undefined && isMoneyText(path)) {
      if (types.length > 1)
        columns.push({ name: `${name}__t`, sql: () => "smallint" });
      columns.push({ name: `${name}_text`, sql: () => "text" });
      columns.push({ name, sql: () => moneyNumeric(path) });
      deferred.push(
        moneyText(dotted(path), quoteIdent(`${name}_text`), quoteIdent(name)),
      );
      return;
    }
    if (deeper || types.some((type) => SCALAR[type] === undefined)) {
      // Money is never typed as json on purpose: a Mixed money leaf keeps
      // fidelity here and #3026 picks its numeric column.
      if (money) deferred.push(moneyMixed(dotted(path!)));
      columns.push({ name: `${name}_ejson`, sql: () => "json" });
    } else if (types.length > 1 || path?.type_tag === true) {
      columns.push({ name: `${name}__t`, sql: () => "smallint" });
      columns.push({
        name,
        sql: () =>
          types.length > 0 && types.every((type) => NUMERIC.has(type))
            ? "numeric"
            : "text",
      });
    } else {
      columns.push({
        name,
        sql: (column) => scalarSql(types[0], money, column),
      });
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
  const body = [
    '  parent_id text COLLATE "C" NOT NULL',
    "  ordinal integer NOT NULL",
    ...columns.map(({ name, sql }) => {
      const column = quoteIdent(take(name));
      return `  ${column} ${sql(column)}`;
    }),
    "  _null_present text[] NOT NULL DEFAULT '{}'",
    "  _extra_ejson json",
    "  PRIMARY KEY (parent_id, ordinal)",
  ];
  return { body, deferred };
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
  };

  for (const field of fields) {
    const shape = shapeOf(field);
    const types = valueTypes(field.path);
    if (shape.kind === "money-array") {
      const state = quoteIdent(take(`${field.name}_state`));
      out.columns.push(`${state} text ${STATE_CHECK(state)}`);
      const child = childTableBody(field);
      out.childTables.push({ field: field.name, body: child.body });
      out.deferred.push(...child.deferred);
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
      });
      continue;
    }
    if (shape.kind === "structured") {
      const ejson = quoteIdent(take(`${field.name}_ejson`));
      const value = quoteIdent(take(field.name));
      const state = quoteIdent(take(`${field.name}_state`));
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
        const copy = quoteIdent(take(path.segments.join("__")));
        out.columns.push(`${copy} numeric`);
        out.deferred.push(
          `[money-subdocument] money ${dotted(path)}: copied to ${copy} numeric; which column is authoritative is decided in #3026`,
        );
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
        },
        shape,
        wideKey: true,
      });
      continue;
    }
    if (field.path !== undefined && isMoneyText(field.path)) {
      const tag =
        types.length > 1 ? quoteIdent(take(`${field.name}__t`)) : null;
      const text = quoteIdent(take(`${field.name}_text`));
      const value = quoteIdent(take(field.name));
      if (tag !== null) out.columns.push(`${tag} smallint`);
      out.columns.push(`${text} text`, `${value} ${moneyNumeric(field.path)}`);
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
      });
      continue;
    }
    if (shape.kind === "tagged") {
      const tag = quoteIdent(take(`${field.name}__t`));
      const value = quoteIdent(take(field.name));
      out.columns.push(`${tag} smallint`);
      out.columns.push(`${value} ${shape.numeric ? "numeric" : "text"}`);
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
      });
      continue;
    }
    const value = quoteIdent(take(field.name));
    const money = field.path?.money !== null && field.path?.money !== undefined;
    out.columns.push(`${value} ${scalarSql(shape.type, money, value)}`);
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
}

function columnFor(context: IndexContext, field: string): Column | undefined {
  if (field === "_id") return context.id.filter ?? undefined;
  return context.columns.get(field);
}

function filterColumnFor(context: IndexContext) {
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

function emitIndex(
  index: ContractIndex,
  context: IndexContext,
): { sql?: string; deferred: string[] } {
  const deferred: string[] = [];
  const defer = (line: string) => ({ deferred: [...deferred, line] });
  const label = `index ${index.name}`;

  for (const [, direction] of index.key) {
    const family = keyFamily(direction);
    if (family === "text") {
      return defer(
        `[text-index] ${label}: text index, maps to tsvector/pg_trgm in #3026 (§4)`,
      );
    }
    if (family !== null) {
      return defer(`[geo-or-hashed] ${label}: ${family} key, mapped in #3026`);
    }
  }
  for (const [field] of index.key) {
    if (!field.includes(".")) continue;
    const root = context.columns.get(field.split(".")[0]!);
    return defer(
      root !== undefined && isArrayColumn(root)
        ? `[multikey] ${label}: an array path is multikey in Mongo, mapped in #3026`
        : `[nested-key] ${label}: nested key, mapped in #3026`,
    );
  }
  const keyColumns: Column[] = [];
  for (const [field] of index.key) {
    if (field === "_id" && context.id.filter === null) {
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
      return defer(
        `[unique-not-live] unique ${index.name}: not live-confirmed, so not enforced while Mongo owns the table (§4.1)`,
      );
    }
    if (keyColumns.some((column) => column.shape.kind === "structured")) {
      return defer(
        `[unique-mixed] unique ${index.name}: a unique over a mixed path needs the (type_class, canonical_value) key (§4)`,
      );
    }
    if (
      keyColumns.some(
        (column) => column.shape.kind === "tagged" && !column.shape.numeric,
      )
    ) {
      return defer(
        `[unique-multi-type] unique ${index.name}: a unique over a multi-typed path needs the (type_class, canonical_value) key (§4)`,
      );
    }
  }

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
  const keys = index.key.map(([, direction], position) => {
    const column = keyColumns[position]!;
    const text =
      column.shape.kind === "scalar" && column.shape.type === "string";
    const expression =
      fold && text ? `lower(${column.filter.column})` : column.filter.column;
    return direction === -1 ? `${expression} DESC` : expression;
  });
  if (keyColumns.some((column) => column.wideKey)) {
    deferred.push(
      `[key-width] ${label}: key width unverified; the census must show max indexed bytes < 2704 (§4.1)`,
    );
  }
  const unique = index.unique ? "UNIQUE " : "";
  const nulls = index.unique ? " NULLS NOT DISTINCT" : "";
  return {
    sql: `CREATE ${unique}INDEX ${name} ON ${target} (${keys.join(", ")})${nulls}${where};`,
    deferred,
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
  const fields = fieldsOf(contract);
  const id = idKey(fields.find((field) => field.name === "_id"));
  const ttl = contract.indexes.some(
    (index) => index.expireAfterSeconds !== undefined,
  );
  const reserved = [
    ...(id.primaryKey === null ? ["id"] : ["id__t", "id"]),
    ...(ttl ? [TTL_COLUMN] : []),
    ...METADATA_NAMES,
  ];
  const built = buildFields(
    fields.filter((field) => field.name !== "_id"),
    reserved,
  );

  const deferred: string[] = [];
  if (contract.collection_disposition === "unknown") {
    deferred.push(
      `[disposition-unknown] collection ${collection}: disposition unknown blocks the D0 exit (plan §3)`,
    );
  }
  if (id.deferred !== null) deferred.push(id.deferred);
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
        ...(id.primaryKey === null ? [] : [id.primaryKey]),
      ]
        .map((column) => `  ${column}`)
        .join(",\n"),
      ");",
    ].join("\n"),
  ];
  for (const child of built.childTables) {
    const name = allocate(`${table}__${child.field}`);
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
  };
  const { kept, conflicts } = dedupeIndexes(contract.indexes);
  deferred.push(...conflicts);
  for (const index of kept) {
    if (index.name === "_id_") continue;
    if (index.expireAfterSeconds !== undefined)
      deferred.push(ttlLine(index, context));
    const result = emitIndex(index, context);
    if (result.sql) statements.push(result.sql);
    deferred.push(...result.deferred);
  }
  return { sql: `${statements.join("\n\n")}\n`, deferred, relations };
}
