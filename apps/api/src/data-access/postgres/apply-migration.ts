import { readFileSync } from 'node:fs';
import path from 'node:path';

import { sql, type Kysely } from 'kysely';

/** The folder of the SQL files, next to this one. */
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Runs one SQL file in one transaction, with the tables created in `schema`
 * (the transaction's `search_path`). A statement that fails undoes the whole
 * file.
 *
 * The adapter specs use this for one known file. `migration-runner.ts`
 * applies the folder in order, records each file, and refuses a gap or a
 * file that changed after it was applied.
 */
export async function applyMigrationFile(
  db: Kysely<unknown>,
  file: string,
  schema: string,
): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error('a schema name is lowercase letters, digits and _');
  }
  const text = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
  await db.transaction().execute(async (trx) => {
    // `true` keeps the setting to this transaction.
    await sql`SELECT set_config('search_path', ${schema}, true)`.execute(trx);
    await sql.raw(text).execute(trx);
  });
}
