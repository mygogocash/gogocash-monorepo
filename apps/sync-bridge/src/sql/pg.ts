// The production SqlClient over a node-postgres Pool (decision 17: pg 8.22.0,
// pinned, allowed only in migration workspaces).
//
// The type parsers are the pool's own, never pg.types.setTypeParser, so no
// other pg user in the process is affected: int8 parses to bigint (the
// default is a string) and bytea to a plain Uint8Array (the default is a
// Buffer). Every failure is rethrown as a SqlError carrying the SQLSTATE
// only; the driver's message, DETAIL and the connection string never leave
// this file.

import pg from "pg";

import {
  SqlError,
  sqlErrorOf,
  type SqlClient,
  type SqlParam,
  type SqlQueryable,
  type SqlRows,
} from "./client.ts";

const INT8 = 20;
const BYTEA = 17;

/** How long a pool may wait for a connection before the call fails. */
const CONNECT_TIMEOUT_MS = 10_000;
/** The applier holds one connection per group; one more serves the store. */
const DEFAULT_MAX = 2;

export interface PgSqlClientOptions {
  readonly connectionString: string;
  /** Reported as application_name, so a DBA can tell the bridge's sessions apart. */
  readonly applicationName: string;
  readonly max?: number;
}

function poolTypes(): pg.CustomTypesConfig {
  const bytea = pg.types.getTypeParser(BYTEA, "text");
  const getTypeParser = (oid: number, format?: "text" | "binary") => {
    if (format === undefined || format === "text") {
      if (oid === INT8) return (value: string) => BigInt(value);
      if (oid === BYTEA) {
        return (value: string) => new Uint8Array(bytea(value) as Uint8Array);
      }
    }
    return pg.types.getTypeParser(oid, format as "text");
  };
  return { getTypeParser } as pg.CustomTypesConfig;
}

interface Ran<Row> extends SqlRows<Row> {
  readonly command: string;
}

async function run<Row extends Record<string, unknown>>(
  target: pg.Pool | pg.PoolClient,
  text: string,
  params?: readonly SqlParam[],
): Promise<Ran<Row>> {
  try {
    const result = await target.query<Row>({
      text,
      values: params === undefined ? [] : [...params],
    });
    return {
      rows: result.rows,
      rowCount: result.rowCount ?? result.rows.length,
      command: result.command,
    };
  } catch (error) {
    throw sqlErrorOf(error);
  }
}

export function createPgSqlClient(
  options: PgSqlClientOptions,
): SqlClient & { end(): Promise<void> } {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    application_name: options.applicationName,
    max: options.max ?? DEFAULT_MAX,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    types: poolTypes(),
  });
  // An idle client that loses its connection emits 'error' on the pool, and
  // an unheard 'error' event ends the process. The pool already discards
  // that client; the next statement reports the failure as a SqlError.
  pool.on("error", () => {});

  return {
    query: (text, params) => run(pool, text, params),

    async transaction<T>(fn: (tx: SqlQueryable) => Promise<T>): Promise<T> {
      let client: pg.PoolClient;
      try {
        client = await pool.connect();
      } catch (error) {
        throw sqlErrorOf(error);
      }
      // A checked-out client has no pool listener: an 'error' here (the
      // server ended the session) must not end the process. The client is
      // destroyed on release instead of going back to the pool.
      let broken = false;
      const onError = () => {
        broken = true;
      };
      client.on("error", onError);
      try {
        await run(client, "BEGIN");
        const result = await fn({ query: (text, params) => run(client, text, params) });
        const commit = await run(client, "COMMIT");
        // COMMIT of a transaction that already failed answers ROLLBACK
        // without an error; that must not read as success.
        if (commit.command !== "COMMIT") throw new SqlError("25P02");
        return result;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          broken = true;
        }
        throw error;
      } finally {
        client.removeListener("error", onError);
        client.release(broken);
      }
    },

    end: () => pool.end(),
  };
}
