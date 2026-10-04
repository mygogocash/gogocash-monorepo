// The test SqlClient over PGlite 0.3.16 (PostgreSQL 17.5 in WebAssembly).
// PGlite stays a devDependency: nothing under src/ imports it.
//
// It mirrors the pg adapter's contract: int8 parses to bigint (PGlite's own
// default is a number), bytea to Uint8Array, and every failure becomes a
// SqlError carrying the SQLSTATE only, because a PGlite error also carries
// the statement's parameters.

import type { PGlite, QueryOptions, Transaction } from "@electric-sql/pglite";

import {
  sqlErrorOf,
  type SqlClient,
  type SqlParam,
  type SqlQueryable,
  type SqlRows,
} from "../../src/sql/client.ts";
import { createWriterLock, openSqlLockSession, type WriterLock } from "../../src/state/writer-lock.ts";

const INT8 = 20;

const OPTIONS: QueryOptions = {
  parsers: { [INT8]: (value: string) => BigInt(value) },
};

async function run<Row extends Record<string, unknown>>(
  target: PGlite | Transaction,
  text: string,
  params?: readonly SqlParam[],
): Promise<SqlRows<Row>> {
  try {
    const result = await target.query<Row>(
      text,
      params === undefined ? [] : [...params],
      OPTIONS,
    );
    // affectedRows counts INSERT, UPDATE and DELETE rows and is 0 for a
    // SELECT, whose count is its rows (node-postgres reports either as
    // rowCount).
    return {
      rows: result.rows,
      rowCount: Math.max(result.affectedRows ?? 0, result.rows.length),
    };
  } catch (error) {
    throw sqlErrorOf(error);
  }
}

/**
 * The bridge's writer lock over the PGlite database itself. PGlite has one
 * session, which the store shares and which outlives every lock, so the lock
 * is always granted here and close() leaves it to the session: these
 * composers run the lock's code path (the owner marker set at each open, the
 * epoch claim on sync.checkpoint, confirm, heartbeat), not contention, which
 * test/single-writer.test.ts and the pg tier cover.
 */
export function pgliteWriterLock(db: PGlite): WriterLock {
  return createWriterLock(() =>
    openSqlLockSession(pgliteSqlClient(db), {
      ended: new Promise<void>(() => undefined),
      close: async () => undefined,
    }),
  );
}

export function pgliteSqlClient(db: PGlite): SqlClient {
  return {
    query: (text, params) => run(db, text, params),
    // PGlite's transaction runs BEGIN, the callback and COMMIT, or ROLLBACK
    // and rethrows, under its own lock, so no other query interleaves.
    transaction: <T>(fn: (tx: SqlQueryable) => Promise<T>) =>
      db.transaction((tx) => fn({ query: (text, params) => run(tx, text, params) })),
  };
}
