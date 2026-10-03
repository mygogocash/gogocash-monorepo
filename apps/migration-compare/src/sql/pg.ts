// The production PgConnection over one node-postgres Client (decision 17:
// pg 8.22.0, pinned, allowed only in migration workspaces).
//
// The type parsers are the client's own, never pg.types.setTypeParser, so no
// other pg user in the process is affected: int8 parses to bigint (the
// default is a string) and bytea to a plain Uint8Array (the default is a
// Buffer). Every failure is rethrown as a SqlError carrying the SQLSTATE
// only; the driver's message, DETAIL and the connection string never leave
// this file. The connection string is read from the environment by name and
// is never printed, logged or passed on a command line.

import pg from "pg";

import { sqlErrorOf, type PgConnection, type SqlParam, type SqlRows } from "./session.ts";

const INT8 = 20;
const BYTEA = 17;

/** How long a connection attempt may take before it fails. */
const CONNECT_TIMEOUT_MS = 10_000;
const APPLICATION_NAME = "migration-compare";

/**
 * The value of `env[name]`. A missing or empty variable throws an Error that
 * names the variable and nothing else.
 */
export function connectionStringFromEnv(env: Readonly<Record<string, string | undefined>>, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

function clientTypes(): pg.CustomTypesConfig {
  const bytea = pg.types.getTypeParser(BYTEA, "text");
  const getTypeParser = (oid: number, format?: "text" | "binary") => {
    if (format === undefined || format === "text") {
      if (oid === INT8) return (value: string) => BigInt(value);
      if (oid === BYTEA) return (value: string) => new Uint8Array(bytea(value) as Uint8Array);
    }
    return pg.types.getTypeParser(oid, format as "text");
  };
  return { getTypeParser } as pg.CustomTypesConfig;
}

/**
 * The Client configuration connectPg uses. Read-only by default: the session
 * starts with default_transaction_read_only=on.
 */
export function pgClientConfig(
  connectionString: string,
  options?: { readonly readOnly?: boolean; readonly applicationName?: string },
): pg.ClientConfig {
  const readOnly = options?.readOnly ?? true;
  return {
    connectionString,
    application_name: options?.applicationName ?? APPLICATION_NAME,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    types: clientTypes(),
    ...(readOnly ? { options: "-c default_transaction_read_only=on" } : {}),
  };
}

/**
 * One dedicated session. With readOnly (the default) every transaction is
 * read-only: the startup option sets it, and because a parameter in the
 * connection string would override a startup option, the session also sets
 * it once more after connecting, before the caller's first statement.
 */
export async function connectPg(
  connectionString: string,
  options?: { readonly readOnly?: boolean; readonly applicationName?: string },
): Promise<PgConnection> {
  let client: pg.Client;
  try {
    // The driver parses the connection string here, and reads any
    // sslrootcert or sslcert file it names, so a bad string throws an error
    // that can quote part of it (a file path, the URL text).
    client = new pg.Client(pgClientConfig(connectionString, options));
  } catch (error) {
    throw sqlErrorOf(error);
  }
  // An idle client that loses its connection emits 'error', and an unheard
  // 'error' event ends the process. The next statement reports the failure
  // as a SqlError instead.
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (error) {
    throw sqlErrorOf(error);
  }

  const query = async <Row extends Record<string, unknown>>(
    text: string,
    params?: readonly SqlParam[],
  ): Promise<SqlRows<Row>> => {
    try {
      const result = await client.query<Row>({ text, values: params === undefined ? [] : [...params] });
      return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
    } catch (error) {
      throw sqlErrorOf(error);
    }
  };

  let ended: Promise<void> | null = null;
  const end = (): Promise<void> => {
    ended ??= client.end().catch((error: unknown) => {
      throw sqlErrorOf(error);
    });
    return ended;
  };

  if (options?.readOnly ?? true) {
    try {
      await query("SET default_transaction_read_only = on");
    } catch (error) {
      await end().catch(() => {});
      throw error;
    }
  }
  return { query, end };
}
