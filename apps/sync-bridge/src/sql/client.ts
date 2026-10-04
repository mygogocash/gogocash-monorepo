// The bridge's Postgres port (#3020 S2): one statement, or one transaction of
// statements, and nothing else. The production adapter (./pg.ts) runs over a
// node-postgres Pool; the test adapter (test/support/pglite.ts) runs over
// PGlite. Both return int8 as bigint and bytea as Uint8Array; a caller casts
// pg_lsn, json and numeric to ::text when it reads them.
//
// A failed statement surfaces as a SqlError that carries its SQLSTATE only,
// or, for a failure that did not come from the server, the transport code
// Node gave it (ECONNREFUSED, ENOTFOUND, DEPTH_ZERO_SELF_SIGNED_CERT). Driver
// messages, DETAIL lines, host names and connection strings never leave an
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
 * OpenSSL's certificate verification results, as Node names them in a TLS
 * error's `code` (X509_V_ERR_* without the prefix). The host name check that
 * follows a verified chain is Node's own ERR_TLS_CERT_ALTNAME_INVALID.
 */
export const TLS_VERIFY_CODES: ReadonlySet<string> = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_CRL",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECRYPT_CRL_SIGNATURE",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "CERT_SIGNATURE_FAILURE",
  "CRL_SIGNATURE_FAILURE",
  "CERT_NOT_YET_VALID",
  "CERT_HAS_EXPIRED",
  "CRL_NOT_YET_VALID",
  "CRL_HAS_EXPIRED",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
  "ERROR_IN_CRL_LAST_UPDATE_FIELD",
  "ERROR_IN_CRL_NEXT_UPDATE_FIELD",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_CHAIN_TOO_LONG",
  "CERT_REVOKED",
  "INVALID_CA",
  "PATH_LENGTH_EXCEEDED",
  "INVALID_PURPOSE",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "HOSTNAME_MISMATCH",
]);

/**
 * Node's errno names (ECONNREFUSED, ENOTFOUND, ETIMEDOUT, ECONNRESET,
 * EAI_AGAIN) and its own codes (ERR_TLS_CERT_ALTNAME_INVALID,
 * ERR_SSL_WRONG_VERSION_NUMBER): upper-case words joined by underscores,
 * starting with E.
 */
const NODE_CODE = /^E[A-Z0-9]+(?:_[A-Z0-9]+)*$/;
const MAX_TRANSPORT_CODE = 64;

/** A transport failure's code when it is one of the value-free shapes above; anything else is dropped. */
function transportOf(code: unknown): string | null {
  return typeof code === "string" &&
    code.length <= MAX_TRANSPORT_CODE &&
    (NODE_CODE.test(code) || TLS_VERIFY_CODES.has(code))
    ? code
    : null;
}

/**
 * A failed statement or connection, value-free: the message is `sql-error`
 * and the SQLSTATE, or `sql-error` alone when the failure did not come from
 * the server (a refused or dropped connection, a timeout). Such a failure
 * may carry `transport`: the code Node or OpenSSL gave it (ECONNREFUSED,
 * ENOTFOUND, DEPTH_ZERO_SELF_SIGNED_CERT, ...), never its message, host,
 * address or port. It is a field of its own, so the message does not change.
 */
export class SqlError extends Error {
  // Plain fields, not parameter properties, so Node's type stripping can run
  // this file directly.
  readonly sqlState: string | null;
  readonly transport: string | null;

  constructor(sqlState: string | null, transport: string | null = null) {
    super(sqlState === null ? "sql-error" : `sql-error ${sqlState}`);
    this.name = "SqlError";
    this.sqlState = sqlState;
    this.transport = sqlState === null ? transportOf(transport) : null;
  }
}

/**
 * The SqlError for anything a driver threw. Only a server error report (it
 * has a severity) contributes its SQLSTATE. Any other failure contributes its
 * code when that is a transport code (an errno name such as ECONNREFUSED, a
 * Node code such as ERR_TLS_CERT_ALTNAME_INVALID, or a certificate
 * verification result such as DEPTH_ZERO_SELF_SIGNED_CERT); its message and
 * every other field (hostname, address, port) are dropped.
 */
export function sqlErrorOf(error: unknown): SqlError {
  if (error instanceof SqlError) return error;
  if (typeof error !== "object" || error === null) return new SqlError(null);
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  if (typeof severity === "string") {
    return new SqlError(typeof code === "string" && SQLSTATE.test(code) ? code : null);
  }
  return new SqlError(null, transportOf(code));
}
