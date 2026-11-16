import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  DailyCheckinPostgresAdapter,
  type DailyCheckinPrisma,
  uniqueViolationName,
} from './daily-checkin.postgres.adapter';
import { describeDailyCheckinPortContract } from './daily-checkin.port.contract';

/**
 * #6602 Part 3: the daily check-in port on a PostgreSQL 18, running the same
 * contract as the MongoDB adapter, unchanged. The server is the throwaway one
 * the helper starts; without PostgreSQL 18 binaries the spec skips.
 */
const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[daily check-in postgres spec] skipped: ${skipReason}`);
}

const MIGRATION = '0002_daily_checkins.sql';
const TABLE = 'daily_checkins';
const API_DIR = path.resolve(__dirname, '../..');

/** The generated client is loaded at run time, as the base branch's specs do. */
interface PrismaHandle extends DailyCheckinPrisma {
  $disconnect(): Promise<void>;
}

/**
 * Runs one migration file in one transaction with the tables created in
 * `schema` (the transaction's `search_path`, `set_config(..., true)`).
 */
async function applyMigration(
  pool: Pool,
  file: string,
  schema: string,
): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('bad schema name');
  const text = readFileSync(
    path.join(__dirname, '../data-access/postgres/migrations', file),
    'utf8',
  );
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    await client.query(text);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

describePostgres('DailyCheckinPostgresAdapter on PostgreSQL (#6602)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let emptySchema: string;
  let pool: Pool;
  let reads: Pool;
  let migrations: Pool;
  let prisma: PrismaHandle;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    emptySchema = await server.createSchema('empty');
    pool = server.newPool(4);
    reads = server.newPool(1);
    migrations = server.newPool(1);
    // @prisma/adapter-pg types its pool from its own @types/pg (see
    // prisma-client.spec.ts), hence the cast.
    const generated = (await import(
      path.join(API_DIR, 'prisma', 'generated', 'client.ts')
    )) as {
      PrismaClient: new (options: { adapter: unknown }) => PrismaHandle;
    };
    prisma = new generated.PrismaClient({
      adapter: new PrismaPg(server.newPool(4) as never),
    });
    await applyMigration(migrations, MIGRATION, schema);
    // A view every read of which fails (division by zero) and which takes no
    // write (a view like this is not updatable).
    await reads.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS SELECT 1 / 0 AS id, ''::text AS user_id, ''::text AS day_key`,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  const port = () => new DailyCheckinPostgresAdapter(prisma, schema);

  describeDailyCheckinPortContract('PostgreSQL', () => ({
    port,
    transactions: () => new PostgresTransactionAdapter(pool),
    reset: async () => {
      await reads.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    // On PostgreSQL the storage is the migration's table. The adapter does
    // not create it, so this drops the table and runs the migration again:
    // what the case proves here is the migration's own fence and the
    // adapter's check passing. That the check fails on a missing table is
    // pinned below.
    dropStorage: async () => {
      await reads.query(`DROP TABLE "${schema}".${TABLE}`);
      await applyMigration(migrations, MIGRATION, schema);
    },
    stored: async () => {
      const result = await reads.query(
        `SELECT user_id, day_key, cycle_id, cycle_day, streak_length, points,
           schedule_version, point_idempotency_key, next_day_key
         FROM "${schema}".${TABLE} ORDER BY day_key`,
      );
      // Rows as MongoDB stores them: user_id an ObjectId, and a column with
      // no value a field that is not stored.
      return (result.rows as Array<Record<string, unknown>>).map((row) =>
        Object.fromEntries(
          Object.entries(row)
            .filter(([, value]) => value !== null)
            .map(([key, value]) => [
              key,
              key === 'user_id' ? new Types.ObjectId(String(value)) : value,
            ]),
        ),
      );
    },
    storeRaw: async (row) => {
      await reads.query(
        `INSERT INTO "${schema}".${TABLE}
           (id, user_id, day_key, cycle_id, cycle_day, streak_length, points,
            schedule_version, point_idempotency_key, next_day_key, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          new Types.ObjectId().toHexString(),
          String(row.user_id),
          row.day_key,
          row.cycle_id,
          row.cycle_day,
          row.streak_length,
          row.points,
          row.schedule_version,
          row.point_idempotency_key,
          row.next_day_key ?? null,
          row.createdAt ?? null,
        ],
      );
    },
    brokenPort: () => new DailyCheckinPostgresAdapter(prisma, brokenSchema),
    transientError: () =>
      Object.assign(new Error('planned transient failure'), { code: '40001' }),
  }));

  it('ensureStorage throws where the table does not exist, and does not create it', async () => {
    const empty = new DailyCheckinPostgresAdapter(prisma, emptySchema);
    await expect(empty.ensureStorage()).rejects.toThrow(/migration 0002/);
    const found = await reads.query(
      `SELECT to_regclass('"${emptySchema}".${TABLE}') AS t`,
    );
    expect(found.rows).toEqual([{ t: null }]);
  });

  it('keeps the unique member-and-day constraint, and day_key, cycle_id and next_day_key in the C collation', async () => {
    const constraints = await reads.query(
      `SELECT conname, pg_get_constraintdef(c.oid) AS definition
       FROM pg_constraint c
       WHERE c.conrelid = to_regclass('"${schema}".${TABLE}') AND c.contype = 'u'`,
    );
    expect(constraints.rows).toEqual([
      {
        conname: 'uniq_daily_checkin_user_day',
        definition: 'UNIQUE (user_id, day_key)',
      },
    ]);
    const collations = await reads.query(
      `SELECT a.attname, c.collname
       FROM pg_attribute a JOIN pg_collation c ON c.oid = a.attcollation
       WHERE a.attrelid = to_regclass('"${schema}".${TABLE}')
         AND a.attname IN ('day_key', 'cycle_id', 'next_day_key')
       ORDER BY a.attname`,
    );
    expect(collations.rows).toEqual([
      { attname: 'cycle_id', collname: 'C' },
      { attname: 'day_key', collname: 'C' },
      { attname: 'next_day_key', collname: 'C' },
    ]);
  });
});

describe('DailyCheckinPostgresAdapter without a server', () => {
  it('reads the constraint name from each shape a unique violation arrives in', () => {
    // A driver error converted by @prisma/adapter-pg (its source builds
    // `constraint: { index }` from the pg error's `constraint`), as Prisma
    // puts it at meta.driverAdapterError of a P2010.
    const real = Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: {
            originalCode: '23505',
            kind: 'UniqueConstraintViolation',
            constraint: { index: 'uniq_daily_checkin_user_day' },
          },
        },
      },
    });
    expect(uniqueViolationName(real)).toBe('uniq_daily_checkin_user_day');
    expect(
      uniqueViolationName(
        Object.assign(new Error('x'), {
          constraint: 'uniq_daily_checkin_user_day',
        }),
      ),
    ).toBe('uniq_daily_checkin_user_day');
    expect(
      uniqueViolationName(
        new Error(
          'a statement failed: 23505 (class 23), constraint uniq_daily_checkin_user_day',
        ),
      ),
    ).toBe('uniq_daily_checkin_user_day');
  });

  it("gives no name for an error that names none, so it is not taken as this table's duplicate", () => {
    expect(uniqueViolationName(new Error('boom'))).toBeUndefined();
    expect(uniqueViolationName(undefined)).toBeUndefined();
    expect(
      uniqueViolationName('constraint uniq_daily_checkin_user_day'),
    ).toBeUndefined();
    const fields = {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { constraint: { fields: ['user_id', 'day_key'] } },
        },
      },
    };
    expect(uniqueViolationName(fields)).toBeUndefined();
  });

  it('refuses a schema name that is not a plain lowercase identifier', () => {
    const client = {} as never;
    for (const bad of ['', 'A', 'a"b', 'a; DROP TABLE x', '1a', 'a b']) {
      expect(() => new DailyCheckinPostgresAdapter(client, bad)).toThrow(
        /schema name/,
      );
    }
    expect(
      () =>
        new DailyCheckinPostgresAdapter(client, 'app_chrome_test_ab12_main'),
    ).not.toThrow();
  });
});
