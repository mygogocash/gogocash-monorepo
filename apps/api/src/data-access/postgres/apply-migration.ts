import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Pool, PoolClient } from 'pg';

/** The folder of the SQL files, next to this one. */
export const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** A schema name is safe to put between double quotes when this passes. */
export function assertSchemaName(schema: string): void {
  if (!SCHEMA_NAME.test(schema)) {
    throw new Error('a schema name is lowercase letters, digits and _');
  }
}

/**
 * The one rule every migration file runs by: one transaction on `client`, with
 * the tables created in `schema` (the transaction's `search_path`). A statement
 * that fails undoes the whole transaction. No BEGIN, COMMIT or ROLLBACK in a
 * migration file: `pg_current_xact_id()` is checked before and after `sql` so a
 * file that ends or replaces the runner's transaction is refused before any
 * record row is written (#6744, #6736 L1).
 *
 * `alsoInTransaction` runs after the file and before COMMIT, so what it writes
 * stands or falls with the file. The migration runner records the file there.
 */
export async function runMigrationSql(
  client: Pick<PoolClient, 'query'>,
  sql: string,
  schema: string,
  alsoInTransaction?: (client: Pick<PoolClient, 'query'>) => Promise<void>,
): Promise<void> {
  assertSchemaName(schema);
  try {
    await client.query('BEGIN');
    const startXid = await client.query<{ xid: string }>(
      'SELECT pg_current_xact_id()::text AS xid',
    );
    // `true` keeps the setting to this transaction.
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    // No parameters: the simple protocol, which takes a file of statements.
    await client.query(sql);
    const endXid = await client.query<{ xid: string | null }>(
      'SELECT pg_current_xact_id_if_assigned()::text AS xid',
    );
    const started = startXid.rows[0]?.xid;
    const ended = endXid.rows[0]?.xid;
    if (!started || ended !== started) {
      throw new Error(
        'migration file ended or replaced the runner transaction (no BEGIN, COMMIT, or ROLLBACK allowed)',
      );
    }
    await alsoInTransaction?.(client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/**
 * Runs one SQL file in one transaction on one connection of `pool`, with the
 * tables created in `schema` (the transaction's `search_path`). A statement
 * that fails undoes the whole file.
 *
 * This is all the Postgres specs need. It keeps no record of what ran and has
 * no order: `migration-runner.ts` is the runner that does, and it runs each
 * file through `runMigrationSql`.
 */
export async function applyMigrationFile(
  pool: Pick<Pool, 'connect'>,
  file: string,
  schema: string,
): Promise<void> {
  assertSchemaName(schema);
  const text = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
  const client = await pool.connect();
  try {
    await runMigrationSql(client, text, schema);
  } finally {
    client.release();
  }
}
