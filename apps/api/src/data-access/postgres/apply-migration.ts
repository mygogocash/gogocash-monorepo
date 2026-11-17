import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Pool } from 'pg';

/** The folder of the SQL files, next to this one. */
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Runs one SQL file in one transaction on one connection of `pool`, with the
 * tables created in `schema` (the transaction's `search_path`). A statement
 * that fails undoes the whole file.
 *
 * This is all the Postgres specs need. It is not a migration framework: it
 * keeps no record of what ran and has no order. That is another ticket.
 */
export async function applyMigrationFile(
  pool: Pick<Pool, 'connect'>,
  file: string,
  schema: string,
): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error('a schema name is lowercase letters, digits and _');
  }
  const text = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // `true` keeps the setting to this transaction.
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    // No parameters: the simple protocol, which takes a file of statements.
    await client.query(text);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
