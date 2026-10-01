// D1 draft DDL from one contract (plan §4). A draft: #3026 finalizes it from
// live contracts. While Mongo owns a table, Postgres enforces only what live
// Mongo enforces (§4.1), so NOT NULL, enum CHECKs, foreign keys and uniques
// Mongo is not known to enforce are never emitted; they go to `deferred`.

import type {
  BsonTypeName,
  Contract,
  ContractIndex,
  ContractPath,
} from "../contract.ts";
import { quoteIdent, uniqueNames } from "./identifiers.ts";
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
}

const OBJECT_ID = "CHECK (%s ~ '^[0-9a-f]{24}$')";
const STATE = "CHECK (%s IN ('missing', 'null', 'empty', 'value'))";
const STRUCTURED: ReadonlySet<BsonTypeName> = new Set([
  "object",
  "array",
  "mixed",
]);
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

interface Field {
  readonly name: string;
  readonly path: ContractPath | undefined;
  readonly nested: ContractPath[];
}

function valueTypes(path: ContractPath | undefined): BsonTypeName[] {
  return (path?.declared_types ?? []).filter(
    (type) => type !== "null" && type !== "undefined",
  );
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

function idColumn(field: Field): string {
  const types = valueTypes(field.path);
  if (types.length === 1 && types[0] === "objectId") {
    return `id text COLLATE "C" PRIMARY KEY ${OBJECT_ID.replace("%s", "id")}`;
  }
  if (types.length === 1 && types[0] === "string")
    return 'id text COLLATE "C" PRIMARY KEY';
  throw new Error(
    "draft DDL needs a single-typed _id (objectId or string); #3026 owns mixed ids",
  );
}

interface Emitted {
  columns: string[];
  childTables: string[];
  filterColumns: Map<string, FilterColumn>;
  deferred: string[];
}

function emitFields(
  contract: Contract,
  table: string,
  schema: string,
): Emitted {
  const fields = fieldsOf(contract).filter((field) => field.name !== "_id");
  const names = uniqueNames(fields.map((field) => field.name));
  const out: Emitted = {
    columns: [],
    childTables: [],
    filterColumns: new Map(),
    deferred: [],
  };

  fields.forEach((field, index) => {
    const column = names[index]!;
    const quoted = quoteIdent(column);
    const types = valueTypes(field.path);
    const moneyChild = field.nested.filter(
      (path) => path.segments[1] === "*" && path.money !== null,
    );

    for (const constraint of field.path?.constraints ?? []) {
      if (constraint.kind !== "unique") {
        out.deferred.push(
          `${constraint.kind} ${field.name}: added at the flip (§4.1)`,
        );
      }
    }

    if (moneyChild.length > 0) {
      // Money is never json/jsonb: one child row per array element.
      const child = uniqueNames([`${table}__${column}`])[0]!;
      const leaves = moneyChild
        .map((path) => path.segments.slice(2).join("_"))
        .filter(Boolean);
      const leafColumns = uniqueNames(leaves).map(
        (leaf) => `  ${quoteIdent(leaf)} numeric`,
      );
      out.childTables.push(
        [
          `CREATE TABLE ${quoteIdent(schema)}.${quoteIdent(child)} (`,
          [
            '  parent_id text COLLATE "C" NOT NULL',
            "  ordinal integer NOT NULL",
            ...leafColumns,
            "  _null_present text[] NOT NULL DEFAULT '{}'",
            "  _extra_ejson json",
            "  PRIMARY KEY (parent_id, ordinal)",
          ].join(",\n"),
          ");",
        ].join("\n"),
      );
      out.columns.push(
        `${quoteIdent(`${column}_state`)} text ${STATE.replace("%s", quoteIdent(`${column}_state`))}`,
      );
      return;
    }

    if (
      types.some((type) => STRUCTURED.has(type)) ||
      field.path?.fidelity !== "none" ||
      field.nested.length > 0
    ) {
      // Fidelity column is the source of truth; the jsonb is derived for queries.
      out.columns.push(`${quoteIdent(`${column}_ejson`)} json`);
      out.columns.push(`${quoted} jsonb`);
      out.columns.push(
        `${quoteIdent(`${column}_state`)} text ${STATE.replace("%s", quoteIdent(`${column}_state`))}`,
      );
      out.filterColumns.set(field.name, {
        column: quoted,
        presenceName: column,
        typeTag: null,
      });
      return;
    }

    if (types.length > 1) {
      const tag = quoteIdent(`${column}__t`);
      out.columns.push(`${tag} smallint`);
      out.columns.push(
        `${quoted} ${types.every((type) => NUMERIC.has(type)) ? "numeric" : "text"}`,
      );
      out.filterColumns.set(field.name, {
        column: quoted,
        presenceName: column,
        typeTag: tag,
      });
      return;
    }

    const type = types[0];
    let sql = type === undefined ? "text" : SCALAR[type];
    if (sql === undefined)
      throw new Error(`draft DDL has no column type for BSON ${type}`);
    // Money doubles hold the shortest round-trip decimal: numeric, no typmod.
    if (field.path?.money && type === "double") sql = "numeric";
    const check =
      type === "objectId" ? ` ${OBJECT_ID.replace("%s", quoted)}` : "";
    out.columns.push(`${quoted} ${sql}${check}`);
    out.filterColumns.set(field.name, {
      column: quoted,
      presenceName: column,
      typeTag: null,
    });
  });
  return out;
}

function emitIndex(
  index: ContractIndex,
  table: string,
  schema: string,
  columns: Map<string, FilterColumn>,
): { sql?: string; deferred?: string } {
  if (index.name === "_id_") return {};
  if (
    index.key.some(
      ([field, direction]) =>
        field.includes(".") || typeof direction === "string",
    )
  ) {
    return {
      deferred: `index ${index.name}: nested, text or geo key, mapped in #3026`,
    };
  }
  if (index.unique && index.source !== "live") {
    return {
      deferred: `unique ${index.name}: not live-confirmed, so not enforced while Mongo owns the table (§4.1)`,
    };
  }
  const keyColumns = index.key.map(([field, direction]) => {
    const column = columns.get(field);
    if (column === undefined)
      throw new Error(
        `index ${index.name} names a field the contract does not declare`,
      );
    const caseFolded =
      (index.collation?.strength ?? 3) <= 2
        ? `lower(${column.column})`
        : column.column;
    return direction === -1 ? `${caseFolded} DESC` : caseFolded;
  });

  const predicates: string[] = [];
  if (index.sparse) {
    const tests = index.key.map(([field]) => presenceTest(columns.get(field)!));
    predicates.push(tests.length === 1 ? tests[0]! : `(${tests.join(" OR ")})`);
  }
  if (index.partialFilterExpression) {
    try {
      predicates.push(
        translatePartialFilter(index.partialFilterExpression, (field) => {
          const column = columns.get(field);
          if (column === undefined)
            throw new UnsupportedFilterError("undeclared field");
          return column;
        }),
      );
    } catch (error) {
      if (error instanceof UnsupportedFilterError) {
        return {
          deferred: `index ${index.name}: ${error.message}, needs review`,
        };
      }
      throw error;
    }
  }
  const name = quoteIdent(uniqueNames([`${table}__${index.name}`])[0]!);
  const unique = index.unique ? "UNIQUE " : "";
  const nulls = index.unique ? " NULLS NOT DISTINCT" : "";
  const where =
    predicates.length > 0 ? ` WHERE ${predicates.join(" AND ")}` : "";
  return {
    sql: `CREATE ${unique}INDEX ${name} ON ${quoteIdent(schema)}.${quoteIdent(table)} (${keyColumns.join(", ")})${nulls}${where};`,
  };
}

export function emitContract(
  contract: Contract,
  options: EmitOptions,
): EmitResult {
  const table = uniqueNames([contract.namespace.collection])[0]!;
  const id = fieldsOf(contract).find((field) => field.name === "_id");
  if (id === undefined) throw new Error("a contract must declare _id");
  const fields = emitFields(contract, table, options.schema);
  const ttl = contract.indexes.some(
    (index) => index.expireAfterSeconds !== undefined,
  );

  const columns = [
    idColumn(id),
    ...fields.columns,
    ...(ttl ? ["expires_at timestamptz(3)"] : []),
    "_null_present text[] NOT NULL DEFAULT '{}'",
    "_extra_ejson json",
    "_extra jsonb",
    "_src_ts bigint",
    "_image_source text",
    "_migrated_at timestamptz(3)",
    "_row_hash bytea",
  ];
  const statements = [
    [
      `CREATE TABLE ${quoteIdent(options.schema)}.${quoteIdent(table)} (`,
      columns.map((column) => `  ${column}`).join(",\n"),
      ");",
    ].join("\n"),
    ...fields.childTables,
  ];
  const deferred = [...fields.deferred];
  if (ttl)
    deferred.push(
      `ttl ${table}: expires_at purge enabled only at the flip, with a canary (§4)`,
    );
  for (const index of contract.indexes) {
    const result = emitIndex(
      index,
      table,
      options.schema,
      fields.filterColumns,
    );
    if (result.sql) statements.push(result.sql);
    if (result.deferred) deferred.push(result.deferred);
  }
  return { sql: `${statements.join("\n\n")}\n`, deferred };
}
