import mongoose, { type Connection, type Model } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import type { EmailCountQuery } from 'src/notification/notification-delivery.port';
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

import { PostgresAlertLedgerAdapter } from './alert-ledger.postgres.adapter';
import { AlertLedgerPort, type AlertLedgerClaim } from './alert-ledger.port';
import { MongoAlertLedgerAdapter } from './alert-ledger.mongo.adapter';
import { MongoOpsAlertDeliveryAdapter } from './ops-alert-delivery.mongo.adapter';
import { PostgresOpsAlertDeliveryAdapter } from './ops-alert-delivery.postgres.adapter';
import { OpsAlertDeliveryPort } from './ops-alert-delivery.port';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from './schemas/ops-alert-delivery.schema';

/**
 * #6416 Part 1a: `OpsAlertDeliveryPort` and `AlertLedgerPort` answer the same
 * on MongoDB and on PostgreSQL. Each scenario writes, then asserts the stored
 * rows on both stores, then compares the port answers. An empty answer is
 * allowed only after both stores have the count the scenario names.
 *
 * Needs a loopback MongoDB (`npm run test:mongo`) and PostgreSQL
 * (`POSTGRES_TEST_BIN`). When either is missing the file skips. Plain
 * `npx jest` skips it for lack of MongoDB, which is what CI does.
 */

interface KnownDifference {
  id: string;
  reason: string;
  serviceCanSend: boolean;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'mongo-store-fields',
    reason:
      'MongoDB returns each ledger row with its own `_id` (ObjectId) and `__v` (number). PostgreSQL returns neither.',
    serviceCanSend: false,
  },
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB. PostgreSQL text refuses it and the write throws (SQLSTATE 22021).',
    serviceCanSend: false,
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
  console.warn(`[ops-alert-delivery parity spec] skipped: ${reason}`);
}

const TABLE = 'ops_alert_deliveries';
const COLLECTION = 'opsalertdeliveries';
const FIXED = new Date('2026-11-16T05:00:00.000Z');
const EARLIER = new Date('2026-11-16T04:00:00.000Z');
const MIDNIGHT = new Date('2026-11-15T17:00:00.000Z');
const BEFORE_MIDNIGHT = new Date('2026-11-15T16:59:59.999Z');
const NEXT_MIDNIGHT = new Date('2026-11-16T17:00:00.000Z');
const OPTIONS = { maxTimeMS: 10_000 };

const CLAIM: AlertLedgerClaim = {
  event_key: 'ops.withdrawal.sla_due',
  recipient: 'ops@example.test',
  channel: 'email',
  idempotency_key: 'ops.withdrawal.sla_due:email:occ-1',
};

const UTC_TEXT = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

type Pool = ReturnType<TestPostgres['newPool']>;

function describeValue(value: unknown): unknown {
  if (value instanceof Date) {
    return { type: 'Date', ms: value.getTime(), iso: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(describeValue);
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, describeValue(object[key])]),
    );
  }
  return value;
}

function withoutMongoStoreFields(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const { _id, __v, ...rest } = row;
  expect(_id).toBeInstanceOf(mongoose.Types.ObjectId);
  expect(typeof __v).toBe('number');
  return rest;
}

describeBoth(
  'ops alert delivery parity: MongoDB and PostgreSQL (#6416)',
  () => {
    jest.setTimeout(120_000);
    const database = `parity_ops_alert_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let alerts: Model<OpsAlertDelivery>;
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let prisma: SpecPrismaClient;
    let mongoLedger: AlertLedgerPort;
    let postgresLedger: AlertLedgerPort;
    let mongoDelivery: OpsAlertDeliveryPort;
    let postgresDelivery: OpsAlertDeliveryPort;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(mongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      alerts = connection.model(
        OpsAlertDelivery.name,
        OpsAlertDeliverySchema,
      ) as never;
      await alerts.createCollection();
      await alerts.createIndexes();
      mongoLedger = new MongoAlertLedgerAdapter(alerts);
      mongoDelivery = new MongoOpsAlertDeliveryAdapter(alerts);

      server = await startTestPostgres();
      schema = await server.createSchema('parity');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0011_ops_alert_deliveries.sql', schema);
      postgresLedger = new PostgresAlertLedgerAdapter(prisma, schema);
      postgresDelivery = new PostgresOpsAlertDeliveryAdapter(prisma, schema);
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await server?.stop();
    });

    beforeEach(async () => {
      jest.useFakeTimers({
        now: FIXED,
        doNotFake: [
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
        ],
      });
      await alerts.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function mongoStored(): Promise<Array<Record<string, unknown>>> {
      const docs = await connection
        .collection(COLLECTION)
        .find({})
        .sort({ _id: 1 })
        .toArray();
      return docs.map((doc) =>
        withoutMongoStoreFields(doc as Record<string, unknown>),
      );
    }

    async function postgresStored(): Promise<Array<Record<string, unknown>>> {
      const result = await pool.query(
        `SELECT event_key, recipient, channel, idempotency_key, status,
                provider_message_id,
                ${UTC_TEXT('sent_at')} AS sent_at,
                provider_error_kind, batch_size, provider_outcome,
                ${UTC_TEXT('created_at')} AS created_at,
                ${UTC_TEXT('updated_at')} AS updated_at
         FROM "${schema}".${TABLE}
         ORDER BY id`,
      );
      return (result.rows as Array<Record<string, unknown>>).map((row) => {
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row)) {
          if (value === null || value === undefined) continue;
          if (key === 'created_at') out.createdAt = new Date(String(value));
          else if (key === 'updated_at')
            out.updatedAt = new Date(String(value));
          else if (key === 'sent_at') out.sent_at = new Date(String(value));
          else if (key === 'batch_size') out.batch_size = Number(value);
          else out[key] = value;
        }
        return out;
      });
    }

    async function bothStored(): Promise<{
      mongo: Array<Record<string, unknown>>;
      postgres: Array<Record<string, unknown>>;
    }> {
      return { mongo: await mongoStored(), postgres: await postgresStored() };
    }

    function expectSameRows(
      mongo: Array<Record<string, unknown>>,
      postgres: Array<Record<string, unknown>>,
      count: number,
    ): void {
      expect(mongo).toHaveLength(count);
      expect(postgres).toHaveLength(count);
      expect(describeValue(postgres)).toEqual(describeValue(mongo));
    }

    const countsQuery = (
      over: Partial<EmailCountQuery> = {},
    ): EmailCountQuery => ({
      keys: ['ops.withdrawal.sla_due', 'ops.withdrawal.paid'],
      channels: ['email'],
      from: MIDNIGHT,
      to: NEXT_MIDNIGHT,
      ...over,
    });

    async function seedCountRow(
      eventKey: string,
      createdAt: Date,
      channel = 'email',
    ): Promise<void> {
      const row = {
        event_key: eventKey,
        recipient: 'ops@example.test',
        channel,
        idempotency_key: `${eventKey}:${channel}:${createdAt.toISOString()}`,
        status: 'claimed',
        createdAt,
        updatedAt: createdAt,
      };
      await connection.collection(COLLECTION).insertOne({ ...row, __v: 0 });
      await pool.query(
        `INSERT INTO "${schema}".${TABLE} (
           event_key, recipient, channel, idempotency_key, status,
           created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          row.event_key,
          row.recipient,
          row.channel,
          row.idempotency_key,
          row.status,
          createdAt.toISOString(),
          createdAt.toISOString(),
        ],
      );
    }

    it('lists the known differences, each with whether the service can send it', () => {
      expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
        'mongo-store-fields',
        'nul-character',
      ]);
      for (const difference of KNOWN_DIFFERENCES) {
        expect(difference.reason).not.toBe('');
        expect(difference.serviceCanSend).toBe(false);
      }
    });

    it('an empty store has no rows on either side, and the count is empty', async () => {
      const stored = await bothStored();
      expectSameRows(stored.mongo, stored.postgres, 0);
      expect(await mongoDelivery.countIndexReady()).toBe(true);
      expect(await postgresDelivery.countIndexReady()).toBe(true);
      const mongoGroups = await mongoDelivery.outcomeCountsByAlert(
        countsQuery(),
        OPTIONS,
      );
      const postgresGroups = await postgresDelivery.outcomeCountsByAlert(
        countsQuery(),
        OPTIONS,
      );
      expect(postgresGroups).toEqual([]);
      expect(describeValue(postgresGroups)).toEqual(describeValue(mongoGroups));
    });

    it('one claim stores the same row on both, and the second claim is a duplicate', async () => {
      expect(await mongoLedger.claim(CLAIM)).toBe('claimed');
      expect(await postgresLedger.claim(CLAIM)).toBe('claimed');
      const first = await bothStored();
      expectSameRows(first.mongo, first.postgres, 1);
      expect(first.postgres[0]).toEqual(
        expect.objectContaining({
          ...CLAIM,
          status: 'claimed',
          createdAt: FIXED,
          updatedAt: FIXED,
        }),
      );
      expect(first.postgres[0].batch_size).toBeUndefined();

      const again: AlertLedgerClaim = {
        ...CLAIM,
        recipient: 'other@example.test',
        batch_size: 9,
      };
      expect(await mongoLedger.claim(again)).toBe('duplicate');
      expect(await postgresLedger.claim(again)).toBe('duplicate');
      const second = await bothStored();
      expectSameRows(second.mongo, second.postgres, 1);
      expect(second.postgres[0].recipient).toBe(CLAIM.recipient);
      expect(second.postgres[0].batch_size).toBeUndefined();
    });

    it('rows without a key do not collide, and an empty key claim throws on both', async () => {
      const keyless = [
        {
          event_key: 'ops.withdrawal.sla_due',
          recipient: 'ops@example.test',
          channel: 'email',
          status: 'claimed',
          createdAt: FIXED,
          updatedAt: FIXED,
        },
        {
          event_key: 'ops.withdrawal.sla_due',
          recipient: 'ops@example.test',
          channel: 'email',
          idempotency_key: '',
          status: 'claimed',
          createdAt: FIXED,
          updatedAt: FIXED,
        },
      ];
      for (const row of keyless) {
        await connection.collection(COLLECTION).insertOne({ ...row, __v: 0 });
        await pool.query(
          `INSERT INTO "${schema}".${TABLE} (
             event_key, recipient, channel, idempotency_key, status,
             created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            row.event_key,
            row.recipient,
            row.channel,
            'idempotency_key' in row ? row.idempotency_key : null,
            row.status,
            FIXED.toISOString(),
            FIXED.toISOString(),
          ],
        );
      }
      const stored = await bothStored();
      expectSameRows(stored.mongo, stored.postgres, 2);
      const mongoFailure = await mongoLedger
        .claim({ ...CLAIM, idempotency_key: '' })
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      const postgresFailure = await postgresLedger
        .claim({ ...CLAIM, idempotency_key: '' })
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(mongoFailure).toBeInstanceOf(Error);
      expect(postgresFailure).toBeInstanceOf(Error);
      const after = await bothStored();
      expectSameRows(after.mongo, after.postgres, 2);
    });

    it('failed and sent marks match, and the failed row stays', async () => {
      const other: AlertLedgerClaim = {
        ...CLAIM,
        event_key: 'ops.daily_report',
        idempotency_key: 'ops.daily_report:email:day',
      };
      await mongoLedger.claim(CLAIM);
      await postgresLedger.claim(CLAIM);
      await mongoLedger.claim(other);
      await postgresLedger.claim(other);
      await mongoLedger.markFailed(CLAIM.idempotency_key, 'network');
      await postgresLedger.markFailed(CLAIM.idempotency_key, 'network');
      jest.setSystemTime(EARLIER);
      await mongoLedger.markSent(other.idempotency_key, 'msg-9', EARLIER);
      await postgresLedger.markSent(other.idempotency_key, 'msg-9', EARLIER);
      const stored = await bothStored();
      expectSameRows(stored.mongo, stored.postgres, 2);
      const failed = stored.postgres.find(
        (row) => row.idempotency_key === CLAIM.idempotency_key,
      );
      expect(failed).toEqual(
        expect.objectContaining({
          status: 'failed',
          provider_error_kind: 'network',
        }),
      );
      expect(failed?.sent_at).toBeUndefined();
    });

    it('the last sent write wins at an equal time and at an earlier time', async () => {
      await mongoLedger.claim(CLAIM);
      await postgresLedger.claim(CLAIM);
      await mongoLedger.markSent(CLAIM.idempotency_key, 'msg-later', FIXED);
      await postgresLedger.markSent(CLAIM.idempotency_key, 'msg-later', FIXED);
      await mongoLedger.markSent(CLAIM.idempotency_key, 'msg-equal', FIXED);
      await postgresLedger.markSent(CLAIM.idempotency_key, 'msg-equal', FIXED);
      jest.setSystemTime(EARLIER);
      await mongoLedger.markSent(CLAIM.idempotency_key, 'msg-earlier', EARLIER);
      await postgresLedger.markSent(
        CLAIM.idempotency_key,
        'msg-earlier',
        EARLIER,
      );
      const stored = await bothStored();
      expectSameRows(stored.mongo, stored.postgres, 1);
      expect(stored.postgres[0]).toEqual(
        expect.objectContaining({
          status: 'sent',
          provider_message_id: 'msg-earlier',
          sent_at: EARLIER,
          updatedAt: EARLIER,
        }),
      );
    });

    it('a tie between two alerts and both sides of a Bangkok midnight match', async () => {
      await seedCountRow('ops.withdrawal.sla_due', MIDNIGHT);
      await seedCountRow(
        'ops.withdrawal.sla_due',
        new Date(NEXT_MIDNIGHT.getTime() - 1),
      );
      await seedCountRow('ops.withdrawal.paid', MIDNIGHT);
      await seedCountRow(
        'ops.withdrawal.paid',
        new Date(NEXT_MIDNIGHT.getTime() - 1),
      );
      await seedCountRow('ops.withdrawal.sla_due', BEFORE_MIDNIGHT);
      await seedCountRow('ops.withdrawal.sla_due', NEXT_MIDNIGHT);
      await seedCountRow('ops.withdrawal.sla_due', MIDNIGHT, 'fax');
      await seedCountRow('OPS.withdrawal.sla_due', MIDNIGHT);
      const stored = await bothStored();
      expectSameRows(stored.mongo, stored.postgres, 8);
      const mongoGroups = await mongoDelivery.outcomeCountsByAlert(
        countsQuery(),
        OPTIONS,
      );
      const postgresGroups = await postgresDelivery.outcomeCountsByAlert(
        countsQuery(),
        OPTIONS,
      );
      expect(postgresGroups).toHaveLength(2);
      expect(postgresGroups.map((group) => group.count).sort()).toEqual([2, 2]);
      const byId = (groups: typeof postgresGroups) =>
        [...groups].sort((a, b) =>
          JSON.stringify(a._id) < JSON.stringify(b._id) ? -1 : 1,
        );
      expect(describeValue(byId(postgresGroups))).toEqual(
        describeValue(byId(mongoGroups)),
      );
    });

    it('mongo-store-fields: MongoDB rows carry _id and __v, PostgreSQL rows do not', async () => {
      await mongoLedger.claim(CLAIM);
      await postgresLedger.claim(CLAIM);
      const mongoDoc = await connection.collection(COLLECTION).findOne({});
      expect(mongoDoc?._id).toBeInstanceOf(mongoose.Types.ObjectId);
      expect(mongoDoc?.__v).toBe(0);
      const postgres = (await postgresStored())[0];
      expect(Object.keys(postgres)).not.toContain('_id');
      expect(Object.keys(postgres)).not.toContain('__v');
    });

    it('nul-character: MongoDB stores U+0000 in a string, PostgreSQL throws', async () => {
      const withNul: AlertLedgerClaim = {
        ...CLAIM,
        recipient: 'a\u0000b',
      };
      await mongoLedger.claim(withNul);
      const stored = await connection.collection(COLLECTION).findOne({});
      expect(stored?.recipient).toBe('a\u0000b');
      const failure = await postgresLedger.claim(withNul).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(sqlStateOf(failure)).toBe('22021');
      expect(await postgresStored()).toEqual([]);
    });
  },
);
