import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import { bangkokDayKey } from 'src/utils/bangkok-day';

import { PostgresShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.postgres.adapter';
import type {
  ShopOrdersWatchRunShopWrite,
  ShopOrdersWatchRunWrite,
} from './shop-orders-watch-runs.port';
import { describeShopOrdersWatchRunsPortContract } from './shop-orders-watch-runs.port.contract';

/**
 * #6416 Part 1d: the shop-orders watch runs port on a PostgreSQL 19, running
 * the same contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the spec skips. Under
 * `GOGOCASH_TEST_PG=1` a missing server fails the file instead of skipping.
 *
 * `TZ` is not set in this file. A run under `TZ=Asia/Bangkok` and a run under
 * `TZ=UTC` are two commands. Stored instants are read back as `timestamptz`,
 * not as `timestamp` text.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[shop-orders-watch-runs postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'shop_orders_watch_runs';
const MIGRATION = '0014_shop_orders_watch_runs.sql';
const SLOW_ROWS = 20;
const SLOW_MS_PER_ROW = 200;
const SHOP_CAP = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

type Pool = ReturnType<TestPostgres['newPool']>;

const DATE_COLUMNS = [
  'ran_at',
  'baseline_start',
  'recent_start',
  'recent_end',
] as const;

function isStatementTimeout(error: unknown): boolean {
  return sqlStateOf(error) === '57014';
}

function omitNulls(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value !== null && value !== undefined) out[key] = value;
  }
  return out;
}

function shop(index: number, source = 'involve'): ShopOrdersWatchRunShopWrite {
  return {
    source,
    offer_id: 1000 + index,
    shop: `Shop ${index}`,
    verdict: 'ok',
    baseline_taps: 10,
    baseline_orders: 8,
    recent_taps: 4,
    recent_orders: 2,
    expected: 3.2,
    drop: 0.38,
    z: 1.1,
  };
}

function write(
  overrides: Partial<ShopOrdersWatchRunWrite> = {},
): ShopOrdersWatchRunWrite {
  return {
    _id: '2026-10-29',
    ran_at: new Date('2026-10-28T17:30:00.000Z'),
    mode: 'dry-run',
    status: 'dry_run',
    baseline_start: new Date('2026-10-05T17:00:00.000Z'),
    recent_start: new Date('2026-10-19T17:00:00.000Z'),
    recent_end: new Date('2026-10-26T17:00:00.000Z'),
    programmes: 1,
    judged: 1,
    flagged: 0,
    near_misses: 0,
    shops: [shop(1)],
    shops_left_out: 0,
    ...overrides,
  };
}

async function insertRow(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const known: Record<string, string> = {
    _id: 'day',
    ran_at: 'ran_at',
    mode: 'mode',
    status: 'status',
    tap_read_reason: 'tap_read_reason',
    baseline_start: 'baseline_start',
    recent_start: 'recent_start',
    recent_end: 'recent_end',
    programmes: 'programmes',
    judged: 'judged',
    flagged: 'flagged',
    near_misses: 'near_misses',
    shops: 'shops',
    shops_left_out: 'shops_left_out',
  };
  const columns: string[] = [];
  const values: unknown[] = [];
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    const column = known[key];
    if (column === undefined) {
      extra[key] = value instanceof Date ? value.toISOString() : value;
      continue;
    }
    columns.push(column);
    values.push(value instanceof Date ? value.toISOString() : value);
  }
  if (Object.keys(extra).length > 0) {
    columns.push('extra');
    values.push(extra);
  }
  const placeholders = columns.map((column, index) => {
    const value = values[index];
    if (DATE_COLUMNS.includes(column as (typeof DATE_COLUMNS)[number])) {
      return `$${index + 1}::timestamptz`;
    }
    if (column === 'shops' || column === 'extra') {
      values[index] = JSON.stringify(value);
      return `$${index + 1}::jsonb`;
    }
    return `$${index + 1}`;
  });
  await pool.query(
    `INSERT INTO "${schema}".${TABLE} (${columns.join(', ')})
     VALUES (${placeholders.join(', ')})`,
    values,
  );
}

async function storedRows(
  pool: Pool,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await pool.query(
    `SELECT day AS "_id", ran_at, mode, status, tap_read_reason,
            baseline_start, recent_start, recent_end,
            programmes, judged, flagged, near_misses,
            shops, shops_left_out, extra
     FROM "${schema}".${TABLE}
     ORDER BY id`,
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => {
    const { extra, ...rest } = row;
    const plain = omitNulls(rest);
    if (extra !== null && extra !== undefined && typeof extra === 'object') {
      Object.assign(plain, extra as Record<string, unknown>);
    }
    return plain;
  });
}

function harness(
  prisma: SpecPrismaClient,
  pool: Pool,
  schema: string,
  brokenSchema: string,
  slowSchema: string,
) {
  return {
    port: () => new PostgresShopOrdersWatchRunsAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: () => storedRows(pool, schema),
    store: (row: Record<string, unknown>) => insertRow(pool, schema, row),
    brokenPort: () =>
      new PostgresShopOrdersWatchRunsAdapter(prisma, brokenSchema),
    slowPort: () => new PostgresShopOrdersWatchRunsAdapter(prisma, slowSchema),
    msPerRow: SLOW_MS_PER_ROW,
    slowReadMs: SLOW_ROWS * SLOW_MS_PER_ROW,
    isTimeLimitError: isStatementTimeout,
  };
}

describePostgres(
  'PostgresShopOrdersWatchRunsAdapter on PostgreSQL (#6416)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let prisma: SpecPrismaClient;
    let brokenSchema: string;
    let slowSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('main');
      brokenSchema = await server.createSchema('broken');
      slowSchema = await server.createSchema('slow');
      pool = server.newPool();
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, MIGRATION, schema);
      await applyMigrationFile(pool, MIGRATION, slowSchema);
      await pool.query(`ALTER TABLE "${slowSchema}".${TABLE} RENAME TO rows`);
      await pool.query(
        `INSERT INTO "${slowSchema}".rows (day, ran_at, mode, status)
         SELECT '2098-01-' || lpad(i::text, 2, '0'), now(), 'dry-run', 'failed'
         FROM generate_series(1, ${SLOW_ROWS}) AS i`,
      );
      // OFFSET 0 keeps the outer day predicate from skipping the sleep, so a
      // missing day still costs one sleep per stored row.
      await pool.query(
        `CREATE VIEW "${slowSchema}".${TABLE} AS
         SELECT id, day, ran_at, mode, status, tap_read_reason, baseline_start,
                recent_start, recent_end, programmes, judged, flagged,
                near_misses, shops, shops_left_out, extra
         FROM (
           SELECT r.id, r.day, r.ran_at, r.mode, r.status, r.tap_read_reason,
                  r.baseline_start, r.recent_start, r.recent_end, r.programmes,
                  r.judged, r.flagged, r.near_misses, r.shops, r.shops_left_out,
                  r.extra
           FROM "${slowSchema}".rows r
           WHERE pg_sleep(${SLOW_MS_PER_ROW / 1000})::text IS NOT NULL
           OFFSET 0
         ) s`,
      );
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLE} AS
         SELECT 1 / 0 AS id,
           (1 / 0)::text AS day,
           now() AS ran_at,
           ''::text AS mode,
           ''::text AS status,
           NULL::text AS tap_read_reason,
           now() AS baseline_start,
           now() AS recent_start,
           now() AS recent_end,
           0 AS programmes,
           0 AS judged,
           0 AS flagged,
           0 AS near_misses,
           '[]'::jsonb AS shops,
           0 AS shops_left_out,
           NULL::jsonb AS extra`,
      );
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await server?.stop();
    });

    describeShopOrdersWatchRunsPortContract('PostgreSQL', () =>
      harness(prisma, pool, schema, brokenSchema, slowSchema),
    );

    it('refuses a schema name that is not lowercase letters, digits and _', () => {
      const client = {} as unknown as SpecPrismaClient;
      expect(
        () => new PostgresShopOrdersWatchRunsAdapter(client, 'a"; DROP'),
      ).toThrow(/schema name/);
    });

    it('keeps the day unique constraint', async () => {
      const result = await pool.query(
        `SELECT conname, pg_get_constraintdef(c.oid) AS definition
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = '${schema}' AND t.relname = '${TABLE}'
           AND c.contype = 'u'`,
      );
      expect(result.rows).toEqual([
        {
          conname: 'uniq_shop_orders_watch_runs_day',
          definition: 'UNIQUE (day)',
        },
      ]);
    });

    describe('missing-field and scope-widening', () => {
      const port = () => new PostgresShopOrdersWatchRunsAdapter(prisma, schema);

      beforeEach(async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      });

      async function everyStoredRow(): Promise<Array<Record<string, unknown>>> {
        return storedRows(pool, schema);
      }

      it.each(['day', 'ran_at'])(
        'refuses a row that lacks %s',
        async (column) => {
          const columns = ['day', 'ran_at', 'mode', 'status'];
          const values: Record<string, string> = {
            day: `'2026-10-29'`,
            ran_at: `'2026-10-28T17:30:00.000Z'::timestamptz`,
            mode: `'dry-run'`,
            status: `'dry_run'`,
          };
          const kept = columns.filter((name) => name !== column);
          const error = await pool
            .query(
              `INSERT INTO "${schema}".${TABLE} (${kept.join(', ')})
               VALUES (${kept.map((name) => values[name]).join(', ')})`,
            )
            .then(
              () => undefined,
              (caught: unknown) => caught,
            );
          expect(sqlStateOf(error)).toBe('23502');
          await expect(port().findDay('2026-10-29')).resolves.toBeNull();
        },
      );

      it('findDay returns the exact day, not the longer key stored first', async () => {
        const decoy = write({
          _id: '2026-10-29X',
          status: 'failed',
          shops: [shop(1, 'other-partner')],
        });
        const wanted = write({ status: 'sent', shops: [shop(2, 'involve')] });
        await port().replaceDay(decoy);
        await port().replaceDay(wanted);
        await expect(port().findDay('2026-10-29')).resolves.toEqual(
          expect.objectContaining({
            _id: '2026-10-29',
            status: 'sent',
            shops: [
              expect.objectContaining({ source: 'involve', shop: 'Shop 2' }),
            ],
          }),
        );
        await expect(port().findDay('2026-10-29X')).resolves.toEqual(
          expect.objectContaining({
            _id: '2026-10-29X',
            status: 'failed',
            shops: [expect.objectContaining({ source: 'other-partner' })],
          }),
        );
        const rows = await everyStoredRow();
        expect(rows).toHaveLength(2);
        expect(rows.map((row) => row._id)).toEqual([
          '2026-10-29X',
          '2026-10-29',
        ]);
      });

      it('findDay returns the lower-case key and not its other spelling', async () => {
        await port().replaceDay(
          write({
            _id: 'Day-Key',
            status: 'failed',
            shops: [shop(1, 'Involve')],
          }),
        );
        await port().replaceDay(
          write({
            _id: 'day-key',
            status: 'sent',
            shops: [shop(2, 'involve')],
          }),
        );
        await expect(port().findDay('day-key')).resolves.toEqual(
          expect.objectContaining({ _id: 'day-key', status: 'sent' }),
        );
        await expect(port().findDay('Day-Key')).resolves.toEqual(
          expect.objectContaining({ _id: 'Day-Key', status: 'failed' }),
        );
        await expect(port().findDay('DAY-KEY')).resolves.toBeNull();
        expect(await everyStoredRow()).toHaveLength(2);
      });

      it('replaceDay leaves the other day, the other partner and the other case', async () => {
        const otherDay = write({
          _id: '2026-10-28',
          status: 'noop',
          shops: [shop(3, 'accessTrade')],
        });
        const otherCase = write({
          _id: 'TH',
          status: 'skipped',
          shops: [shop(4, 'Involve')],
        });
        const longer = write({
          _id: '2026-10-29-extra',
          status: 'failed',
          shops: [shop(5, 'other')],
        });
        await port().replaceDay(otherDay);
        await port().replaceDay(otherCase);
        await port().replaceDay(longer);
        await port().replaceDay(write({ status: 'sent' }));
        const rows = await everyStoredRow();
        expect(rows).toHaveLength(4);
        expect(rows.find((row) => row._id === '2026-10-28')).toEqual(
          expect.objectContaining({
            status: 'noop',
            shops: [expect.objectContaining({ source: 'accessTrade' })],
          }),
        );
        expect(rows.find((row) => row._id === 'TH')).toEqual(
          expect.objectContaining({
            status: 'skipped',
            shops: [expect.objectContaining({ source: 'Involve' })],
          }),
        );
        expect(rows.find((row) => row._id === '2026-10-29-extra')).toEqual(
          expect.objectContaining({ status: 'failed' }),
        );
        expect(rows.find((row) => row._id === '2026-10-29')).toEqual(
          expect.objectContaining({ status: 'sent' }),
        );
      });

      it('deleteOlderThan leaves the cutoff day, a later day and a different case', async () => {
        await port().replaceDay(write({ _id: '2026-07-30', status: 'failed' }));
        await port().replaceDay(write({ _id: '2026-07-31', status: 'noop' }));
        await port().replaceDay(write({ _id: '2026-08-01', status: 'sent' }));
        await port().replaceDay(write({ _id: 'Day-Key', status: 'skipped' }));
        await port().deleteOlderThan('2026-07-31');
        const rows = await everyStoredRow();
        expect(rows.map((row) => row._id).sort()).toEqual([
          '2026-07-31',
          '2026-08-01',
          'Day-Key',
        ]);
        expect(rows.find((row) => row._id === '2026-07-31')).toEqual(
          expect.objectContaining({ status: 'noop' }),
        );
        expect(rows.find((row) => row._id === 'Day-Key')).toEqual(
          expect.objectContaining({ status: 'skipped' }),
        );
      });
    });

    describe('the Bangkok day, the 90-day cutoff and the shop cap', () => {
      const port = () => new PostgresShopOrdersWatchRunsAdapter(prisma, schema);
      const ranAt = new Date('2026-10-28T17:30:00.000Z');

      beforeEach(async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      });

      it('a run just before and just after 17:00Z lands on two Bangkok days', async () => {
        const before = new Date('2026-10-28T16:59:59.999Z');
        const after = new Date('2026-10-28T17:00:00.000Z');
        const beforeDay = bangkokDayKey(before);
        const afterDay = bangkokDayKey(after);
        const utcDay = after.toISOString().slice(0, 10);
        expect(beforeDay).toBe('2026-10-28');
        expect(afterDay).toBe('2026-10-29');
        expect(utcDay).toBe('2026-10-28');
        await port().replaceDay(
          write({ _id: 'utc-decoy', ran_at: after, status: 'skipped' }),
        );
        await port().replaceDay(
          write({ _id: beforeDay, ran_at: before, status: 'noop' }),
        );
        await port().replaceDay(
          write({ _id: afterDay, ran_at: after, status: 'sent' }),
        );
        await expect(port().findDay(beforeDay)).resolves.toEqual(
          expect.objectContaining({ _id: '2026-10-28', status: 'noop' }),
        );
        await expect(port().findDay(afterDay)).resolves.toEqual(
          expect.objectContaining({ _id: '2026-10-29', status: 'sent' }),
        );
        await expect(port().findDay(utcDay)).resolves.toEqual(
          expect.objectContaining({ _id: '2026-10-28', status: 'noop' }),
        );
        await expect(port().findDay('utc-decoy')).resolves.toEqual(
          expect.objectContaining({ _id: 'utc-decoy', status: 'skipped' }),
        );
        const rows = await storedRows(pool, schema);
        expect(rows).toHaveLength(3);
        expect(rows.map((row) => row._id).sort()).toEqual([
          '2026-10-28',
          '2026-10-29',
          'utc-decoy',
        ]);
      });

      it('keeps day 89 and day 90 and drops day 91', async () => {
        const day89 = bangkokDayKey(new Date(ranAt.getTime() - 89 * DAY_MS));
        const day90 = bangkokDayKey(new Date(ranAt.getTime() - 90 * DAY_MS));
        const day91 = bangkokDayKey(new Date(ranAt.getTime() - 91 * DAY_MS));
        expect([day91, day90, day89]).toEqual([
          '2026-07-30',
          '2026-07-31',
          '2026-08-01',
        ]);
        const cutoff = bangkokDayKey(new Date(ranAt.getTime() - 90 * DAY_MS));
        await port().replaceDay(write({ _id: day91, status: 'failed' }));
        await port().replaceDay(write({ _id: day90, status: 'noop' }));
        await port().replaceDay(write({ _id: day89, status: 'sent' }));
        await port().replaceDay(
          write({ _id: 'other-partner-day', status: 'skipped' }),
        );
        await port().deleteOlderThan(cutoff);
        await expect(port().findDay(day91)).resolves.toBeNull();
        await expect(port().findDay(day90)).resolves.toEqual(
          expect.objectContaining({ _id: day90, status: 'noop' }),
        );
        await expect(port().findDay(day89)).resolves.toEqual(
          expect.objectContaining({ _id: day89, status: 'sent' }),
        );
        const rows = await storedRows(pool, schema);
        expect(rows.map((row) => row._id).sort()).toEqual([
          '2026-07-31',
          '2026-08-01',
          'other-partner-day',
        ]);
        const listed = await port().listNewest();
        expect(listed.map((row) => row._id)).toEqual([
          'other-partner-day',
          '2026-08-01',
          '2026-07-31',
        ]);
      });

      it('keeps 100 shops in order and drops the 101st', async () => {
        const hundred = Array.from({ length: SHOP_CAP }, (_, index) =>
          shop(index),
        );
        const hundredAndOne = [...hundred, shop(SHOP_CAP, 'overflow')];
        await port().replaceDay(
          write({ _id: '2026-10-28', shops: hundred, shops_left_out: 0 }),
        );
        await port().replaceDay(
          write({
            _id: '2026-10-29',
            shops: hundredAndOne,
            shops_left_out: 1,
            judged: 101,
          }),
        );
        const full = await port().findDay('2026-10-28');
        const capped = await port().findDay('2026-10-29');
        const fullShops = full?.shops as ShopOrdersWatchRunShopWrite[];
        const cappedShops = capped?.shops as ShopOrdersWatchRunShopWrite[];
        expect(fullShops).toHaveLength(100);
        expect(fullShops[0]?.shop).toBe('Shop 0');
        expect(fullShops[99]?.shop).toBe('Shop 99');
        expect(cappedShops).toHaveLength(100);
        expect(cappedShops[0]?.shop).toBe('Shop 0');
        expect(cappedShops[99]?.shop).toBe('Shop 99');
        expect(cappedShops.map((row) => row.shop)).not.toContain('Shop 100');
        const rows = await storedRows(pool, schema);
        expect(rows).toHaveLength(2);
        const storedShops = rows.find((row) => row._id === '2026-10-28')?.shops;
        expect(Array.isArray(storedShops)).toBe(true);
        expect(storedShops).toHaveLength(100);
      });
    });

    describe('the last write wins at a fixed time', () => {
      const port = () => new PostgresShopOrdersWatchRunsAdapter(prisma, schema);
      const later = new Date('2026-11-02T03:04:05.006Z');
      const earlier = new Date('2026-11-01T01:02:03.004Z');

      beforeEach(async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      });

      it('an equal ran_at and an earlier ran_at both replace the day', async () => {
        const decoy = write({
          _id: '2026-11-01',
          ran_at: earlier,
          status: 'skipped',
          shops: [shop(7, 'decoy-partner')],
        });
        await port().replaceDay(
          write({ _id: '2026-11-02', ran_at: later, status: 'sent' }),
        );
        await port().replaceDay(decoy);
        await port().replaceDay(
          write({ _id: '2026-11-02', ran_at: later, status: 'dry_run' }),
        );
        await expect(port().findDay('2026-11-02')).resolves.toEqual(
          expect.objectContaining({ status: 'dry_run' }),
        );
        await port().replaceDay(
          write({
            _id: '2026-11-02',
            ran_at: earlier,
            status: 'failed',
            shops: [shop(8, 'later-loses')],
          }),
        );
        await expect(port().findDay('2026-11-02')).resolves.toEqual(
          expect.objectContaining({
            status: 'failed',
            shops: [expect.objectContaining({ source: 'later-loses' })],
          }),
        );
        const rows = await storedRows(pool, schema);
        expect(rows).toHaveLength(2);
        expect(rows.find((row) => row._id === '2026-11-01')).toEqual(
          expect.objectContaining({
            status: 'skipped',
            shops: [expect.objectContaining({ source: 'decoy-partner' })],
          }),
        );
        const won = rows.find((row) => row._id === '2026-11-02');
        expect(won?.ran_at).toEqual(earlier);
        expect(won?.status).toBe('failed');
      });
    });

    describe('distinct counts and a tap reason a later write clears', () => {
      const port = () => new PostgresShopOrdersWatchRunsAdapter(prisma, schema);
      const day = '2026-10-29';
      const counts = {
        programmes: 12,
        judged: 7,
        flagged: 3,
        near_misses: 2,
        shops_left_out: 5,
        status: 'taps_unreadable' as const,
      };

      beforeEach(async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      });

      it('reads each count and tap_read_reason back, then clears the reason', async () => {
        await port().replaceDay(
          write({ ...counts, tap_read_reason: 'timeout' }),
        );
        const stored = {
          _id: day,
          ...counts,
          tap_read_reason: 'timeout',
        };
        await expect(port().findDay(day)).resolves.toEqual(
          expect.objectContaining(stored),
        );
        const listed = await port().listNewest();
        expect(listed).toEqual([expect.objectContaining(stored)]);
        expect(listed[0]).not.toHaveProperty('shops');

        await port().replaceDay(write(counts));
        const cleared = await port().findDay(day);
        expect(cleared).toEqual(expect.objectContaining(counts));
        expect(cleared).not.toHaveProperty('tap_read_reason');
        const listedAgain = await port().listNewest();
        expect(listedAgain[0]).toEqual(expect.objectContaining(counts));
        expect(listedAgain[0]).not.toHaveProperty('tap_read_reason');
      });
    });

    describe('a read that fails does not answer empty', () => {
      it('listNewest throws when the second read rejects', async () => {
        let reads = 0;
        const tx = {
          $queryRaw: async () => {
            reads += 1;
            if (reads === 1) return [];
            throw new Error('select failed');
          },
          $executeRaw: async () => 0,
        };
        const client = {
          $transaction: async (fn: (inner: typeof tx) => Promise<unknown>) =>
            fn(tx),
          $queryRaw: async () => [],
          $executeRaw: async () => 0,
        } as unknown as SpecPrismaClient;
        const error = await new PostgresShopOrdersWatchRunsAdapter(
          client,
          'main',
        )
          .listNewest()
          .then(
            (rows) => rows,
            (caught: unknown) => caught,
          );
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('select failed');
      });

      it('findDay throws when the second read rejects', async () => {
        let reads = 0;
        const tx = {
          $queryRaw: async () => {
            reads += 1;
            if (reads === 1) return [];
            throw new Error('select failed');
          },
          $executeRaw: async () => 0,
        };
        const client = {
          $transaction: async (fn: (inner: typeof tx) => Promise<unknown>) =>
            fn(tx),
          $queryRaw: async () => [],
          $executeRaw: async () => 0,
        } as unknown as SpecPrismaClient;
        const error = await new PostgresShopOrdersWatchRunsAdapter(
          client,
          'main',
        )
          .findDay('2026-10-29')
          .then(
            (row) => row,
            (caught: unknown) => caught,
          );
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('select failed');
      });

      it('listNewest throws when the first read rejects', async () => {
        let reads = 0;
        const tx = {
          $queryRaw: async () => {
            reads += 1;
            if (reads === 1) throw new Error('set_config failed');
            return [];
          },
          $executeRaw: async () => 0,
        };
        const client = {
          $transaction: async (fn: (inner: typeof tx) => Promise<unknown>) =>
            fn(tx),
          $queryRaw: async () => [],
          $executeRaw: async () => 0,
        } as unknown as SpecPrismaClient;
        const error = await new PostgresShopOrdersWatchRunsAdapter(
          client,
          'main',
        )
          .listNewest()
          .then(
            (rows) => rows,
            (caught: unknown) => caught,
          );
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('set_config failed');
      });

      it('findDay throws when the first read rejects', async () => {
        let reads = 0;
        const tx = {
          $queryRaw: async () => {
            reads += 1;
            if (reads === 1) throw new Error('set_config failed');
            return [];
          },
          $executeRaw: async () => 0,
        };
        const client = {
          $transaction: async (fn: (inner: typeof tx) => Promise<unknown>) =>
            fn(tx),
          $queryRaw: async () => [],
          $executeRaw: async () => 0,
        } as unknown as SpecPrismaClient;
        const error = await new PostgresShopOrdersWatchRunsAdapter(
          client,
          'main',
        )
          .findDay('2026-10-29')
          .then(
            (row) => row,
            (caught: unknown) => caught,
          );
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('set_config failed');
      });
    });

    const describeZones = externalPostgresConfigured()
      ? describe.skip
      : describe;
    describeZones('with the database TimeZone Asia/Bangkok', () => {
      let zonePool: Pool;
      let zonePrisma: SpecPrismaClient;
      let database: string;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(
          `ALTER DATABASE ${database} SET TimeZone = 'Asia/Bangkok'`,
        );
        zonePool = server.newPool();
        zonePrisma = await prismaOnPool(server.newPool(2));
      });

      afterAll(async () => {
        await zonePrisma?.$disconnect().catch(() => undefined);
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      it('reads the stored instant back as the same UTC instant', async () => {
        await zonePool.query(`TRUNCATE "${schema}".${TABLE}`);
        const at = new Date('2026-10-28T17:00:00.000Z');
        const port = new PostgresShopOrdersWatchRunsAdapter(zonePrisma, schema);
        await port.replaceDay(write({ _id: '2026-10-29', ran_at: at }));
        const found = await port.findDay('2026-10-29');
        expect(found?.ran_at).toEqual(at);
        const result = await zonePool.query(
          `SELECT to_char(ran_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ran_at
           FROM "${schema}".${TABLE}
           WHERE day = '2026-10-29'`,
        );
        expect(result.rows[0]?.ran_at).toBe('2026-10-28T17:00:00.000Z');
        expect(new Date(String(result.rows[0]?.ran_at))).toEqual(at);
      });
    });
  },
);
