// The production SqlClient over a node-postgres Pool (decision 17: pg 8.22.0,
// pinned, allowed only in migration workspaces).
//
// The type parsers are the pool's own, never pg.types.setTypeParser, so no
// other pg user in the process is affected: int8 parses to bigint (the
// default is a string) and bytea to a plain Uint8Array (the default is a
// Buffer). Every failure is rethrown as a SqlError carrying the SQLSTATE
// only, or the transport code of a failure that did not come from the server
// (./client.ts sqlErrorOf); the driver's message, DETAIL, the host and the
// connection string never leave this file.

import pg from "pg";

import { openSqlLockSession, type LockSession } from "../state/writer-lock.ts";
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
  target: pg.Pool | pg.ClientBase,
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

/**
 * Settings of the writer lock's session (#3020, #3012). Each is a user-level
 * setting, so any role may set it for its own session.
 * - TCP keepalives on the server side: a client that vanished without closing
 *   (a partition) is noticed in about a minute rather than the operating
 *   system's default (two hours on Linux), so its lock is released. Ignored on
 *   a Unix socket. Behind a provider's proxy it covers the proxy's hop only
 *   (UNVERIFIED on PlanetScale).
 * - No idle-session timeout: the session is idle between confirmations.
 * - A 5 s lock timeout: the epoch claim waits for the checkpoint row lock of
 *   an apply transaction still in flight (a writer that lost its lock), and a
 *   claim cut short by the server (55P03) is retried after the backoff on a
 *   new session, rather than a backend left waiting with the advisory lock.
 */
const LOCK_SESSION_SETTINGS = [
  "SET tcp_keepalives_idle = 30",
  "SET tcp_keepalives_interval = 10",
  "SET tcp_keepalives_count = 3",
  "SET idle_session_timeout = 0",
  "SET lock_timeout = 5000",
] as const;

/** How long close() waits for the server to end the session before it gives up on the goodbye. */
const LOCK_END_WAIT_MS = 5_000;

/** client.end() waits for the server's answer; a dead network must not hold the process's exit. */
async function endWithin(client: pg.Client): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    client.end().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LOCK_END_WAIT_MS);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
}

/**
 * The writer lock's session: one dedicated pg.Client, never a pool
 * connection, so the advisory lock lives exactly as long as this session (a
 * pool discards the connection of a failed statement, and with it any
 * session state). It runs only the lock's own statements, and carries the
 * owner marker set at open (src/state/writer-lock.ts). `ended` settles on
 * the client's 'error' or 'end' (the server ended the session, the network
 * dropped it, or close()); TCP keepalive on the client side notices a dead
 * server. Failures are SqlErrors carrying the SQLSTATE, or the transport code
 * (a refused connection, a host that does not resolve, a certificate that
 * fails verification), and nothing else.
 */
export async function openPgLockSession(options: Omit<PgSqlClientOptions, "max">): Promise<LockSession> {
  const client = new pg.Client({
    connectionString: options.connectionString,
    application_name: options.applicationName,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    types: poolTypes(),
  });
  let markEnded: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    markEnded = resolve;
  });
  // An unheard 'error' event would end the process; a lost session is
  // reported through `ended` instead.
  client.on("error", () => markEnded());
  client.on("end", () => markEnded());
  try {
    await client.connect();
    for (const statement of LOCK_SESSION_SETTINGS) await run(client, statement);
    // Sets the session's owner marker, which every confirmation checks.
    return await openSqlLockSession(
      { query: (text, params) => run(client, text, params) },
      {
        ended,
        close: async () => {
          await endWithin(client);
          markEnded();
        },
      },
    );
  } catch (error) {
    markEnded();
    await endWithin(client);
    throw sqlErrorOf(error);
  }
}
