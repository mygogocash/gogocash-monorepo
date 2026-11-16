import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { raw, sqltag as sql } from '@prisma/client/runtime/client';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  SESSION_TIME_ZONES,
  withSessionTimeZone,
} from 'src/test-support/session-time-zone';

import {
  DailyCheckinPostgresAdapter,
  type DailyCheckinPrisma,
} from './daily-checkin.postgres.adapter';
import type { NewDailyCheckin } from './daily-checkin.port';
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
  let PrismaClientCtor: new (options: { adapter: unknown }) => PrismaHandle;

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
    PrismaClientCtor = generated.PrismaClient;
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

  describe('stored instants, independent of the session time zone', () => {
    const FIXED = '2026-11-01T05:00:00.123Z';
    const FIXED_MS = Date.parse(FIXED);

    beforeEach(async () => {
      await reads.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    const newRow = (user: Types.ObjectId, dayKey: string): NewDailyCheckin => ({
      user_id: user,
      day_key: dayKey,
      cycle_id: dayKey,
      cycle_day: 1,
      streak_length: 1,
      points: 5,
      schedule_version: 'tz-v1',
      point_idempotency_key: `daily_checkin:${String(user)}:${dayKey}`,
    });

    /**
     * Runs `run` with an adapter whose connections (the Prisma client's and
     * the transaction adapter's) start in `zone`, checked with `SHOW`.
     */
    async function onZone(
      zone: string,
      run: (ctx: {
        adapter: DailyCheckinPostgresAdapter;
        transactions: PostgresTransactionAdapter;
      }) => Promise<void>,
    ): Promise<void> {
      await withSessionTimeZone(zone, async () => {
        const txPool = server.newPool(1);
        const client = new PrismaClientCtor({
          adapter: new PrismaPg(server.newPool(1) as never),
        });
        try {
          const shown = await txPool.query('SHOW TimeZone');
          expect(shown.rows).toEqual([{ TimeZone: zone }]);
          expect(await client.$queryRaw(sql`SHOW TimeZone`)).toEqual([
            { TimeZone: zone },
          ]);
          await run({
            adapter: new DailyCheckinPostgresAdapter(client, schema),
            transactions: new PostgresTransactionAdapter(txPool),
          });
        } finally {
          await client.$disconnect().catch(() => undefined);
          await txPool.end().catch(() => undefined);
        }
      });
    }

    /** Writes a row through `pg` with the instant as an explicit timestamptz literal. */
    const storeAt = (user: Types.ObjectId, dayKey: string, literal: string) =>
      reads.query(
        `INSERT INTO "${schema}".${TABLE}
           (id, user_id, day_key, cycle_id, cycle_day, streak_length, points,
            schedule_version, point_idempotency_key, created_at)
         VALUES ($1, $2, $3, $3, 1, 1, 5, 'tz-v1', $4, $5::timestamptz)`,
        [
          new Types.ObjectId().toHexString(),
          user.toHexString(),
          dayKey,
          `k:${user.toHexString()}:${dayKey}`,
          literal,
        ],
      );

    it.each(SESSION_TIME_ZONES)(
      'stores the instant the adapter stamps, whatever the session zone (%s)',
      async (zone) => {
        await onZone(zone, async ({ adapter, transactions }) => {
          const user = new Types.ObjectId();
          const before = Date.now();
          await transactions.run((tx) =>
            adapter.insert(newRow(user, '2026-11-01'), tx),
          );
          const after = Date.now();
          // Read independently of the adapter, as epoch milliseconds.
          const result = await reads.query(
            `SELECT floor(extract(epoch from created_at) * 1000)::float8 AS ms
             FROM "${schema}".${TABLE} WHERE user_id = $1`,
            [user.toHexString()],
          );
          const ms = (result.rows as Array<{ ms: number }>)[0].ms;
          expect(typeof ms).toBe('number');
          expect(ms).toBeGreaterThanOrEqual(before);
          expect(ms).toBeLessThanOrEqual(after);
          // And what the adapter reads back is the same instant.
          const [row] = await adapter.listForMember(user);
          expect(row.createdAt?.getTime()).toBe(ms);
        });
      },
    );

    it.each(SESSION_TIME_ZONES)(
      'reads an instant written through pg as an explicit timestamptz literal exactly, whatever the session zone (%s)',
      async (zone) => {
        await onZone(zone, async ({ adapter }) => {
          const user = new Types.ObjectId();
          await storeAt(user, '2026-11-01', FIXED.replace('Z', '+00'));
          // The same instant written with another offset.
          await storeAt(user, '2026-11-02', '2026-11-01 12:00:00.123+07');
          const rows = await adapter.listForMember(user);
          expect(rows.map((r) => r.createdAt?.getTime())).toEqual([
            FIXED_MS,
            FIXED_MS,
          ]);
        });
      },
    );

    it.each(SESSION_TIME_ZONES)(
      'floors a microsecond instant to the millisecond on read (%s)',
      async (zone) => {
        await onZone(zone, async ({ adapter }) => {
          const user = new Types.ObjectId();
          await storeAt(user, '2026-11-01', '2026-11-01T05:00:00.123999+00');
          const [row] = await adapter.listForMember(user);
          // KNOWN DIFFERENCE from `timestamptz` (microseconds): a JS Date has
          // milliseconds, and the driver drops the rest (floor, not round).
          expect(row.createdAt?.getTime()).toBe(FIXED_MS);
        });
      },
    );
  });

  describe('a real unique violation', () => {
    it("reaches the adapter as the driver's own error, with the constraint at meta.driverAdapterError, and is this table's duplicate", async () => {
      await reads.query(`TRUNCATE "${schema}".${TABLE}`);
      const user = new Types.ObjectId();
      const insertRow = () =>
        prisma.$executeRaw(
          sql`INSERT INTO ${raw(`"${schema}".${TABLE}`)}
                (id, user_id, day_key, cycle_id, cycle_day, streak_length,
                 points, schedule_version, point_idempotency_key)
              VALUES (${new Types.ObjectId().toHexString()}, ${user.toHexString()},
                      '2026-11-01', '2026-11-01', 1, 1, 5, 'v', ${new Types.ObjectId().toHexString()})`,
        );
      await insertRow();
      const error = await insertRow().then(
        () => undefined,
        (e: unknown) => e,
      );
      // Shape 1, not the bare `constraint` field of the second shape.
      expect(
        (
          error as {
            meta?: {
              driverAdapterError?: {
                cause?: { constraint?: { index?: string } };
              };
            };
          }
        ).meta?.driverAdapterError?.cause?.constraint?.index,
      ).toBe('uniq_daily_checkin_user_day');
      expect(uniqueViolationName(error)).toBe('uniq_daily_checkin_user_day');
    });
  });
});

describe('DailyCheckinPostgresAdapter without a server', () => {
  it('refuses a limit that is NaN or infinite as no limit, not as `LIMIT NULL` bound by Prisma', async () => {
    const statements: string[] = [];
    const client = {
      $queryRaw: (query: { strings?: readonly string[]; sql?: string }) => {
        statements.push(query.sql ?? (query.strings ?? []).join('?'));
        return Promise.resolve([]);
      },
      $executeRaw: () => Promise.resolve(0),
    } as unknown as DailyCheckinPrisma;
    const adapter = new DailyCheckinPostgresAdapter(client);
    const user = new Types.ObjectId();
    for (const limit of [NaN, Infinity, -Infinity]) {
      await adapter.findRecentForMember(user, { limit });
    }
    await adapter.findRecentForMember(user, { limit: 7 });
    expect(statements.slice(0, 3).every((s) => !/LIMIT/.test(s))).toBe(true);
    expect(statements[3]).toMatch(/LIMIT/);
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
