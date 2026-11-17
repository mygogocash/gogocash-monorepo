import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, type Dirent } from 'node:fs';
import path from 'node:path';

import type { Pool, PoolClient } from 'pg';

import {
  assertSchemaName,
  MIGRATIONS_DIR,
  runMigrationSql,
} from './apply-migration';
import { redactedDriverError } from './redacted-driver-error';

/**
 * The runner for the SQL files in `migrations/` (#6408 PR C, decided on
 * #6529): Prisma Migrate is not used, so this small runner is how a schema
 * reaches a database.
 *
 * - The files are `NNNN_<slug>.sql`, numbered 0001, 0002, ... with no gap and
 *   no repeat, and run in name order.
 * - `schema_migrations` in the target schema holds one row for each file that
 *   ran: its name, the SHA-256 of its bytes, and the time.
 * - A file whose row holds the same hash is skipped. A file whose row holds
 *   ANOTHER hash is refused: a migration that ran is never edited. The whole
 *   run is refused with it, before any file runs.
 * - A file that is not recorded runs in ONE transaction together with its own
 *   row, so a file that fails leaves neither its changes nor its row, and a
 *   row that cannot be written takes the file's changes with it.
 * - The dry run (the default) reads the record and changes nothing. It makes
 *   no table, not even the record table.
 *
 * Two runners: an apply run holds the session advisory lock
 * `MIGRATION_LOCK_KEY` from its first statement to its last, so a second one
 * waits and then finds every file recorded. The lock is for orderly waiting.
 * What makes a double run impossible is the pairing above: both runners would
 * insert the same primary key, and the loser's transaction rolls back with its
 * file. A session lock does not hold through a transaction pooler, so run this
 * against the direct (not pooled) address.
 */

/** The 8 bytes of "gcmigrat" as one bigint. No other lock in the API uses it. */
export const MIGRATION_LOCK_KEY = '7449918508075475316';

const FILE_NAME = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;

export type MigrationStatus = 'applied' | 'pending' | 'changed';

export type MigrationErrorReason =
  | 'folder'
  | 'name'
  | 'duplicate'
  | 'gap'
  | 'changed'
  | 'missing'
  | 'locked'
  | 'failed';

export interface MigrationFile {
  name: string;
  /** SHA-256 of the file's bytes, in lower case hex. */
  sha256: string;
  /** The text that runs: the same bytes the hash was taken from. */
  sql: string;
}

export interface MigrationFileReport {
  name: string;
  status: MigrationStatus;
  sha256: string;
  /** Only for `changed`: the hash the record holds. */
  recordedSha256?: string;
}

export interface MigrationReport {
  schema: string;
  mode: 'dry-run' | 'apply';
  files: MigrationFileReport[];
  /** Names recorded as applied that have no file in the folder. */
  missing: string[];
  /** Names this run applied, in the order it applied them. */
  appliedNow: string[];
  counts: {
    applied: number;
    pending: number;
    changed: number;
    missing: number;
  };
}

/**
 * A refusal or a failure of the runner. The message is fixed text and the
 * names of files: never a connection string, and never the server's own words
 * (a failed file shows its SQLSTATE only). `report` is what the run knew when
 * it stopped, for the three reasons that have one.
 */
export class MigrationRunnerError extends Error {
  readonly reason: MigrationErrorReason;
  readonly report: MigrationReport | undefined;

  constructor(
    reason: MigrationErrorReason,
    message: string,
    report?: MigrationReport,
  ) {
    super(message);
    this.name = 'MigrationRunnerError';
    this.reason = reason;
    this.report = report;
  }
}

function quoted(name: string): string {
  return JSON.stringify(name);
}

/**
 * The files of `dir` that are migrations, in name order, each read once: the
 * hash and the text come from the same bytes. Refuses a name off the pattern,
 * a gap, a repeated number, and a folder with no file, before anything else
 * happens.
 */
export function listMigrationFiles(
  dir: string = MIGRATIONS_DIR,
): MigrationFile[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new MigrationRunnerError(
      'folder',
      'the migrations folder cannot be read',
    );
  }
  // Any case of `.sql`: a file named `.SQL` is refused below, never skipped.
  const candidates = entries.filter((entry) =>
    entry.name.toLowerCase().endsWith('.sql'),
  );
  if (candidates.length === 0) {
    // An image that lost its SQL files must not read as a clean run.
    throw new MigrationRunnerError(
      'folder',
      'the migrations folder holds no .sql file',
    );
  }
  for (const entry of candidates) {
    if (!entry.isFile() || !FILE_NAME.test(entry.name)) {
      throw new MigrationRunnerError(
        'name',
        `${quoted(entry.name)} is not a migration file: the name is NNNN_slug.sql (four digits, then lower case words joined by _)`,
      );
    }
  }
  const names = candidates.map((entry) => entry.name).sort();

  let previous = 0;
  for (const name of names) {
    const number = Number(name.slice(0, 4));
    if (number === previous) {
      throw new MigrationRunnerError(
        'duplicate',
        `two migration files carry the number ${name.slice(0, 4)}`,
      );
    }
    if (number !== previous + 1) {
      throw new MigrationRunnerError(
        'gap',
        `${quoted(name)} breaks the numbering: the files run 0001, 0002, ... with no gap`,
      );
    }
    previous = number;
  }

  return names.map((name) => {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path.join(dir, name));
    } catch {
      throw new MigrationRunnerError(
        'folder',
        `${quoted(name)} cannot be read`,
      );
    }
    return {
      name,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sql: bytes.toString('utf8'),
    };
  });
}

function recordTable(schema: string): string {
  return `"${schema}".schema_migrations`;
}

/** The record, read in a transaction that cannot write. */
async function readRecord(
  client: Pick<PoolClient, 'query'>,
  schema: string,
): Promise<Map<string, string>> {
  await client.query('BEGIN READ ONLY');
  try {
    const found = await client.query(
      `SELECT to_regclass(format('%I.schema_migrations', $1::text)) IS NOT NULL AS found`,
      [schema],
    );
    if (!(found.rows[0] as { found: boolean }).found) return new Map();
    const result = await client.query(
      `SELECT name, sha256 FROM ${recordTable(schema)}`,
    );
    return new Map(
      (result.rows as Array<{ name: string; sha256: string }>).map((row) => [
        row.name,
        row.sha256,
      ]),
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
  }
}

function listed(names: readonly string[]): string {
  return names.map(quoted).join(', ');
}

/**
 * Reads the folder and the record of `schema`, and reports each file as
 * `applied`, `pending` or `changed`. With `apply: true` it also runs the
 * pending files, and refuses to run any if one has changed or a recorded file
 * is gone. A dry run (the default) never throws for those: it reports them.
 *
 * It takes ONE connection from `pool` for the whole run, so a pool of one is
 * enough. `dir` is the folder of the files; the real one by default.
 */
export async function runMigrations(
  pool: Pick<Pool, 'connect'>,
  schema: string,
  options: { apply?: boolean; dir?: string } = {},
): Promise<MigrationReport> {
  assertSchemaName(schema);
  const apply = options.apply === true;
  // Refused here, before a connection is taken and before anything runs.
  const files = listMigrationFiles(options.dir);

  const client = await pool.connect();
  let lockAttempted = false;
  let discard = false;
  try {
    if (apply) {
      lockAttempted = true;
      try {
        await client.query('SELECT pg_advisory_lock($1::bigint)', [
          MIGRATION_LOCK_KEY,
        ]);
      } catch (error) {
        // The wait for another run is a statement, so the statement timeout
        // (57014) or a lock timeout (55P03) can end it. Say so in words.
        const code = (error as { code?: unknown } | null)?.code;
        if (code === '57014' || code === '55P03') {
          throw new MigrationRunnerError(
            'locked',
            'another migration run holds the lock, and this one stopped waiting at the statement timeout: nothing was applied. Run again when the other has finished.',
          );
        }
        throw error;
      }
      await runMigrationSql(
        client,
        `CREATE TABLE IF NOT EXISTS ${recordTable(schema)} (
           name text PRIMARY KEY,
           sha256 text NOT NULL,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
        schema,
      );
    }

    const record = await readRecord(client, schema);
    const entries: MigrationFileReport[] = files.map((file) => {
      const recorded = record.get(file.name);
      if (recorded === undefined) {
        return { name: file.name, status: 'pending', sha256: file.sha256 };
      }
      if (recorded === file.sha256) {
        return { name: file.name, status: 'applied', sha256: file.sha256 };
      }
      return {
        name: file.name,
        status: 'changed',
        sha256: file.sha256,
        recordedSha256: recorded,
      };
    });
    const known = new Set(files.map((file) => file.name));
    const missing = [...record.keys()]
      .filter((name) => !known.has(name))
      .sort();
    const appliedNow: string[] = [];

    const report = (): MigrationReport => {
      const count = (status: MigrationStatus) =>
        entries.filter((entry) => entry.status === status).length;
      return {
        schema,
        mode: apply ? 'apply' : 'dry-run',
        files: entries.map((entry) => ({ ...entry })),
        missing: [...missing],
        appliedNow: [...appliedNow],
        counts: {
          applied: count('applied'),
          pending: count('pending'),
          changed: count('changed'),
          missing: missing.length,
        },
      };
    };

    if (!apply) return report();

    // Every refusal comes before the first file runs.
    const changed = entries
      .filter((entry) => entry.status === 'changed')
      .map((entry) => entry.name);
    if (changed.length > 0) {
      throw new MigrationRunnerError(
        'changed',
        `refusing to apply: ${listed(changed)} changed after it was applied (the record holds another SHA-256). Nothing was applied.`,
        report(),
      );
    }
    if (missing.length > 0) {
      throw new MigrationRunnerError(
        'missing',
        `refusing to apply: ${listed(missing)} is recorded as applied but has no file in the folder. Nothing was applied.`,
        report(),
      );
    }

    for (const [index, file] of files.entries()) {
      if (entries[index].status !== 'pending') continue;
      try {
        // The row is written in the file's own transaction.
        await runMigrationSql(client, file.sql, schema, (transaction) =>
          transaction
            .query(
              `INSERT INTO ${recordTable(schema)} (name, sha256) VALUES ($1, $2)`,
              [file.name, file.sha256],
            )
            .then(() => undefined),
        );
      } catch (error) {
        // The server's own words can hold row values: its SQLSTATE only.
        throw new MigrationRunnerError(
          'failed',
          `${quoted(file.name)} failed and was rolled back: ${redactedDriverError('the file failed', error).message}`,
          report(),
        );
      }
      entries[index].status = 'applied';
      appliedNow.push(file.name);
    }
    return report();
  } finally {
    if (lockAttempted) {
      // A lock left on a pooled connection would outlive this run: when it
      // cannot be let go of, the connection is closed instead of reused.
      try {
        const unlocked = await client.query(
          'SELECT pg_advisory_unlock($1::bigint) AS unlocked',
          [MIGRATION_LOCK_KEY],
        );
        discard = (unlocked.rows[0] as { unlocked: boolean }).unlocked !== true;
      } catch {
        discard = true;
      }
    }
    client.release(discard);
  }
}
