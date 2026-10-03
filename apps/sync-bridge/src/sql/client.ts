// The bridge's Postgres port (#3020 S2): one statement, or one transaction of
// statements, and nothing else. The production adapter (./pg.ts) runs over a
// node-postgres Pool; the test adapter (test/support/pglite.ts) runs over
// PGlite. Both return int8 as bigint and bytea as Uint8Array; a caller casts
// pg_lsn, json and numeric to ::text when it reads them.
//
// A failed statement surfaces as a SqlError that carries its SQLSTATE only.
// Driver messages, DETAIL lines and connection strings never leave an
// adapter, because a DETAIL line can quote a row's values.

export type SqlParam =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | readonly string[];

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

export interface SqlClient extends SqlQueryable {
  /**
   * Runs BEGIN, `fn` and COMMIT on one connection. When `fn` or COMMIT
   * fails, runs ROLLBACK and rethrows.
   */
  transaction<T>(fn: (tx: SqlQueryable) => Promise<T>): Promise<T>;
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
 * EPIPE, is not a SQLSTATE and is dropped.
 */
export function sqlErrorOf(error: unknown): SqlError {
  if (error instanceof SqlError) return error;
  if (typeof error !== "object" || error === null) return new SqlError(null);
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  return new SqlError(
    typeof severity === "string" &&
      typeof code === "string" &&
      SQLSTATE.test(code)
      ? code
      : null,
  );
}
