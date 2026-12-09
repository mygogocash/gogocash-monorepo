import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';

import type pg from 'pg';

import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { MIGRATIONS_DIR } from './apply-migration';
import {
  MIGRATION_LOCK_KEY,
  MigrationRunnerError,
  runMigrations,
  type MigrationReport,
} from './migration-runner';

/**
 * The migration runner on a real PostgreSQL (#6408 PR C): what it records,
 * what it refuses, and that it is safe to run twice. The rules about the
 * folder of files need no database and are in `migration-runner.spec.ts`.
 *
 * Local server only. The advisory lock and the `search_path` checks look at a
 * session more than once, and a server behind a pooler gives each statement
 * another session. Under `npm run test:pg` a skip is a failure.
 */
const skipReason = postgresTestSkipReason();
const external = skipReason === null && externalPostgresConfigured();
if (process.env.GOGOCASH_TEST_PG === '1' && (skipReason !== null || external)) {
  throw new Error(
    skipReason ??
      'this spec runs on the local server, not on POSTGRES_TEST_URL',
  );
}
const describeLocal =
  skipReason === null && !external ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[migration-runner spec] skipped: ${skipReason}`);
}

/** Read with plain fs, not with the code under test. */
const REAL_FILES = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort();
const REAL_TABLES = [
  'market_app_chrome',
  'daily_checkins',
  'points',
  'daily_checkin_first_claim_fences',
];

const tempDirs: string[] = [];

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function realBytes(name: string): Buffer {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, name));
}

function tempFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-runner-spec-'));
  tempDirs.push(dir);
  return dir;
}

/** A temp folder holding copies of real files, each optionally edited. */
function realFolder(
  names: readonly string[] = REAL_FILES,
  edit: (name: string, bytes: Buffer) => Buffer = (_name, bytes) => bytes,
): string {
  const dir = tempFolder();
  for (const name of names) {
    fs.writeFileSync(path.join(dir, name), edit(name, realBytes(name)));
  }
  return dir;
}

/** The name the next file must have: one number after the real ones. */
function nextName(slug: string): string {
  return `${String(REAL_FILES.length + 1).padStart(4, '0')}_${slug}.sql`;
}

/** One byte changed, inside the first comment line, so the SQL means the same. */
function tampered(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes);
  const index = copy.indexOf('a');
  expect(index).toBeGreaterThan(-1);
  expect(index).toBeLessThan(copy.indexOf('\n'));
  copy[index] = copy[index] ^ 0x20;
  return copy;
}

function statuses(report: MigrationReport): Record<string, string> {
  return Object.fromEntries(report.files.map((f) => [f.name, f.status]));
}

function allWith(names: readonly string[], status: string) {
  return Object.fromEntries(names.map((name) => [name, status]));
}

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describeLocal('runMigrations on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  /** Looks at the database from other connections than the runner's. */
  let inspect: pg.Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    inspect = server.newPool(3);
  });

  afterAll(async () => {
    await server?.stop();
  });

  /** A new schema and a pool of ONE connection: the runner needs no second. */
  async function fresh(label: string) {
    const schema = await server.createSchema(label);
    return { schema, pool: server.newPool(1) };
  }

  async function recorded(schema: string) {
    const result = await inspect.query(
      // The time as text to the microsecond: a Date keeps milliseconds, and
      // two small files can start in the same one.
      `SELECT name, sha256, applied_at,
              to_char(applied_at AT TIME ZONE 'UTC',
                      'YYYY-MM-DD"T"HH24:MI:SS.US') AS applied_at_us
       FROM "${schema}".schema_migrations ORDER BY name`,
    );
    return result.rows as Array<{
      name: string;
      sha256: string;
      applied_at: Date;
      applied_at_us: string;
    }>;
  }

  async function tableExists(schema: string, table: string) {
    const result = await inspect.query(
      `SELECT to_regclass(format('%I.%I', $1::text, $2::text)) IS NOT NULL AS found`,
      [schema, table],
    );
    return (result.rows[0] as { found: boolean }).found;
  }

  /** Every relation in the schema: tables, indexes, sequences. */
  async function relationCount(schema: string) {
    const result = await inspect.query(
      `SELECT count(*)::int AS n FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1`,
      [schema],
    );
    return (result.rows[0] as { n: number }).n;
  }

  /** Takes the runner's lock from ANOTHER session and gives it back at once. */
  async function lockIsFree(): Promise<boolean> {
    const client = await inspect.connect();
    try {
      const got = await client.query(
        'SELECT pg_try_advisory_lock($1::bigint) AS got',
        [MIGRATION_LOCK_KEY],
      );
      const free = (got.rows[0] as { got: boolean }).got;
      if (free) {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [
          MIGRATION_LOCK_KEY,
        ]);
      }
      return free;
    } finally {
      client.release();
    }
  }

  describe('the dry run', () => {
    it('lists every file of an empty schema as pending and creates nothing, not even the record table', async () => {
      const { schema, pool } = await fresh('dryempty');

      const report = await runMigrations(pool, schema);

      expect(report.mode).toBe('dry-run');
      expect(statuses(report)).toEqual(allWith(REAL_FILES, 'pending'));
      expect(report.counts).toEqual({
        applied: 0,
        pending: REAL_FILES.length,
        changed: 0,
        missing: 0,
      });
      expect(report.appliedNow).toEqual([]);
      expect(await tableExists(schema, 'schema_migrations')).toBe(false);
      expect(await relationCount(schema)).toBe(0);
    });

    it('changes nothing on a schema that is partly applied', async () => {
      const { schema, pool } = await fresh('drypartial');
      await runMigrations(pool, schema, {
        apply: true,
        dir: realFolder(REAL_FILES.slice(0, 2)),
      });
      const before = {
        rows: await recorded(schema),
        n: await relationCount(schema),
      };

      const report = await runMigrations(pool, schema);

      expect(statuses(report)).toEqual({
        ...allWith(REAL_FILES.slice(0, 2), 'applied'),
        ...allWith(REAL_FILES.slice(2), 'pending'),
      });
      expect(await recorded(schema)).toEqual(before.rows);
      expect(await relationCount(schema)).toBe(before.n);
    });
  });

  describe('apply', () => {
    it('applies every file of an empty schema in name order and records each with its SHA-256', async () => {
      const { schema, pool } = await fresh('applyempty');

      const report = await runMigrations(pool, schema, { apply: true });

      expect(report.mode).toBe('apply');
      expect(report.appliedNow).toEqual(REAL_FILES);
      expect(statuses(report)).toEqual(allWith(REAL_FILES, 'applied'));
      const rows = await recorded(schema);
      expect(rows.map((row) => [row.name, row.sha256])).toEqual(
        REAL_FILES.map((name) => [name, sha256(realBytes(name))]),
      );
      for (const table of REAL_TABLES) {
        expect(await tableExists(schema, table)).toBe(true);
        // The file's tables are in the schema, and the shared one is not touched.
        expect(await tableExists('public', table)).toBe(false);
      }
      // One transaction for each file: the record times only go up.
      for (let i = 1; i < rows.length; i += 1) {
        expect(rows[i].applied_at_us > rows[i - 1].applied_at_us).toBe(true);
      }
    });

    it('keeps the record in schema_migrations: name text primary key, sha256 text not null, applied_at timestamptz not null default now()', async () => {
      const { schema, pool } = await fresh('recordshape');
      await runMigrations(pool, schema, { apply: true });

      const columns = await inspect.query(
        `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'schema_migrations'
         ORDER BY ordinal_position`,
        [schema],
      );
      expect(columns.rows).toEqual([
        {
          column_name: 'name',
          data_type: 'text',
          is_nullable: 'NO',
          column_default: null,
        },
        {
          column_name: 'sha256',
          data_type: 'text',
          is_nullable: 'NO',
          column_default: null,
        },
        {
          column_name: 'applied_at',
          data_type: 'timestamp with time zone',
          is_nullable: 'NO',
          column_default: 'now()',
        },
      ]);
      const key = await inspect.query(
        `SELECT a.attname FROM pg_index i
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
         WHERE i.indisprimary
           AND i.indrelid = to_regclass(format('%I.schema_migrations', $1::text))`,
        [schema],
      );
      expect(key.rows).toEqual([{ attname: 'name' }]);
    });

    it('does nothing the second time, and the record is unchanged', async () => {
      const { schema, pool } = await fresh('twice');
      await runMigrations(pool, schema, { apply: true });
      const before = await recorded(schema);
      const relations = await relationCount(schema);

      const again = await runMigrations(pool, schema, { apply: true });

      expect(again.appliedNow).toEqual([]);
      expect(statuses(again)).toEqual(allWith(REAL_FILES, 'applied'));
      // The same rows with the same times: nothing was written again.
      expect(await recorded(schema)).toEqual(before);
      expect(await relationCount(schema)).toBe(relations);
      const dry = await runMigrations(pool, schema);
      expect(statuses(dry)).toEqual(allWith(REAL_FILES, 'applied'));
    });

    it('applies only the files that are not recorded yet', async () => {
      const { schema, pool } = await fresh('onlynew');
      await runMigrations(pool, schema, {
        apply: true,
        dir: realFolder(REAL_FILES.slice(0, 2)),
      });
      const first = await recorded(schema);

      const report = await runMigrations(pool, schema, { apply: true });

      expect(report.appliedNow).toEqual(REAL_FILES.slice(2));
      const rows = await recorded(schema);
      expect(rows.map((row) => row.name)).toEqual(REAL_FILES);
      // The two that were there keep their first record.
      expect(rows.slice(0, 2)).toEqual(first);
    });

    it('runs on one connection, so a pool of one is enough, and leaves that connection as it found it', async () => {
      const schema = await server.createSchema('oneconn');
      const pool = server.newPool(1);
      const session = async () => {
        const result = await pool.query(
          `SELECT pg_backend_pid() AS pid,
                  current_setting('search_path') AS search_path`,
        );
        return result.rows[0] as { pid: number; search_path: string };
      };
      const before = await session();

      await runMigrations(pool, schema, { apply: true });

      expect(await session()).toEqual(before);
      expect(before.search_path).not.toContain(schema);
    });

    it('applies in name order even when the directory lists the files out of order', async () => {
      const { schema, pool } = await fresh('order');
      // Each file needs the one before it, so the wrong order is a SQL error.
      const dir = tempFolder();
      fs.writeFileSync(
        path.join(dir, '0001_table.sql'),
        'CREATE TABLE t (id integer);\n',
      );
      fs.writeFileSync(
        path.join(dir, '0002_column.sql'),
        'ALTER TABLE t ADD COLUMN c integer;\n',
      );
      fs.writeFileSync(
        path.join(dir, '0003_index.sql'),
        'CREATE INDEX t_c ON t (c);\n',
      );
      const real = fs.readdirSync;
      const spy = jest
        .spyOn(fs, 'readdirSync')
        .mockImplementation(((...args: unknown[]) =>
          (
            (real as (...a: unknown[]) => unknown[])(...args) as unknown[]
          ).reverse()) as never);
      try {
        const report = await runMigrations(pool, schema, { apply: true, dir });
        expect(report.appliedNow).toEqual([
          '0001_table.sql',
          '0002_column.sql',
          '0003_index.sql',
        ]);
      } finally {
        spy.mockRestore();
      }
      const rows = await recorded(schema);
      expect(rows.map((row) => row.name)).toEqual([
        '0001_table.sql',
        '0002_column.sql',
        '0003_index.sql',
      ]);
    });
  });

  describe('a changed file', () => {
    const second = REAL_FILES[1];

    async function twoApplied(label: string) {
      const { schema, pool } = await fresh(label);
      await runMigrations(pool, schema, {
        apply: true,
        dir: realFolder(REAL_FILES.slice(0, 2)),
      });
      return { schema, pool };
    }

    it('is listed as changed with the hash that was recorded, and the files after it as pending', async () => {
      const { schema, pool } = await twoApplied('changeddry');
      const dir = realFolder(REAL_FILES, (name, bytes) =>
        name === second ? tampered(bytes) : bytes,
      );

      const report = await runMigrations(pool, schema, { dir });

      expect(statuses(report)).toEqual({
        [REAL_FILES[0]]: 'applied',
        [second]: 'changed',
        ...allWith(REAL_FILES.slice(2), 'pending'),
      });
      const changed = report.files.find((file) => file.name === second);
      expect(changed?.recordedSha256).toBe(sha256(realBytes(second)));
      expect(changed?.sha256).toBe(sha256(tampered(realBytes(second))));
      expect(report.counts.changed).toBe(1);
    });

    it('is refused by apply, and nothing after it runs', async () => {
      const { schema, pool } = await twoApplied('changedapply');
      const before = await recorded(schema);
      const relations = await relationCount(schema);
      const dir = realFolder(REAL_FILES, (name, bytes) =>
        name === second ? tampered(bytes) : bytes,
      );

      const refusal = await runMigrations(pool, schema, {
        apply: true,
        dir,
      }).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(MigrationRunnerError);
      expect(refusal).toMatchObject({ reason: 'changed' });
      expect((refusal as MigrationRunnerError).message).toContain(second);
      expect((refusal as MigrationRunnerError).report?.appliedNow).toEqual([]);
      // The files after the changed one did not run, and no row was added.
      expect(await recorded(schema)).toEqual(before);
      expect(await relationCount(schema)).toBe(relations);
      for (const table of REAL_TABLES.slice(2)) {
        expect(await tableExists(schema, table)).toBe(false);
      }
      // The refusal gave the connection back and let go of the lock.
      await expect(pool.query('SELECT 1')).resolves.toBeDefined();
      expect(await lockIsFree()).toBe(true);
    });

    it('refuses the whole run, so a pending file before the changed one does not run either', async () => {
      const { schema, pool } = await twoApplied('changedfirst');
      // The first file's record is lost by hand: it reads as pending, its
      // table is still there, and the second file has changed.
      await inspect.query(
        `DELETE FROM "${schema}".schema_migrations WHERE name = $1`,
        [REAL_FILES[0]],
      );
      const dir = realFolder(REAL_FILES, (name, bytes) =>
        name === second ? tampered(bytes) : bytes,
      );

      // Run in order, the first file would be tried first and fail on its
      // table. The refusal comes first.
      await expect(
        runMigrations(pool, schema, { apply: true, dir }),
      ).rejects.toMatchObject({ reason: 'changed' });
      expect((await recorded(schema)).map((row) => row.name)).toEqual([second]);
    });
  });

  describe('a recorded file whose file is gone', () => {
    it('is listed as missing and refused by apply', async () => {
      const { schema, pool } = await fresh('orphan');
      await runMigrations(pool, schema, { apply: true });
      const before = await recorded(schema);
      const last = REAL_FILES[REAL_FILES.length - 1];
      const dir = realFolder(REAL_FILES.slice(0, -1));

      const dry = await runMigrations(pool, schema, { dir });
      expect(dry.missing).toEqual([last]);
      expect(dry.counts.missing).toBe(1);

      await expect(
        runMigrations(pool, schema, { apply: true, dir }),
      ).rejects.toMatchObject({ reason: 'missing' });
      expect(await recorded(schema)).toEqual(before);
    });
  });

  describe('a file that fails', () => {
    it('leaves no table from it and no record row for it, and the files before it stay recorded', async () => {
      const { schema, pool } = await fresh('failing');
      const bad = nextName('bad');
      const dir = realFolder();
      // The table is made, then the file fails: the table must go with it.
      fs.writeFileSync(
        path.join(dir, bad),
        'CREATE TABLE bad_table (id integer);\nSELECT 1 / 0;\n',
      );

      const failure = await runMigrations(pool, schema, {
        apply: true,
        dir,
      }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(MigrationRunnerError);
      expect(failure).toMatchObject({ reason: 'failed' });
      const message = (failure as MigrationRunnerError).message;
      expect(message).toContain(bad);
      // The SQLSTATE for a division by zero, and never the server's sentence.
      expect(message).toContain('22012');
      expect(message).not.toContain('division by zero');
      expect(await tableExists(schema, 'bad_table')).toBe(false);
      const rows = await recorded(schema);
      expect(rows.map((row) => row.name)).toEqual(REAL_FILES);
      for (const table of REAL_TABLES) {
        expect(await tableExists(schema, table)).toBe(true);
      }
      // What the run did before it failed is in the error.
      expect((failure as MigrationRunnerError).report?.appliedNow).toEqual(
        REAL_FILES,
      );
    });

    it('is picked up again by the next run once the file is fixed', async () => {
      const { schema, pool } = await fresh('fixed');
      const late = nextName('late');
      const dir = realFolder();
      fs.writeFileSync(path.join(dir, late), 'SELECT 1 / 0;\n');
      await expect(
        runMigrations(pool, schema, { apply: true, dir }),
      ).rejects.toMatchObject({ reason: 'failed' });

      // Nothing was recorded for it, so it is not a changed file.
      fs.writeFileSync(
        path.join(dir, late),
        'CREATE TABLE late_table (id integer);\n',
      );
      const report = await runMigrations(pool, schema, { apply: true, dir });

      expect(report.appliedNow).toEqual([late]);
      expect(await tableExists(schema, 'late_table')).toBe(true);
      expect((await recorded(schema)).map((row) => row.name)).toEqual([
        ...REAL_FILES,
        late,
      ]);
    });

    it("keeps the server's own words out of its error even when the pool does not redact", async () => {
      const { schema, pool: guarded } = await fresh('rawerror');
      // The test pool redacts every error. This one hands the runner what an
      // unguarded pg pool would: the server's sentence and a row value.
      const raw = {
        connect: async () => {
          const client = await guarded.connect();
          const query = client.query.bind(client) as (
            ...args: unknown[]
          ) => Promise<unknown>;
          client.query = (async (...args: unknown[]) => {
            try {
              return await query(...args);
            } catch (error) {
              throw Object.assign(
                new Error('division by zero (leak@example.invalid)'),
                {
                  code: (error as { code?: string }).code,
                  severity: 'ERROR',
                  detail: 'Key (email)=(leak@example.invalid) is bad',
                },
              );
            }
          }) as typeof client.query;
          return client;
        },
      };
      const dir = realFolder();
      fs.writeFileSync(path.join(dir, nextName('bad')), 'SELECT 1 / 0;\n');

      const failure = await runMigrations(raw as never, schema, {
        apply: true,
        dir,
      }).catch((error: unknown) => error);

      expect(failure).toMatchObject({ reason: 'failed' });
      const message = (failure as MigrationRunnerError).message;
      expect(message).toContain('22012');
      for (const text of [message, util.inspect(failure, { depth: 10 })]) {
        expect(text).not.toContain('division by zero');
        expect(text).not.toContain('leak@example.invalid');
      }
    });

    it('is undone together with its file when only the record row cannot be written', async () => {
      const { schema, pool } = await fresh('rowfails');
      await runMigrations(pool, schema, {
        apply: true,
        dir: realFolder(REAL_FILES.slice(0, 2)),
      });
      // The record table refuses the third file's name. The file itself is
      // fine, so its table is made and then the row is refused.
      await inspect.query(
        `ALTER TABLE "${schema}".schema_migrations
         ADD CONSTRAINT refuse_third CHECK (name <> '${REAL_FILES[2]}')`,
      );
      const relations = await relationCount(schema);

      await expect(
        runMigrations(pool, schema, { apply: true }),
      ).rejects.toMatchObject({ reason: 'failed' });

      // The row and the file stand or fall together: no table without a row.
      expect(await tableExists(schema, REAL_TABLES[2])).toBe(false);
      expect(await relationCount(schema)).toBe(relations);
      expect((await recorded(schema)).map((row) => row.name)).toEqual(
        REAL_FILES.slice(0, 2),
      );
    });
  });

  describe('one runner at a time', () => {
    it('applies the files once and records exactly one row each when two runners start together', async () => {
      const schema = await server.createSchema('race');
      // The first file holds its transaction open for a second, so a second
      // runner that did not wait would start while the first is mid-file.
      const dir = realFolder(REAL_FILES, (name, bytes) =>
        name === REAL_FILES[0]
          ? Buffer.concat([Buffer.from('SELECT pg_sleep(1);\n'), bytes])
          : bytes,
      );
      const poolA = server.newPool(1);
      const poolB = server.newPool(1);

      // Both start before either is awaited.
      const runA = runMigrations(poolA, schema, { apply: true, dir });
      const runB = runMigrations(poolB, schema, { apply: true, dir });
      const [a, b] = await Promise.all([runA, runB]);

      expect([...a.appliedNow, ...b.appliedNow].sort()).toEqual(REAL_FILES);
      // The runner that waited found every file recorded and applied nothing.
      expect(Math.min(a.appliedNow.length, b.appliedNow.length)).toBe(0);
      expect((await recorded(schema)).map((row) => row.name)).toEqual(
        REAL_FILES,
      );
    });

    it('waits while another session holds the lock, and applies once it is let go', async () => {
      const { schema, pool } = await fresh('waits');
      const holder = await inspect.connect();
      await holder.query('SELECT pg_advisory_lock($1::bigint)', [
        MIGRATION_LOCK_KEY,
      ]);
      let finished = false;
      const run = runMigrations(pool, schema, { apply: true }).then(
        (report) => {
          finished = true;
          return report;
        },
      );
      try {
        // A runner that ignored the lock would have made the record table, or
        // finished, within a moment. Give it a second and a half.
        for (let waited = 0; waited < 1500 && !finished; waited += 50) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          if ((await relationCount(schema)) > 0) break;
        }
        expect(finished).toBe(false);
        expect(await relationCount(schema)).toBe(0);
      } finally {
        await holder.query('SELECT pg_advisory_unlock($1::bigint)', [
          MIGRATION_LOCK_KEY,
        ]);
        holder.release();
      }

      const report = await run;
      expect(report.appliedNow).toEqual(REAL_FILES);
    });

    it('lets go of the lock when it ends, after a run that applied files and after one that failed', async () => {
      const { schema, pool } = await fresh('unlock');
      await runMigrations(pool, schema, { apply: true });
      expect(await lockIsFree()).toBe(true);

      const failing = await fresh('unlockfail');
      const dir = realFolder();
      fs.writeFileSync(path.join(dir, nextName('bad')), 'SELECT 1 / 0;\n');
      await expect(
        runMigrations(failing.pool, failing.schema, { apply: true, dir }),
      ).rejects.toMatchObject({ reason: 'failed' });
      expect(await lockIsFree()).toBe(true);
    });

    it('ends its wait at the statement timeout with a clear refusal, applies nothing and leaves no lock of its own', async () => {
      const { schema, pool } = await fresh('locked');
      // The one connection of this pool has a short statement timeout, as the
      // app's pool does (15 seconds) and the lock wait is a statement.
      await pool.query('SET statement_timeout = 300');
      const holder = await inspect.connect();
      await holder.query('SELECT pg_advisory_lock($1::bigint)', [
        MIGRATION_LOCK_KEY,
      ]);
      try {
        const refusal = await runMigrations(pool, schema, {
          apply: true,
        }).catch((error: unknown) => error);

        expect(refusal).toBeInstanceOf(MigrationRunnerError);
        expect(refusal).toMatchObject({ reason: 'locked' });
        expect((refusal as MigrationRunnerError).message).toContain(
          'another migration run holds the lock',
        );
      } finally {
        await holder.query('SELECT pg_advisory_unlock($1::bigint)', [
          MIGRATION_LOCK_KEY,
        ]);
        holder.release();
      }
      expect(await relationCount(schema)).toBe(0);
      expect(await lockIsFree()).toBe(true);
    });

    it('takes no lock for a dry run', async () => {
      const { schema, pool } = await fresh('drynolock');
      const holder = await inspect.connect();
      await holder.query('SELECT pg_advisory_lock($1::bigint)', [
        MIGRATION_LOCK_KEY,
      ]);
      try {
        const report = await runMigrations(pool, schema);
        expect(statuses(report)).toEqual(allWith(REAL_FILES, 'pending'));
      } finally {
        await holder.query('SELECT pg_advisory_unlock($1::bigint)', [
          MIGRATION_LOCK_KEY,
        ]);
        holder.release();
      }
    });
  });

  describe('#6736 L1 & L2 guards', () => {
    it('refuses a migration file that issues COMMIT or ROLLBACK before recording it', async () => {
      for (const [label, badSql] of [
        ['xactcommit', 'CREATE TABLE sneaky_commit (id int); COMMIT;'],
        ['xactrollback', 'CREATE TABLE sneaky_rollback (id int); ROLLBACK;'],
      ] as const) {
        const dir = tempFolder();
        fs.writeFileSync(path.join(dir, '0001_bad.sql'), badSql);
        const { schema, pool } = await fresh(label);
        await expect(
          runMigrations(pool, schema, { apply: true, dir }),
        ).rejects.toMatchObject({ reason: 'failed' });
        const dry = await runMigrations(pool, schema, { dir });
        expect(dry.counts.applied).toBe(0);
        expect(dry.counts.pending).toBe(1);
      }
    });

    it('refuses missing before any pending file runs in the same apply', async () => {
      const dir = tempFolder();
      fs.writeFileSync(
        path.join(dir, '0001_first.sql'),
        'CREATE TABLE first_t (id int);',
      );
      fs.writeFileSync(
        path.join(dir, '0002_second.sql'),
        'CREATE TABLE second_t (id int);',
      );
      const { schema, pool } = await fresh('missingbefore');
      await runMigrations(pool, schema, { apply: true, dir });
      fs.rmSync(path.join(dir, '0002_second.sql'));
      fs.writeFileSync(
        path.join(dir, '0002_pending.sql'),
        'CREATE TABLE should_not_exist (id int);',
      );
      await expect(
        runMigrations(pool, schema, { apply: true, dir }),
      ).rejects.toMatchObject({ reason: 'missing' });
      const tableCheck = await inspect.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'should_not_exist'`,
        [schema],
      );
      expect(tableCheck.rows[0]?.count).toBe('0');
    });

    it('discards the pooled connection (release(true)) when pg_advisory_unlock fails', async () => {
      const dir = tempFolder();
      fs.writeFileSync(
        path.join(dir, '0001_ok.sql'),
        'CREATE TABLE ok_t (id int);',
      );
      const { schema, pool } = await fresh('unlockdiscard');
      const realConnect = pool.connect.bind(pool);
      const releaseCalls: boolean[] = [];
      const wrappedPool = {
        async connect() {
          const client = await realConnect();
          const origQuery = client.query.bind(client);
          const origRelease = client.release.bind(client);
          const patched = Object.create(client) as typeof client;
          patched.query = ((sql: unknown, params?: unknown) => {
            if (typeof sql === 'string' && sql.includes('pg_advisory_unlock')) {
              return Promise.reject(new Error('unlock failed'));
            }
            return origQuery(sql as never, params as never);
          }) as typeof client.query;
          patched.release = ((err?: boolean | Error) => {
            releaseCalls.push(Boolean(err));
            origRelease(true);
          }) as typeof client.release;
          return patched;
        },
      };
      await runMigrations(wrappedPool, schema, { apply: true, dir });
      expect(releaseCalls).toEqual([true]);
    });
  });
});
