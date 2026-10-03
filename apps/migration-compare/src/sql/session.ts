// The compare's Postgres port (#3017): one statement at a time on one
// session, and nothing else. It mirrors the contract of the in-flight #3020
// bridge port (apps/sync-bridge/src/sql/client.ts), which this workspace never
// imports because that branch is unmerged.
//
// Adapter contract, shared by the production adapter (./pg.ts) and the test
// adapter (test/support/pglite.ts):
// - int8 is ALWAYS a bigint, even below 2^53;
// - bytea is a Uint8Array;
// - pg_lsn, numeric and json are read by casting them to ::text in the SQL.
//
// A failed statement or connection surfaces as a SqlError that carries its
// SQLSTATE only. Driver messages, DETAIL lines and connection strings never
// leave an adapter, because a DETAIL line can quote a row's values.

export type SqlParam =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | readonly string[]
  | readonly Uint8Array[];

export interface SqlRows<Row> {
  readonly rows: readonly Row[];
  readonly rowCount: number;
}

export interface SqlQueryable {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: readonly SqlParam[],
  ): Promise<SqlRows<Row>>;
}

/** One dedicated session, which the caller ends exactly once. */
export interface PgConnection extends SqlQueryable {
  end(): Promise<void>;
}

/** Five characters of class and condition, as Postgres reports them. */
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * A failed statement or connection, value-free: the message is `sql-error`
 * and the SQLSTATE, or `sql-error` alone when the failure did not come from
 * the server (a refused or dropped connection, a timeout).
 */
export class SqlError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly sqlState: string | null;

  constructor(sqlState: string | null) {
    super(sqlState === null ? "sql-error" : `sql-error ${sqlState}`);
    this.name = "SqlError";
    this.sqlState = sqlState;
  }
}

/**
 * The SqlError for anything a driver threw. Only a server error report (it
 * has a severity) contributes its SQLSTATE; a socket error's code, such as
 * ECONNREFUSED, is not a SQLSTATE and is dropped. Nothing else of the original
 * error is kept, not even as a cause, because its message, DETAIL or
 * parameters can carry row values or a connection string.
 */
export function sqlErrorOf(error: unknown): SqlError {
  if (error instanceof SqlError) return error;
  if (typeof error !== "object" || error === null) return new SqlError(null);
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  return new SqlError(
    typeof severity === "string" && typeof code === "string" && SQLSTATE.test(code)
      ? code
      : null,
  );
}
