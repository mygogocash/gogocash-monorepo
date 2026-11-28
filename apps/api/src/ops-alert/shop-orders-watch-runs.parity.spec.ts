import mongoose, { type Connection, type Model } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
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

import { MongoShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.mongo.adapter';
import { PostgresShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.postgres.adapter';
import type {
  ShopOrdersWatchRunShopWrite,
  ShopOrdersWatchRunWrite,
  ShopOrdersWatchRunsPort,
} from './shop-orders-watch-runs.port';
import {
  SHOP_ORDERS_WATCH_RUN_COLLECTION,
  ShopOrdersWatchRun,
  ShopOrdersWatchRunSchema,
} from './schemas/shop-orders-watch-run.schema';

/**
 * #6416 Part 1d: `ShopOrdersWatchRunsPort` answers the same on MongoDB and on
 * PostgreSQL.
 *
 * Each scenario writes through the port on both stores, then asserts the
 * stored count on both before it compares the reads. A scenario that stored
 * nothing cannot pass. Needs a real MongoDB (`npm run test:mongo`) and
 * PostgreSQL (`POSTGRES_TEST_BIN`). When either is missing, the file skips.
 * `TZ` is set by the command, not in this file.
 */

interface KnownDifference {
  id: string;
  reason: string;
  decision: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB. PostgreSQL jsonb refuses it and the write throws SQLSTATE 22P05.',
    decision:
      'The service writes shop names, partner ids and day keys from its own rows. It cannot send a NUL. No change while that stays true.',
  },
  {
    id: 'shop-cap',
    reason:
      'MongoDB stores every shop object `replaceDay` is given. PostgreSQL keeps the first 100 and drops the rest. The array order of those 100 is the order given.',
    decision:
      'The service slices to 100 before `replaceDay` and puts the rest in `shops_left_out`. It cannot send 101 shops. The cap is pinned here so a later caller that did would not match.',
  },
];

externalPostgresConfigured();

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

function skipReason(): string | null {
  if (!mongoUri) {
    return 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)';
  }
  const postgres = postgresTestSkipReason();
  return postgres === null ? null : `no PostgreSQL: ${postgres}`;
}

const reason = skipReason();
const describeBoth = reason === null ? describe : describe.skip;
if (reason !== null) {
  console.warn(`[shop-orders-watch-runs parity spec] skipped: ${reason}`);
}

const TABLE = 'shop_orders_watch_runs';
const DAY_MS = 24 * 60 * 60 * 1000;
const RAN_AT = new Date('2026-10-28T17:30:00.000Z');

const FIELDS = [
  '_id',
  'ran_at',
  'mode',
  'status',
  'tap_read_reason',
  'baseline_start',
  'recent_start',
  'recent_end',
  'programmes',
  'judged',
  'flagged',
  'near_misses',
  'shops',
  'shops_left_out',
] as const;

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

function run(
  overrides: Partial<ShopOrdersWatchRunWrite> = {},
): ShopOrdersWatchRunWrite {
  return {
    _id: '2026-10-29',
    ran_at: RAN_AT,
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

function canonValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonValue);
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(object).sort()) {
      if (key === '_id' || key === '__v') continue;
      copy[key] = canonValue(object[key]);
    }
    return copy;
  }
  return value;
}

function canonRow(row: Record<string, unknown> | null): unknown {
  if (row === null) return null;
  const out: Record<string, unknown> = {};
  for (const key of FIELDS) {
    if (row[key] === undefined || row[key] === null) continue;
    out[key] = key === 'shops' ? canonValue(row[key]) : canonValue(row[key]);
  }
  return out;
}

describeBoth(
  'ShopOrdersWatchRunsPort parity: MongoDB and PostgreSQL (#6416)',
  () => {
    jest.setTimeout(120_000);
    const database = `parity_shop_orders_watch_runs_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let runs: Model<ShopOrdersWatchRun>;
    let server: TestPostgres;
    let schema: string;
    let pool: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
    let mongoPort: ShopOrdersWatchRunsPort;
    let postgresPort: ShopOrdersWatchRunsPort;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(mongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      runs = connection.model(
        ShopOrdersWatchRun.name,
        ShopOrdersWatchRunSchema,
      ) as never;
      await runs.createCollection();
      await runs.createIndexes();
      mongoPort = new MongoShopOrdersWatchRunsAdapter(runs);

      server = await startTestPostgres();
      schema = await server.createSchema('parity');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0014_shop_orders_watch_runs.sql', schema);
      postgresPort = new PostgresShopOrdersWatchRunsAdapter(prisma, schema);
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await server?.stop();
    });

    beforeEach(async () => {
      await runs.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    async function counts(): Promise<{ mongo: number; postgres: number }> {
      const mongo = await connection
        .collection(SHOP_ORDERS_WATCH_RUN_COLLECTION)
        .countDocuments({});
      const result = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".${TABLE}`,
      );
      return { mongo, postgres: Number(result.rows[0]?.count) };
    }

    async function both(
      runOn: (port: ShopOrdersWatchRunsPort) => Promise<void>,
    ) {
      await runOn(mongoPort);
      await runOn(postgresPort);
    }

    async function expectStored(count: number): Promise<void> {
      const stored = await counts();
      expect(stored.mongo).toBe(count);
      expect(stored.postgres).toBe(count);
      expect(count).toBeGreaterThan(0);
    }

    async function sameDay(day: string): Promise<void> {
      const mongo = await mongoPort.findDay(day);
      const postgres = await postgresPort.findDay(day);
      expect(canonRow(postgres)).toEqual(canonRow(mongo));
    }

    it('one day is stored on both and the read matches', async () => {
      await both((port) => port.replaceDay(run()));
      await expectStored(1);
      await sameDay('2026-10-29');
      const mongoList = await mongoPort.listNewest();
      const postgresList = await postgresPort.listNewest();
      expect(postgresList.map(canonRow)).toEqual(mongoList.map(canonRow));
      for (const row of postgresList) expect(row).not.toHaveProperty('shops');
    });

    it('17:00Z splits onto two Bangkok days on both stores', async () => {
      const before = new Date('2026-10-28T16:59:59.999Z');
      const after = new Date('2026-10-28T17:00:00.000Z');
      await both(async (port) => {
        await port.replaceDay(
          run({ _id: bangkokDayKey(before), ran_at: before, status: 'noop' }),
        );
        await port.replaceDay(
          run({ _id: bangkokDayKey(after), ran_at: after, status: 'sent' }),
        );
      });
      await expectStored(2);
      expect(bangkokDayKey(before)).toBe('2026-10-28');
      expect(bangkokDayKey(after)).toBe('2026-10-29');
      await sameDay('2026-10-28');
      await sameDay('2026-10-29');
      expect(canonRow(await postgresPort.findDay('2026-10-28'))).toEqual(
        canonRow(await mongoPort.findDay('2026-10-28')),
      );
    });

    it('day 89 and day 90 stay and day 91 is gone on both stores', async () => {
      const day89 = bangkokDayKey(new Date(RAN_AT.getTime() - 89 * DAY_MS));
      const day90 = bangkokDayKey(new Date(RAN_AT.getTime() - 90 * DAY_MS));
      const day91 = bangkokDayKey(new Date(RAN_AT.getTime() - 91 * DAY_MS));
      const cutoff = bangkokDayKey(new Date(RAN_AT.getTime() - 90 * DAY_MS));
      await both(async (port) => {
        await port.replaceDay(run({ _id: day91, status: 'failed' }));
        await port.replaceDay(run({ _id: day90, status: 'noop' }));
        await port.replaceDay(run({ _id: day89, status: 'sent' }));
        await port.replaceDay(run({ _id: 'other-day', status: 'skipped' }));
        await port.deleteOlderThan(cutoff);
      });
      await expectStored(3);
      await sameDay(day90);
      await sameDay(day89);
      await sameDay('other-day');
      expect(await mongoPort.findDay(day91)).toBeNull();
      expect(await postgresPort.findDay(day91)).toBeNull();
      expect((await postgresPort.listNewest()).map(canonRow)).toEqual(
        (await mongoPort.listNewest()).map(canonRow),
      );
    });

    it('100 shops keep their order on both stores', async () => {
      const shops = Array.from({ length: 100 }, (_, index) => shop(index));
      await both((port) =>
        port.replaceDay(
          run({
            shops,
            judged: 100,
            programmes: 100,
            shops_left_out: 0,
          }),
        ),
      );
      await expectStored(1);
      await sameDay('2026-10-29');
      const stored = await postgresPort.findDay('2026-10-29');
      const shopsBack = stored?.shops as ShopOrdersWatchRunShopWrite[];
      expect(shopsBack).toHaveLength(100);
      expect(shopsBack[0]?.shop).toBe('Shop 0');
      expect(shopsBack[99]?.shop).toBe('Shop 99');
    });

    it('a longer day, another case and another partner stay after the write', async () => {
      await both(async (port) => {
        await port.replaceDay(
          run({
            _id: '2026-10-29X',
            status: 'failed',
            shops: [shop(1, 'other-partner')],
          }),
        );
        await port.replaceDay(
          run({
            _id: 'Day-Key',
            status: 'skipped',
            shops: [shop(2, 'Involve')],
          }),
        );
        await port.replaceDay(
          run({
            _id: '2026-10-28',
            status: 'noop',
            shops: [shop(3, 'accessTrade')],
          }),
        );
        await port.replaceDay(
          run({ status: 'sent', shops: [shop(4, 'involve')] }),
        );
      });
      await expectStored(4);
      for (const day of [
        '2026-10-29',
        '2026-10-29X',
        'Day-Key',
        '2026-10-28',
      ]) {
        await sameDay(day);
      }
      expect(await postgresPort.findDay('day-key')).toBeNull();
      expect(await mongoPort.findDay('day-key')).toBeNull();
      const rows = await counts();
      expect(rows).toEqual({ mongo: 4, postgres: 4 });
    });

    it('an equal ran_at and an earlier ran_at both win on both stores', async () => {
      const later = new Date('2026-11-02T03:04:05.006Z');
      const earlier = new Date('2026-11-01T01:02:03.004Z');
      await both(async (port) => {
        await port.replaceDay(
          run({ _id: '2026-11-01', ran_at: earlier, status: 'skipped' }),
        );
        await port.replaceDay(
          run({ _id: '2026-11-02', ran_at: later, status: 'sent' }),
        );
        await port.replaceDay(
          run({ _id: '2026-11-02', ran_at: later, status: 'dry_run' }),
        );
        await port.replaceDay(
          run({
            _id: '2026-11-02',
            ran_at: earlier,
            status: 'failed',
            shops: [shop(8, 'later-loses')],
          }),
        );
      });
      await expectStored(2);
      await sameDay('2026-11-01');
      await sameDay('2026-11-02');
      expect(canonRow(await postgresPort.findDay('2026-11-02'))).toEqual(
        expect.objectContaining({ status: 'failed' }),
      );
    });

    it('distinct counts and a tap reason match, and a later write clears the reason', async () => {
      const day = '2026-10-29';
      const counts = {
        programmes: 12,
        judged: 7,
        flagged: 3,
        near_misses: 2,
        shops_left_out: 5,
        status: 'taps_unreadable' as const,
      };
      const stored = {
        _id: day,
        ...counts,
        tap_read_reason: 'timeout' as const,
      };
      await both((port) =>
        port.replaceDay(run({ ...counts, tap_read_reason: 'timeout' })),
      );
      await expectStored(1);
      for (const port of [mongoPort, postgresPort]) {
        await expect(port.findDay(day)).resolves.toEqual(
          expect.objectContaining(stored),
        );
        const listed = await port.listNewest();
        expect(listed).toEqual([expect.objectContaining(stored)]);
      }
      await sameDay(day);
      expect((await postgresPort.listNewest()).map(canonRow)).toEqual(
        (await mongoPort.listNewest()).map(canonRow),
      );

      await both((port) => port.replaceDay(run(counts)));
      await expectStored(1);
      for (const port of [mongoPort, postgresPort]) {
        const found = await port.findDay(day);
        expect(found).toEqual(expect.objectContaining(counts));
        expect(found).not.toHaveProperty('tap_read_reason');
        const listed = await port.listNewest();
        expect(listed[0]).toEqual(expect.objectContaining(counts));
        expect(listed[0]).not.toHaveProperty('tap_read_reason');
      }
      await sameDay(day);
    });

    it('deleteOlderThan leaves the cutoff and a later byte, and drops C and a', async () => {
      await both(async (port) => {
        for (const day of ['C', 'a', 'b', 'e']) {
          await port.replaceDay(run({ _id: day, status: 'noop' }));
        }
        await port.deleteOlderThan('b');
      });
      for (const port of [mongoPort, postgresPort]) {
        expect(await port.findDay('C')).toBeNull();
        expect(await port.findDay('a')).toBeNull();
        expect((await port.findDay('b'))?._id).toBe('b');
        expect((await port.findDay('e'))?._id).toBe('e');
        expect((await port.listNewest()).map((row) => row._id)).toEqual([
          'e',
          'b',
        ]);
      }
      await expectStored(2);
    });

    it('listNewest orders a, B, then 2026-01-01 by bytes', async () => {
      await both(async (port) => {
        await port.replaceDay(run({ _id: 'a', status: 'noop' }));
        await port.replaceDay(run({ _id: 'B', status: 'sent' }));
        await port.replaceDay(run({ _id: '2026-01-01', status: 'failed' }));
      });
      await expectStored(3);
      const order = ['a', 'B', '2026-01-01'];
      expect((await mongoPort.listNewest()).map((row) => row._id)).toEqual(
        order,
      );
      expect((await postgresPort.listNewest()).map((row) => row._id)).toEqual(
        order,
      );
    });

    it('drops a shop key the schema does not store', async () => {
      const withExtra = {
        ...shop(1),
        not_a_column: 'drop-me',
      } as ShopOrdersWatchRunShopWrite;
      await both((port) => port.replaceDay(run({ shops: [withExtra] })));
      await expectStored(1);
      for (const port of [mongoPort, postgresPort]) {
        const found = await port.findDay('2026-10-29');
        const shops = found?.shops as Array<Record<string, unknown>>;
        expect(shops).toHaveLength(1);
        expect(shops[0]).not.toHaveProperty('not_a_column');
        expect(shops[0]?.shop).toBe('Shop 1');
        expect(shops[0]?.source).toBe('involve');
      }
      await sameDay('2026-10-29');
    });

    describe('KNOWN_DIFFERENCES, pinned as each store behaves', () => {
      it('lists the differences with a reason and a decision each', () => {
        expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
          'nul-character',
          'shop-cap',
        ]);
        for (const difference of KNOWN_DIFFERENCES) {
          expect(difference.reason).not.toBe('');
          expect(difference.decision).not.toBe('');
        }
      });

      it('nul-character: MongoDB stores U+0000 in a shop name, PostgreSQL throws', async () => {
        const withNul = run({
          shops: [{ ...shop(1), shop: 'a\u0000b' }],
        });
        await mongoPort.replaceDay(withNul);
        const stored = await mongoPort.findDay('2026-10-29');
        const shops = stored?.shops as Array<{ shop?: string }>;
        expect(shops[0]?.shop).toBe('a\u0000b');
        const failure = await postgresPort.replaceDay(withNul).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        expect(failure).toBeInstanceOf(Error);
        expect(sqlStateOf(failure)).toBe('22P05');
        await expect(postgresPort.findDay('2026-10-29')).resolves.toBeNull();
        expect(await counts()).toEqual({ mongo: 1, postgres: 0 });
      });

      it('shop-cap: MongoDB stores 101 shops and PostgreSQL stores the first 100', async () => {
        const shops = Array.from({ length: 101 }, (_, index) => shop(index));
        const doc = run({ shops, judged: 101, shops_left_out: 1 });
        await mongoPort.replaceDay(doc);
        await postgresPort.replaceDay(doc);
        const mongoShops = (await mongoPort.findDay('2026-10-29'))
          ?.shops as unknown[];
        const postgresShops = (await postgresPort.findDay('2026-10-29'))
          ?.shops as ShopOrdersWatchRunShopWrite[];
        expect(mongoShops).toHaveLength(101);
        expect(postgresShops).toHaveLength(100);
        expect(postgresShops[0]?.shop).toBe('Shop 0');
        expect(postgresShops[99]?.shop).toBe('Shop 99');
        expect(postgresShops.map((row) => row.shop)).not.toContain('Shop 100');
        expect(await counts()).toEqual({ mongo: 1, postgres: 1 });
      });
    });
  },
);
