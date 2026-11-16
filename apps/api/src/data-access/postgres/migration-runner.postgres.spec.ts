import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import pg from 'pg';
import { runMigrations } from './migration-runner';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePg = skipReason === null ? describe : describe.skip;

const GAP_MESSAGE =
  'migrations must be numbered from 0001 with no gap and no duplicate';
const CHANGED_MESSAGE = 'an applied migration file has changed';

const FIRST = `CREATE TABLE runs (
  n integer
);
INSERT INTO runs (n) VALUES (1);
`;
const SECOND = `INSERT INTO runs (n) VALUES (2);
`;

function ident(schema: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error('a schema name is lowercase letters, digits and _');
  }
  return `"${schema}"`;
}

function writeMigrations(
  directory: string,
  files: ReadonlyArray<{ name: string; sql: string }>,
): void {
  for (const file of files) {
    writeFileSync(path.join(directory, file.name), file.sql);
  }
}

describePg('migration runner on PostgreSQL 18', () => {
  let server: TestPostgres;

  beforeAll(async () => {
    server = await startTestPostgres();
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  async function using(
    label: string,
    run: (pool: pg.Pool, schema: string, directory: string) => Promise<void>,
  ): Promise<void> {
    const schema = await server.createSchema(label);
    const pool = server.newPool();
    const directory = mkdtempSync(path.join(os.tmpdir(), 'pg-migrations-'));
    try {
      await run(pool, schema, directory);
    } finally {
      await pool.end().catch(() => undefined);
      rmSync(directory, { recursive: true, force: true });
    }
  }

  async function countRuns(pool: pg.Pool, schema: string): Promise<number> {
    const result = await pool.query(
      `SELECT count(*)::int AS n FROM ${ident(schema)}.runs`,
    );
    return result.rows[0].n as number;
  }

  async function recorded(
    pool: pg.Pool,
    schema: string,
  ): Promise<
    Array<{
      version: string;
      filename: string;
      checksum: string;
      applied_at: Date;
    }>
  > {
    const result = await pool.query(
      `SELECT version, filename, checksum, applied_at
         FROM ${ident(schema)}.schema_migrations
        ORDER BY version`,
    );
    return result.rows;
  }

  it('records each migration and a second run changes nothing', async () => {
    await using('twice', async (pool, schema, directory) => {
      writeMigrations(directory, [
        { name: '0001_runs.sql', sql: FIRST },
        { name: '0002_next.sql', sql: SECOND },
      ]);
      const first = await runMigrations(pool, { directory, schema });
      expect(first.applied).toEqual(['0001_runs.sql', '0002_next.sql']);
      expect(await countRuns(pool, schema)).toBe(2);
      const rows = await recorded(pool, schema);
      expect(rows.map((row) => row.filename)).toEqual([
        '0001_runs.sql',
        '0002_next.sql',
      ]);
      expect(rows[0].version).toBe('0001');
      expect(rows[1].version).toBe('0002');
      expect(rows[0].checksum).not.toBe(rows[1].checksum);

      const second = await runMigrations(pool, { directory, schema });
      expect(second.applied).toEqual([]);
      expect(await countRuns(pool, schema)).toBe(2);
      const again = await recorded(pool, schema);
      expect(again).toHaveLength(2);
      expect(again[0].applied_at.toISOString()).toBe(
        rows[0].applied_at.toISOString(),
      );
      expect(again[1].checksum).toBe(rows[1].checksum);
    });
  }, 30_000);

  it('a failed migration leaves no half state', async () => {
    await using('half', async (pool, schema, directory) => {
      writeMigrations(directory, [
        { name: '0001_runs.sql', sql: FIRST },
        {
          name: '0002_breaks.sql',
          sql: `CREATE TABLE other (
  id integer PRIMARY KEY
);
INSERT INTO other (id) VALUES (1);
INSERT INTO no_such_table (id) VALUES (1);
`,
        },
      ]);
      await expect(runMigrations(pool, { directory, schema })).rejects.toThrow(
        /a migration failed/,
      );
      expect(await countRuns(pool, schema)).toBe(1);
      const other = await pool.query(`SELECT to_regclass($1) AS rel`, [
        `${schema}.other`,
      ]);
      expect(other.rows[0].rel).toBeNull();
      const rows = await recorded(pool, schema);
      expect(rows.map((row) => row.filename)).toEqual(['0001_runs.sql']);
    });
  }, 30_000);

  it('refuses a gap and applies nothing', async () => {
    await using('gap', async (pool, schema, directory) => {
      writeMigrations(directory, [
        { name: '0001_runs.sql', sql: FIRST },
        { name: '0003_skips.sql', sql: SECOND },
      ]);
      await expect(runMigrations(pool, { directory, schema })).rejects.toThrow(
        GAP_MESSAGE,
      );
      const tables = await pool.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = $1`,
        [schema],
      );
      expect(tables.rows).toEqual([]);
    });
  }, 30_000);

  it('refuses a changed file that was already applied', async () => {
    await using('changed', async (pool, schema, directory) => {
      writeMigrations(directory, [{ name: '0001_runs.sql', sql: FIRST }]);
      await runMigrations(pool, { directory, schema });
      writeFileSync(
        path.join(directory, '0001_runs.sql'),
        `${FIRST}-- edited after it was applied\n`,
      );
      writeFileSync(path.join(directory, '0002_next.sql'), SECOND);
      await expect(runMigrations(pool, { directory, schema })).rejects.toThrow(
        CHANGED_MESSAGE,
      );
      expect(await countRuns(pool, schema)).toBe(1);
      const rows = await recorded(pool, schema);
      expect(rows.map((row) => row.filename)).toEqual(['0001_runs.sql']);
    });
  }, 30_000);

  it('applies the shipped migrations twice without changing the database', async () => {
    const schema = await server.createSchema('shipped');
    const pool = server.newPool();
    try {
      const first = await runMigrations(pool, { schema });
      expect(first.applied).toEqual(['0001_market_app_chrome.sql']);
      const table = await pool.query(`SELECT to_regclass($1) AS rel`, [
        `${schema}.market_app_chrome`,
      ]);
      expect(table.rows[0].rel).not.toBeNull();
      const rows = await recorded(pool, schema);
      expect(rows).toHaveLength(1);
      const second = await runMigrations(pool, { schema });
      expect(second.applied).toEqual([]);
      const again = await recorded(pool, schema);
      expect(again).toHaveLength(1);
      expect(again[0].applied_at.toISOString()).toBe(
        rows[0].applied_at.toISOString(),
      );
      expect(again[0].checksum).toBe(rows[0].checksum);
    } finally {
      await pool.end().catch(() => undefined);
    }
  }, 30_000);
});
