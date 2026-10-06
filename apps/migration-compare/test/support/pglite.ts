// The test PgConnection over PGlite 0.3.16 (PostgreSQL 17.5 in WebAssembly).
// PGlite stays a devDependency: nothing under src/ imports it.
//
// It mirrors the pg adapter's contract (src/sql/session.ts): int8 parses to
// bigint on every query (PGlite's own default is a number when it is safe),
// bytea to Uint8Array (PGlite's default), and every failure becomes a
// SqlError carrying the SQLSTATE only, because a PGlite error also carries
// the statement's parameters.
//
// PGlite has one session, so a snapshot exported on it cannot be imported by
// a second session; that path is proven only on a real postgres:18
// (test/pg/local-snapshot.pg.test.ts).

import { readFile } from "node:fs/promises";

import { PGlite, type QueryOptions } from "@electric-sql/pglite";

import {
  sqlErrorOf,
  type PgConnection,
  type SqlParam,
  type SqlQueryable,
  type SqlRows,
} from "../../src/sql/session.ts";

const INT8 = 20;

const OPTIONS: QueryOptions = {
  parsers: { [INT8]: (value: string) => BigInt(value) },
};

const SYNC_SCHEMA = new URL("./sync-schema.sql", import.meta.url);

async function run<Row extends Record<string, unknown>>(
  db: PGlite,
  text: string,
  params?: readonly SqlParam[],
): Promise<SqlRows<Row>> {
  try {
    const result = await db.query<Row>(text, params === undefined ? [] : [...params], OPTIONS);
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

/** A fresh in-memory PGlite database behind the PgConnection contract. */
export async function pgliteConnection(): Promise<PgConnection & { readonly db: PGlite }> {
  const db = await PGlite.create();
  let ended = false;
  return {
    db,
    query: (text, params) => run(db, text, params),
    async end() {
      if (ended) return;
      ended = true;
      await db.close();
    },
  };
}

/**
 * Runs test/support/sync-schema.sql, one statement per query. Statements end
 * with a semicolon at the end of a line; a chunk holding only comments is
 * skipped.
 */
export async function applySyncSchema(conn: SqlQueryable): Promise<void> {
  const sql = await readFile(SYNC_SCHEMA, "utf8");
  const statements = sql
    .split(/;[ \t]*$/m)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.replace(/--.*$/gm, "").trim() !== "");
  for (const statement of statements) await conn.query(statement);
}
