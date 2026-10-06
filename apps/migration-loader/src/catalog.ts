// The target's columns and primary keys, read from pg_catalog after the
// pre-load DDL (#3022). The loader encodes every row against these columns,
// so a cell the table has no column for, or a NOT NULL column a row leaves
// empty, is caught before COPY instead of by the server.

import { qualifiedName, type CatalogColumn, type CatalogTable, type LoaderPort, type PgColumnType, type QualifiedTable } from "./ports/types.ts";

export class CatalogError extends Error {
  readonly code: "table-missing" | "column-type-unsupported";
  /** schema.table, or schema.table.column. */
  readonly at: string;

  constructor(code: "table-missing" | "column-type-unsupported", at: string) {
    super(`${code} at ${at}`);
    this.name = "CatalogError";
    this.code = code;
    this.at = at;
  }
}

/** pg_type.typname to the loader's column type. */
const TYPES: Readonly<Record<string, PgColumnType>> = {
  text: "text",
  int2: "smallint",
  int4: "integer",
  int8: "bigint",
  float8: "double precision",
  numeric: "numeric",
  bool: "boolean",
  timestamptz: "timestamptz",
  bytea: "bytea",
  json: "json",
  jsonb: "jsonb",
  _text: "text[]",
};

const COLUMNS_SQL = `SELECT n.nspname::text AS schema_name, c.relname::text AS table_name,
       a.attname::text AS column_name, t.typname::text AS type_name,
       a.attnotnull::text AS not_null, a.atthasdef::text AS has_default
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
 WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
   AND n.nspname IN (SELECT jsonb_array_elements_text($1::jsonb))
 ORDER BY n.nspname, c.relname, a.attnum`;

const PRIMARY_KEY_SQL = `SELECT n.nspname::text AS schema_name, c.relname::text AS table_name,
       a.attname::text AS column_name
  FROM pg_catalog.pg_index i
  JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
 WHERE i.indisprimary
   AND n.nspname IN (SELECT jsonb_array_elements_text($1::jsonb))
 ORDER BY n.nspname, c.relname, k.ord`;

/**
 * Every table in `tables`, keyed by `schema.table`, its columns in attnum
 * order and its primary key from pg_index. Throws a CatalogError for a
 * missing table or a column type the loader does not write.
 */
export async function readCatalog(
  port: LoaderPort,
  tables: readonly QualifiedTable[],
): Promise<Map<string, CatalogTable>> {
  const wanted = new Set(tables.map(qualifiedName));
  const schemas = JSON.stringify([...new Set(tables.map((table) => table.schema))].sort());
  const columns = new Map<string, CatalogColumn[]>();
  for (const row of await port.query(COLUMNS_SQL, [schemas])) {
    const key = `${row.schema_name}.${row.table_name}`;
    if (!wanted.has(key)) continue;
    const type = TYPES[row.type_name ?? ""];
    if (type === undefined) throw new CatalogError("column-type-unsupported", `${key}.${row.column_name}`);
    const list = columns.get(key) ?? [];
    list.push({
      name: row.column_name!,
      type,
      notNull: row.not_null === "true",
      hasDefault: row.has_default === "true",
    });
    columns.set(key, list);
  }
  const keys = new Map<string, string[]>();
  for (const row of await port.query(PRIMARY_KEY_SQL, [schemas])) {
    const key = `${row.schema_name}.${row.table_name}`;
    if (!wanted.has(key)) continue;
    keys.set(key, [...(keys.get(key) ?? []), row.column_name!]);
  }
  const catalog = new Map<string, CatalogTable>();
  for (const key of wanted) {
    const found = columns.get(key);
    if (found === undefined) throw new CatalogError("table-missing", key);
    catalog.set(key, { columns: found, primaryKey: keys.get(key) ?? [] });
  }
  return catalog;
}
