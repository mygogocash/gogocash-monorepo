// Reads what Postgres actually holds after the draft DDL is applied (#3026):
// indexes, columns and names, straight from pg_catalog. The queries are plain
// and deterministic (every result is ordered by name, and name sorts in the C
// collation), so the same database always reads back the same way. They read
// definitions only, never a row of data.
//
// The reader works over the smallest client both PGlite and node-postgres
// satisfy, so CI runs it on PGlite 0.3.16 (PostgreSQL 17.5) and a later run can
// point it at a real branch database unchanged.

export interface CatalogClient {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface CatalogIndexKey {
  /** The column name for a plain column key; null for an expression key. */
  readonly column: string | null;
  /** pg_get_indexdef(indexrelid, k, true): the column, quoted as needed, or the expression. */
  readonly definition: string;
  /** DESC, from bit 0 of indoption. */
  readonly desc: boolean;
  readonly opclass: string | null;
}

export interface CatalogIndex {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  /** The access method: btree, gin, ... */
  readonly method: string;
  /** Key columns in order; INCLUDE columns are not keys and are left out. */
  readonly keys: readonly CatalogIndexKey[];
  readonly unique: boolean;
  readonly primary: boolean;
  readonly nullsNotDistinct: boolean;
  /** pg_get_expr(indpred, indrelid), or null for a full index. */
  readonly predicate: string | null;
}

export interface CatalogColumn {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  /** format_type(atttypid, atttypmod), e.g. `timestamp(3) with time zone`. */
  readonly type: string;
  /** The column's collation name, or null for a type without one. */
  readonly collation: string | null;
}

export interface CatalogName {
  readonly schema: string;
  readonly kind: "relation" | "function" | "trigger";
  readonly name: string;
  /** The table a trigger belongs to; null for relations and functions. */
  readonly table: string | null;
}

/** Every schema but the system ones (pg_catalog, pg_toast, information_schema). */
const USER_SCHEMA = (column: string) =>
  `${column} NOT LIKE 'pg\\_%' AND ${column} <> 'information_schema'`;

const INDEX_SQL = `
SELECT n.nspname AS schema,
       t.relname AS table,
       c.relname AS name,
       am.amname AS method,
       i.indisunique AS unique,
       i.indisprimary AS primary,
       i.indnullsnotdistinct AS nulls_not_distinct,
       pg_get_expr(i.indpred, i.indrelid) AS predicate,
       (SELECT json_agg(json_build_object(
                 'column', a.attname,
                 'definition', pg_get_indexdef(i.indexrelid, k.n, true),
                 'desc', (i.indoption[k.n - 1]::int & 1) = 1,
                 'opclass', oc.opcname)
               ORDER BY k.n)
          FROM generate_series(1, i.indnkeyatts) AS k(n)
          LEFT JOIN pg_attribute a
            ON i.indkey[k.n - 1] <> 0
           AND a.attrelid = i.indrelid
           AND a.attnum = i.indkey[k.n - 1]
          LEFT JOIN pg_opclass oc ON oc.oid = i.indclass[k.n - 1]) AS keys
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_class t ON t.oid = i.indrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  JOIN pg_am am ON am.oid = c.relam
 WHERE ${USER_SCHEMA("n.nspname")}
 ORDER BY n.nspname, t.relname, c.relname`;

const COLUMN_SQL = `
SELECT n.nspname AS schema,
       c.relname AS table,
       a.attname AS column,
       format_type(a.atttypid, a.atttypmod) AS type,
       co.collname AS collation
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_collation co ON co.oid = a.attcollation
 WHERE c.relkind IN ('r', 'p')
   AND a.attnum > 0
   AND NOT a.attisdropped
   AND ${USER_SCHEMA("n.nspname")}
 ORDER BY n.nspname, c.relname, a.attnum`;

// Relations share one namespace per schema (tables, indexes, sequences,
// views, composite types); TOAST tables live in pg_toast and are excluded.
const NAME_SQL = `
SELECT schema, kind, name, "table" FROM (
  SELECT n.nspname AS schema, 'relation' AS kind, c.relname AS name, NULL::name AS "table"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind <> 't' AND ${USER_SCHEMA("n.nspname")}
  UNION ALL
  SELECT n.nspname, 'function', p.proname, NULL::name
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE ${USER_SCHEMA("n.nspname")}
  UNION ALL
  SELECT n.nspname, 'trigger', tg.tgname, c.relname
    FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE NOT tg.tgisinternal AND ${USER_SCHEMA("n.nspname")}
) AS names
 ORDER BY schema, kind, name, "table" NULLS FIRST`;

interface IndexRow {
  schema: string;
  table: string;
  name: string;
  method: string;
  unique: boolean;
  primary: boolean;
  nulls_not_distinct: boolean;
  predicate: string | null;
  keys: CatalogIndexKey[] | string | null;
}

/** json_agg arrives parsed from both drivers; a text form is parsed here. */
function parseKeys(keys: IndexRow["keys"]): CatalogIndexKey[] {
  const list = typeof keys === "string" ? (JSON.parse(keys) as unknown) : keys;
  if (list === null) return [];
  return (list as CatalogIndexKey[]).map((key) => ({
    column: key.column ?? null,
    definition: key.definition,
    desc: key.desc === true,
    opclass: key.opclass ?? null,
  }));
}

export async function readIndexCatalog(
  client: CatalogClient,
): Promise<CatalogIndex[]> {
  const { rows } = await client.query<IndexRow>(INDEX_SQL);
  return rows.map((row) => ({
    schema: row.schema,
    table: row.table,
    name: row.name,
    method: row.method,
    keys: parseKeys(row.keys),
    unique: row.unique,
    primary: row.primary,
    nullsNotDistinct: row.nulls_not_distinct,
    predicate: row.predicate,
  }));
}

export async function readColumns(
  client: CatalogClient,
): Promise<CatalogColumn[]> {
  const { rows } = await client.query<CatalogColumn>(COLUMN_SQL);
  return rows.map((row) => ({
    schema: row.schema,
    table: row.table,
    column: row.column,
    type: row.type,
    collation: row.collation ?? null,
  }));
}

export async function readNames(client: CatalogClient): Promise<CatalogName[]> {
  const { rows } = await client.query<CatalogName>(NAME_SQL);
  return rows.map((row) => ({
    schema: row.schema,
    kind: row.kind,
    name: row.name,
    table: row.table ?? null,
  }));
}
