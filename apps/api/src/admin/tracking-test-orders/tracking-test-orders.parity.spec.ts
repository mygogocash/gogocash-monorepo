import mongoose, { Types, type Connection, type Model } from 'mongoose';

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

import { MongoTrackingTestOrdersAdapter } from './tracking-test-orders.mongo.adapter';
import { PostgresTrackingTestOrdersAdapter } from './tracking-test-orders.postgres.adapter';
import type {
  StoredTrackingTestOrder,
  TrackingTestOrderResultUpdate,
  TrackingTestOrdersPort,
} from './tracking-test-orders.port';
import {
  TrackingTestOrder,
  TrackingTestOrderSchema,
  type TrackingTestOrderDocument,
} from './schemas/tracking-test-order.schema';

/**
 * #6417 Part 4a: `TrackingTestOrdersPort` answers the same on MongoDB and on
 * PostgreSQL.
 *
 * Each scenario writes, then asserts the expected rows on BOTH stores before
 * the two answers are compared, so a pair of empty lists cannot pass a
 * scenario that stored a row. Generated ids are replayed from the same
 * ObjectId counter, reset before each store, under one frozen clock, so
 * `createdAt` and the new id match.
 *
 * A zone-less `AT TIME ZONE 'UTC'` is never read into a Date through node-pg.
 * The port reads instants with `to_char` and `new Date`.
 */

interface KnownDifference {
  id: string;
  reason: string;
  /** Whether the service can send the value that differs. */
  serviceCanSend: string;
  decision: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB. PostgreSQL text refuses it and the write throws.',
    serviceCanSend:
      'Yes. The service copies a trimmed DTO string, and trim keeps a NUL in the middle of the shop name.',
    decision:
      'None while staff type the shop name. Decide whether the port must refuse it on both stores if a caller can send one.',
  },
  {
    id: 'numeric-string-offer',
    reason:
      'Mongoose casts a numeric string offer_id to a number. The PostgreSQL adapter refuses a value that is not a finite number of at least 1.',
    serviceCanSend:
      'No. The DTO requires an integer, and the service copies that number.',
    decision: 'Keep the refusal. The HTTP path cannot send a string.',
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
  console.warn(`[tracking-test-orders parity spec] skipped: ${reason}`);
}

const TABLE = 'tracking_test_orders';
const FROZEN = new Date('2026-11-15T05:00:00.000Z');
const LATE = new Date('2026-11-20T08:00:00.000Z');
const EARLY = new Date('2026-11-01T08:00:00.000Z');
const DO_NOT_FAKE = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
] as const;

const CHANGE: TrackingTestOrderResultUpdate = {
  result: 'not_tracked',
  updatedAt: LATE,
  updatedById: 'admin-3',
  updatedByLabel: 'Ops Three',
};

type Pool = ReturnType<TestPostgres['newPool']>;

function resetObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([4, 10, 4, 10, 1]);
  objectId.index = 0;
}

function comparable(row: StoredTrackingTestOrder): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row).sort()) {
    const value = (row as unknown as Record<string, unknown>)[key];
    out[key] = value instanceof Date ? value.toISOString() : value;
  }
  return out;
}

type SeedRow = {
  _id: Types.ObjectId;
  tested_at: Date;
  platform: string;
  app_version: string;
  shop_name: string;
  result: string;
  recorded_by_id: string;
  recorded_by_label: string;
  device?: unknown;
  offer_id?: unknown;
  order_number?: unknown;
  conversion_id?: unknown;
  note?: unknown;
  result_updated_at?: unknown;
  result_updated_by_id?: unknown;
  result_updated_by_label?: unknown;
};

function seed(id: string, overrides: Partial<SeedRow> = {}): SeedRow {
  return {
    _id: new Types.ObjectId(id),
    tested_at: new Date('2026-11-12T03:00:00.000Z'),
    platform: 'android',
    app_version: '1.0.13',
    shop_name: 'Synthetic Shop',
    result: 'waiting',
    recorded_by_id: 'admin-1',
    recorded_by_label: 'Ops One',
    ...overrides,
  };
}

describeBoth(
  'TrackingTestOrdersPort parity: MongoDB and PostgreSQL (#6417)',
  () => {
    jest.setTimeout(120_000);
    const database = `parity_tracking_test_orders_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let model: Model<TrackingTestOrderDocument>;
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let prisma: SpecPrismaClient;
    let mongoPort: TrackingTestOrdersPort;
    let postgresPort: TrackingTestOrdersPort;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(mongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      model = connection.model(
        TrackingTestOrder.name,
        TrackingTestOrderSchema,
      ) as never;
      await model.createCollection();
      mongoPort = new MongoTrackingTestOrdersAdapter(model as never);

      server = await startTestPostgres();
      schema = await server.createSchema('parity');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0010_tracking_test_orders.sql', schema);
      postgresPort = new PostgresTrackingTestOrdersAdapter(prisma, schema);
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await server?.stop();
    });

    beforeEach(async () => {
      await model.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    async function counts(): Promise<[number, number]> {
      const mongo = await model.countDocuments({});
      const result = await pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM "${schema}".${TABLE}`,
      );
      return [mongo, Number(result.rows[0].n)];
    }

    async function insertBoth(
      ...rows: Array<ReturnType<typeof seed>>
    ): Promise<void> {
      if (rows.length === 0) return;
      await connection
        .collection(TABLE)
        .insertMany(rows.map((row) => ({ ...row })));
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${TABLE} (
             id, tested_at, platform, app_version, shop_name, result,
             recorded_by_id, recorded_by_label, device, offer_id,
             order_number, conversion_id, note, result_updated_at,
             result_updated_by_id, result_updated_by_label
           ) VALUES (
             $1, $2::timestamptz, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
             $13, $14::timestamptz, $15, $16
           )`,
          [
            row._id.toHexString(),
            (row.tested_at as Date).toISOString(),
            row.platform,
            row.app_version,
            row.shop_name,
            row.result,
            row.recorded_by_id,
            row.recorded_by_label,
            row.device ?? null,
            row.offer_id ?? null,
            row.order_number ?? null,
            row.conversion_id ?? null,
            row.note ?? null,
            row.result_updated_at instanceof Date
              ? row.result_updated_at.toISOString()
              : null,
            row.result_updated_by_id ?? null,
            row.result_updated_by_label ?? null,
          ],
        );
      }
    }

    async function onBoth(
      run: (port: TrackingTestOrdersPort) => Promise<void>,
    ): Promise<void> {
      jest.useFakeTimers({ now: FROZEN, doNotFake: [...DO_NOT_FAKE] });
      try {
        resetObjectIds();
        await run(mongoPort);
        resetObjectIds();
        await run(postgresPort);
      } finally {
        jest.useRealTimers();
      }
    }

    async function lists(): Promise<{
      mongo: StoredTrackingTestOrder[];
      postgres: StoredTrackingTestOrder[];
    }> {
      return {
        mongo: await mongoPort.list(50),
        postgres: await postgresPort.list(50),
      };
    }

    function expectSame(
      mongo: StoredTrackingTestOrder[],
      postgres: StoredTrackingTestOrder[],
    ): void {
      expect(postgres.map(comparable)).toEqual(mongo.map(comparable));
    }

    it('lists the differences with a reason, a service path and a decision', () => {
      expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
        'nul-character',
        'numeric-string-offer',
      ]);
      for (const difference of KNOWN_DIFFERENCES) {
        expect(difference.reason).not.toBe('');
        expect(difference.serviceCanSend).not.toBe('');
        expect(difference.decision).not.toBe('');
      }
    });

    it('an empty store has no rows on either side', async () => {
      expect(await counts()).toEqual([0, 0]);
      const { mongo, postgres } = await lists();
      expect(mongo).toEqual([]);
      expect(postgres).toEqual([]);
      expectSame(mongo, postgres);
    });

    it('record stores one row, the default result and the same id on both stores', async () => {
      const doc = {
        tested_at: new Date('2026-11-14T09:15:00.000Z'),
        platform: 'android',
        app_version: '1.0.13',
        shop_name: 'Synthetic Shopee',
        recorded_by_id: 'admin-1',
        recorded_by_label: 'Ops One',
        extra: 'dropped',
      };
      let mongoRow: StoredTrackingTestOrder | undefined;
      let postgresRow: StoredTrackingTestOrder | undefined;
      await onBoth(async (port) => {
        const row = await port.record(doc);
        if (port === mongoPort) mongoRow = row;
        else postgresRow = row;
      });
      expect(await counts()).toEqual([1, 1]);
      expect(mongoRow?._id).toMatch(/^[0-9a-f]{24}$/);
      expect(postgresRow?._id).toBe(mongoRow?._id);
      expect(mongoRow).not.toHaveProperty('extra');
      expect(postgresRow).not.toHaveProperty('extra');
      expect(comparable(postgresRow!)).toEqual(comparable(mongoRow!));
      const { mongo, postgres } = await lists();
      expect(mongo).toHaveLength(1);
      expect(postgres).toHaveLength(1);
      expect(mongo[0].result).toBe('waiting');
      expect(postgres[0].result).toBe('waiting');
      expectSame(mongo, postgres);
    });

    it('orders a tied tested_at by id descending, and keeps a lower-case shop', async () => {
      const older = new Date('2026-01-02T00:00:00.000Z');
      const tied = new Date('2026-11-12T03:00:00.000Z');
      await insertBoth(
        seed('65a100000000000000000001', {
          tested_at: older,
          shop_name: 'synthetic shop',
        }),
        seed('65a100000000000000000010', { tested_at: tied }),
        seed('65a100000000000000000011', {
          tested_at: tied,
          shop_name: 'Synthetic Shop',
        }),
      );
      expect(await counts()).toEqual([3, 3]);
      const { mongo, postgres } = await lists();
      const ids = [
        '65a100000000000000000011',
        '65a100000000000000000010',
        '65a100000000000000000001',
      ];
      expect(mongo.map((row) => row._id)).toEqual(ids);
      expect(postgres.map((row) => row._id)).toEqual(ids);
      expect(mongo[2].shop_name).toBe('synthetic shop');
      expect(postgres[2].shop_name).toBe('synthetic shop');
      expectSame(mongo, postgres);
    });

    it('updateResult writes the one id and leaves the decoy stored first', async () => {
      await insertBoth(
        seed('65a100000000000000000001', {
          tested_at: new Date('2026-01-02T00:00:00.000Z'),
          shop_name: 'synthetic shop',
          platform: 'ios',
          note: 'decoy',
        }),
        seed('65a100000000000000000010', {
          conversion_id: '123456',
          note: 'seen',
        }),
      );
      await onBoth(async (port) => {
        await port.updateResult('65a100000000000000000010', {
          ...CHANGE,
          conversionId: '777',
          note: 'a new note',
        });
      });
      expect(await counts()).toEqual([2, 2]);
      const { mongo, postgres } = await lists();
      expect(mongo.map((row) => row._id)).toEqual([
        '65a100000000000000000010',
        '65a100000000000000000001',
      ]);
      expect(mongo[1]).toMatchObject({
        shop_name: 'synthetic shop',
        note: 'decoy',
        result: 'waiting',
      });
      expect(postgres[1]).toMatchObject({
        shop_name: 'synthetic shop',
        note: 'decoy',
        result: 'waiting',
      });
      expect(mongo[0]).toMatchObject({
        result: 'not_tracked',
        conversion_id: '777',
        note: 'a new note',
      });
      expect(postgres[0]).toMatchObject({
        result: 'not_tracked',
        conversion_id: '777',
        note: 'a new note',
      });
      expectSame(mongo, postgres);
    });

    it('a null conversion id clears the link and an empty one leaves it', async () => {
      await insertBoth(
        seed('65a100000000000000000010', {
          conversion_id: '123456',
          note: 'seen',
        }),
      );
      await onBoth(async (port) => {
        await port.updateResult('65a100000000000000000010', {
          ...CHANGE,
          conversionId: null,
        });
        await port.updateResult('65a100000000000000000010', {
          ...CHANGE,
          conversionId: '',
          note: '',
        });
      });
      expect(await counts()).toEqual([1, 1]);
      const { mongo, postgres } = await lists();
      expect(mongo[0].conversion_id).toBeUndefined();
      expect(postgres[0].conversion_id).toBeUndefined();
      expect(mongo[0].note).toBe('seen');
      expect(postgres[0].note).toBe('seen');
      expectSame(mongo, postgres);
    });

    it('an equal result time and an earlier result time both replace the stored result', async () => {
      await insertBoth(
        seed('65a100000000000000000001', { shop_name: 'synthetic shop' }),
        seed('65a100000000000000000010', { result_updated_at: LATE }),
      );
      await onBoth(async (port) => {
        await port.updateResult('65a100000000000000000010', {
          ...CHANGE,
          result: 'tracked',
          updatedAt: LATE,
        });
        await port.updateResult('65a100000000000000000010', {
          ...CHANGE,
          result: 'not_tracked',
          updatedAt: LATE,
        });
        await port.updateResult('65a100000000000000000010', {
          ...CHANGE,
          result: 'waiting',
          updatedAt: EARLY,
        });
      });
      expect(await counts()).toEqual([2, 2]);
      const { mongo, postgres } = await lists();
      const target = (rows: StoredTrackingTestOrder[]) =>
        rows.find((row) => row._id === '65a100000000000000000010');
      const decoy = (rows: StoredTrackingTestOrder[]) =>
        rows.find((row) => row._id === '65a100000000000000000001');
      expect(target(mongo)).toMatchObject({
        result: 'waiting',
        result_updated_at: EARLY,
      });
      expect(target(postgres)).toMatchObject({
        result: 'waiting',
        result_updated_at: EARLY,
      });
      expect(decoy(mongo)?.shop_name).toBe('synthetic shop');
      expect(decoy(postgres)?.result).toBe('waiting');
      expectSame(mongo, postgres);
    });

    it('a refused note and a refused record store nothing new', async () => {
      await insertBoth(seed('65a100000000000000000001', { note: 'kept' }));
      const longNote = 'x'.repeat(501);
      const mongoNote = await mongoPort
        .updateResult('65a100000000000000000001', { ...CHANGE, note: longNote })
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      const postgresNote = await postgresPort
        .updateResult('65a100000000000000000001', { ...CHANGE, note: longNote })
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(mongoNote).toBeInstanceOf(Error);
      expect(postgresNote).toBeInstanceOf(Error);
      expect(String(mongoNote)).toMatch(/note/);
      expect(String(postgresNote)).toMatch(/note/);
      const missing = {
        tested_at: new Date('2026-11-14T09:15:00.000Z'),
        platform: 'android',
        app_version: '1.0.13',
        recorded_by_id: 'admin-1',
        recorded_by_label: 'Ops One',
      };
      await expect(mongoPort.record(missing)).rejects.toThrow(/shop_name/);
      await expect(postgresPort.record(missing)).rejects.toThrow(/shop_name/);
      expect(await counts()).toEqual([1, 1]);
      const { mongo, postgres } = await lists();
      expect(mongo[0].note).toBe('kept');
      expect(mongo[0].result).toBe('waiting');
      expect(postgres[0].note).toBe('kept');
      expectSame(mongo, postgres);
    });

    it('a prefix of the id does not update the neighbour', async () => {
      await insertBoth(
        seed('65a100000000000000000010'),
        seed('65a100000000000000000011', { shop_name: 'synthetic shop' }),
      );
      await onBoth(async (port) => {
        await port.updateResult('65a100000000000000000010', {
          ...CHANGE,
          result: 'tracked',
        });
      });
      expect(await counts()).toEqual([2, 2]);
      const { mongo, postgres } = await lists();
      expect(mongo.map((row) => [row._id, row.result])).toEqual([
        ['65a100000000000000000011', 'waiting'],
        ['65a100000000000000000010', 'tracked'],
      ]);
      expect(postgres.map((row) => [row._id, row.result])).toEqual([
        ['65a100000000000000000011', 'waiting'],
        ['65a100000000000000000010', 'tracked'],
      ]);
      expectSame(mongo, postgres);
    });

    describe('KNOWN_DIFFERENCES, pinned as each store behaves', () => {
      it('nul-character: MongoDB stores U+0000, PostgreSQL throws', async () => {
        const doc = {
          tested_at: new Date('2026-11-14T09:15:00.000Z'),
          platform: 'android',
          app_version: '1.0.13',
          shop_name: 'a\u0000b',
          recorded_by_id: 'admin-1',
          recorded_by_label: 'Ops One',
        };
        jest.useFakeTimers({ now: FROZEN, doNotFake: [...DO_NOT_FAKE] });
        try {
          resetObjectIds();
          const stored = await mongoPort.record(doc);
          expect(stored.shop_name).toBe('a\u0000b');
          resetObjectIds();
          const failure = await postgresPort.record(doc).then(
            () => undefined,
            (caught: unknown) => caught,
          );
          expect(failure).toBeInstanceOf(Error);
          expect(sqlStateOf(failure)).toBe('22021');
        } finally {
          jest.useRealTimers();
        }
        expect(await counts()).toEqual([1, 0]);
      });

      it('numeric-string-offer: MongoDB casts it, PostgreSQL refuses it', async () => {
        const doc = {
          tested_at: new Date('2026-11-14T09:15:00.000Z'),
          platform: 'android',
          app_version: '1.0.13',
          shop_name: 'Synthetic Shop',
          offer_id: '42',
          recorded_by_id: 'admin-1',
          recorded_by_label: 'Ops One',
        };
        jest.useFakeTimers({ now: FROZEN, doNotFake: [...DO_NOT_FAKE] });
        try {
          resetObjectIds();
          const stored = await mongoPort.record(
            doc as unknown as Record<string, unknown>,
          );
          expect(stored.offer_id).toBe(42);
          const failure = await postgresPort
            .record(doc as unknown as Record<string, unknown>)
            .then(
              () => undefined,
              (caught: unknown) => caught,
            );
          expect(failure).toBeInstanceOf(Error);
          expect(String(failure)).toMatch(/offer_id/);
        } finally {
          jest.useRealTimers();
        }
        expect(await counts()).toEqual([1, 0]);
      });
    });
  },
);
