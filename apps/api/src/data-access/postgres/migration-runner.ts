import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import pg from 'pg';

/** The folder of the SQL files, next to this one. */
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * One lock for the whole run, so two callers cannot apply the same file.
 * Released before the client goes back to the pool.
 */
const LOCK_KEY = 8_408_6408;

const GAP_MESSAGE =
  'migrations must be numbered from 0001 with no gap and no duplicate';
const CHANGED_MESSAGE = 'an applied migration file has changed';
const MISSING_MESSAGE = 'an applied migration is missing from disk';
const SCHEMA_MESSAGE = 'a schema name is lowercase letters, digits and _';
const NAME_MESSAGE = 'a migration file must be named NNNN_words.sql';

const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

export interface RunMigrationsOptions {
  /** Folder of `NNNN_words.sql` files. Defaults to the folder next to this file. */
  directory?: string;
  /** Unqualified names in the files are created in this schema. */
  schema: string;
}

export interface MigrationRun {
  /** Filenames applied by this call, in order. Empty when nothing was pending. */
  applied: string[];
}

interface MigrationFile {
  version: string;
  filename: string;
  sql: string;
  checksum: string;
}

interface AppliedRow {
  version: string;
  filename: string;
  checksum: string;
}

/**
 * Applies the SQL files in order and records each one. A second call applies
 * nothing. Each file runs in its own transaction, one statement at a time:
 * a failure undoes that file and leaves the earlier files committed. Sending
 * the whole file as one simple query would hide a missing transaction,
 * because PostgreSQL already wraps one simple query in a transaction.
 */
export async function runMigrations(
  pool: pg.Pool,
  options: RunMigrationsOptions,
): Promise<MigrationRun> {
  if (!/^[a-z_][a-z0-9_]*$/.test(options.schema)) {
    throw new Error(SCHEMA_MESSAGE);
  }
  const files = loadMigrations(options.directory ?? MIGRATIONS_DIR);
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [LOCK_KEY]);
    try {
      const applied = await readApplied(client, options.schema);
      assertAppliedMatches(applied, files);
      const pending = files.slice(applied.length);
      const done: string[] = [];
      for (const file of pending) {
        await applyOne(client, options.schema, file);
        done.push(file.filename);
      }
      return { applied: done };
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1::bigint)', [LOCK_KEY])
        .catch(() => undefined);
    }
  } finally {
    client.release();
  }
}

function loadMigrations(directory: string): MigrationFile[] {
  const names = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const files: MigrationFile[] = [];
  for (const filename of names) {
    const match = FILE_NAME.exec(filename);
    if (!match) throw new Error(NAME_MESSAGE);
    const sqlText = readFileSync(path.join(directory, filename), 'utf8');
    files.push({
      version: match[1],
      filename,
      sql: sqlText,
      checksum: createHash('sha256').update(sqlText).digest('hex'),
    });
  }
  files.sort(
    (left, right) =>
      Number(left.version) - Number(right.version) ||
      left.filename.localeCompare(right.filename),
  );
  for (let index = 0; index < files.length; index += 1) {
    if (Number(files[index].version) !== index + 1) {
      throw new Error(GAP_MESSAGE);
    }
  }
  return files;
}

function assertAppliedMatches(
  applied: readonly AppliedRow[],
  files: readonly MigrationFile[],
): void {
  if (applied.length > files.length) throw new Error(MISSING_MESSAGE);
  for (let index = 0; index < applied.length; index += 1) {
    const file = files[index];
    const row = applied[index];
    if (file.version !== row.version) throw new Error(GAP_MESSAGE);
    if (file.checksum !== row.checksum) throw new Error(CHANGED_MESSAGE);
  }
}

async function readApplied(
  client: pg.PoolClient,
  schema: string,
): Promise<AppliedRow[]> {
  const found = await client.query(`SELECT to_regclass($1) AS rel`, [
    `${schema}.schema_migrations`,
  ]);
  if (found.rows[0]?.rel == null) return [];
  const rows = await client.query(
    `SELECT version, filename, checksum
       FROM ${quoteIdent(schema)}.schema_migrations
      ORDER BY version`,
  );
  return rows.rows as AppliedRow[];
}

async function applyOne(
  client: pg.PoolClient,
  schema: string,
  file: MigrationFile,
): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version text PRIMARY KEY,
         filename text NOT NULL,
         checksum text NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    for (const statement of splitSqlStatements(file.sql)) {
      await client.query(statement);
    }
    await client.query(
      `INSERT INTO schema_migrations (version, filename, checksum)
       VALUES ($1, $2, $3)`,
      [file.version, file.filename, file.checksum],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw migrationFailed(error);
  }
}

function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(SCHEMA_MESSAGE);
  return `"${name}"`;
}

/**
 * Splits on semicolons that are not inside a quote, a comment or a dollar
 * quote. Each piece is one command, so the transaction around them is what
 * rolls a failed file back.
 */
function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;
  let dollar: string | null = null;
  while (i < sql.length) {
    const ch = sql[i];
    if (dollar !== null) {
      if (sql.startsWith(dollar, i)) {
        current += dollar;
        i += dollar.length;
        dollar = null;
        continue;
      }
      current += ch;
      i += 1;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      const chunk = end === -1 ? sql.slice(i) : sql.slice(i, end + 1);
      current += chunk;
      i += chunk.length;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1)
        throw new Error('a migration has an unclosed block comment');
      const chunk = sql.slice(i, end + 2);
      current += chunk;
      i += chunk.length;
      continue;
    }
    if (ch === "'") {
      current += ch;
      i += 1;
      while (i < sql.length) {
        current += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            current += sql[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '$') {
      const match = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(i));
      if (match) {
        dollar = match[0];
        current += dollar;
        i += dollar.length;
        continue;
      }
    }
    if (ch === ';') {
      pushStatement(statements, current);
      current = '';
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  pushStatement(statements, current);
  return statements;
}

function pushStatement(statements: string[], raw: string): void {
  const statement = raw.trim();
  if (statement.length === 0) return;
  if (executableSql(statement).length === 0) return;
  statements.push(statement);
}

/** The statement with comments removed, to skip a comment-only piece. */
function executableSql(statement: string): string {
  return statement
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
}

function migrationFailed(error: unknown): Error {
  const code =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
  const sqlstate =
    code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
  return new Error(
    sqlstate === undefined
      ? 'a migration failed'
      : `a migration failed (${sqlstate})`,
  );
}
