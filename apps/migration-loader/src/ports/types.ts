// The loader port (#3022): the one seam between the loader and a Postgres
// target. The production adapter (./psql.ts) streams COPY through
// `psql \copy`; the test adapter (./pglite.ts) loads PGlite 0.3.16 in
// process. Both report failures as a PortError that carries a code and a
// SQLSTATE only, never server text, because a server message can quote a row.

export interface QualifiedTable {
  readonly schema: string;
  readonly table: string;
}

/** The column types the D1 draft, the codec columns and the two money tables use. */
export type PgColumnType =
  | "text"
  | "smallint"
  | "integer"
  | "bigint"
  | "double precision"
  | "numeric"
  | "boolean"
  | "timestamptz"
  | "bytea"
  | "json"
  | "jsonb"
  | "text[]";

export interface CatalogColumn {
  readonly name: string;
  readonly type: PgColumnType;
  readonly notNull: boolean;
  readonly hasDefault: boolean;
}

export interface CatalogTable {
  /** In attnum order. */
  readonly columns: readonly CatalogColumn[];
  /** The primary key's columns in key order, from pg_index. */
  readonly primaryKey: readonly string[];
}

export interface LoaderPort {
  readonly kind: "pglite" | "psql";
  /** Runs SQL without parameters (DDL, the post-load builds). */
  exec(sql: string): Promise<void>;
  /**
   * Runs one query on the port's single session. Callers cast every selected
   * column to text, so each cell is a string or null.
   */
  query(sql: string, params?: readonly (string | null)[]): Promise<readonly Record<string, string | null>[]>;
  /**
   * Loads COPY text-format lines (no trailing newline) into `table` as one
   * COPY statement, so it loads every line or none, and returns how many
   * rows were loaded.
   */
  copyIn(table: QualifiedTable, columns: readonly string[], lines: AsyncIterable<string>): Promise<number>;
  close(): Promise<void>;
}

export type PortErrorCode = "copy-failed" | "exec-failed" | "query-failed" | "connection-env";

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** A port failure: the code and, when Postgres gave one, the SQLSTATE. Nothing else. */
export class PortError extends Error {
  readonly code: PortErrorCode;
  readonly sqlstate: string | null;

  constructor(code: PortErrorCode, sqlstate: string | null = null) {
    const state = sqlstate !== null && SQLSTATE.test(sqlstate) ? sqlstate : null;
    super(state === null ? code : `${code} (SQLSTATE ${state})`);
    this.name = "PortError";
    this.code = code;
    this.sqlstate = state;
  }
}

/** `"schema"."table"`, each identifier quoted. */
export function quoteTable(table: QualifiedTable): string {
  return `${quoteIdent(table.schema)}.${quoteIdent(table.table)}`;
}

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** `schema.table`, unquoted: the key the catalog and the report use. */
export const qualifiedName = (table: QualifiedTable): string => `${table.schema}.${table.table}`;

/**
 * The code and SQLSTATE of a port failure, matched by name so a port built
 * against another copy of the class still reports them; null otherwise.
 */
export function asPortError(error: unknown): { code: string; sqlstate: string | null } | null {
  if (!(error instanceof Error) || error.name !== "PortError") return null;
  const { code, sqlstate } = error as Error & { code?: unknown; sqlstate?: unknown };
  if (typeof code !== "string") return null;
  return { code, sqlstate: typeof sqlstate === "string" && SQLSTATE.test(sqlstate) ? sqlstate : null };
}
