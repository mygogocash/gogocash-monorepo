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

import { POSTBACK_AWAITS_PULL_NOTICE_REASON } from './partner-order-notice';
import { MongoPartnerOrderNoticeAdapter } from './partner-order-notice.mongo.adapter';
import { PostgresPartnerOrderNoticeAdapter } from './partner-order-notice.postgres.adapter';
import type {
  PartnerNoticeAwaitingPullGroup,
  PartnerNoticeInsert,
  PartnerNoticeOutcomeCount,
  PartnerOrderNoticePort,
} from './partner-order-notice.port';
import {
  PARTNER_ORDER_NOTICE_COLLECTION,
  PARTNER_ORDER_NOTICE_TTL_INDEX,
  PartnerOrderNotice,
  PartnerOrderNoticeSchema,
  type PartnerOrderNoticeDocument,
} from './schemas/partner-order-notice.schema';

/**
 * #6416 Part 1b: `PartnerOrderNoticePort` answers the same on MongoDB and on
 * PostgreSQL.
 *
 * Both stores run at once. Each scenario writes through the port, asserts the
 * stored rows on each store, then reads through the port and compares the
 * answers. A scenario that stored nothing cannot pass: the stored count is
 * asserted before the answers.
 *
 * Needs a real MongoDB (`QA_LOCAL_MONGO_URI`, a loopback URI: `npm run
 * test:mongo`) and a PostgreSQL (`POSTGRES_TEST_BIN`, or the server
 * `POSTGRES_TEST_URL` names). When either store is missing, the whole file
 * skips. Plain `npx jest` skips it for lack of MongoDB, which is what CI does.
 *
 * The MongoDB TTL index is dropped after it is created. The monitor would
 * delete a row older than 365 days on the server's real clock during this
 * file, and the parity of that row is pinned as a known difference instead.
 */

interface KnownDifference {
  id: string;
  reason: string;
  decision: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'mongo-store-fields',
    reason:
      'MongoDB adds `_id`. The schema sets `versionKey: false`, so there is no `__v`. PostgreSQL adds `id` and returns neither from the port.',
    decision:
      'None for the service, which reads received_at, the counts and the awaiting-pull groups. The port already promises those plain values.',
  },
  {
    id: 'omitted-optional',
    reason:
      'MongoDB omits conversion_id, offer_id and conversion_status when the insert did not set them. PostgreSQL stores NULL.',
    decision:
      'The service can omit each one. A missing conversion id and a NULL one are the same awaiting-pull group, the null group. The port does not return the other two.',
  },
  {
    id: 'unknown-outcome',
    reason:
      'Mongoose refuses an outcome outside the enum on create(). PostgreSQL stores the text it is given.',
    decision:
      'The service cannot send one: it returns before insert when the outcome is not in the enum. The contract stores `something_else` with a raw insert, outside the port.',
  },
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB. PostgreSQL text refuses it and the write throws.',
    decision:
      'The service cannot send one. noticeCode and noticeConversionId accept only the closed spellings, which have no NUL.',
  },
  {
    id: 'retention-until-ttl',
    reason:
      'A row older than 365 days stays in MongoDB until the TTL monitor deletes it, and the MongoDB queries do not filter it. PostgreSQL keeps the row and every read skips it. Nothing in this Part deletes.',
    decision:
      'The service only reads through the port. After the monitor has run, both stores omit the row. The batch delete is #6421.',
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
  console.warn(`[partner-order-notice parity spec] skipped: ${reason}`);
}

const TABLE = 'partner_order_notices';
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Fixed fixtures sit in November 2026. The 365-day window is measured from
 * this instant, so the specs hold on any day they run.
 */
const FROZEN_NOW = new Date('2026-11-16T00:00:00.000Z');
const FROM = new Date('2026-11-10T00:00:00.000Z');
const TO = new Date('2026-11-11T00:00:00.000Z');
const AT = new Date('2026-11-10T12:00:00.000Z');

const UTC_TEXT = `to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Only Date is faked: the driver's timers run as usual. See freezeDate. */
function freezeNoticeClock(): void {
  jest.useFakeTimers({
    now: FROZEN_NOW,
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
}

function notice(
  overrides: Partial<PartnerNoticeInsert> = {},
): PartnerNoticeInsert {
  return {
    received_at: AT,
    partner: 'involve',
    outcome: 'saved',
    reason: 'pending',
    ...overrides,
  };
}

function logical(rows: Array<Record<string, unknown>>): unknown[] {
  return rows
    .map((row) => {
      const copy: Record<string, unknown> = { ...row };
      delete copy._id;
      delete copy.__v;
      delete copy.id;
      for (const key of ['conversion_id', 'offer_id', 'conversion_status']) {
        if (copy[key] === null || copy[key] === undefined) delete copy[key];
      }
      if (copy.received_at instanceof Date) {
        copy.received_at = copy.received_at.toISOString();
      }
      return copy;
    })
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function sortedCounts(
  rows: PartnerNoticeOutcomeCount[],
): PartnerNoticeOutcomeCount[] {
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

function sortedGroups(
  rows: PartnerNoticeAwaitingPullGroup[],
): PartnerNoticeAwaitingPullGroup[] {
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

describeBoth(
  'PartnerOrderNoticePort parity: MongoDB and PostgreSQL (#6416)',
  () => {
    jest.setTimeout(120_000);
    const database = `parity_partner_notice_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let notices: Model<PartnerOrderNoticeDocument>;
    let server: TestPostgres;
    let schema: string;
    let pool: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
    let mongoPort: PartnerOrderNoticePort;
    let postgresPort: PartnerOrderNoticePort;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(mongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      notices = connection.model(
        PartnerOrderNotice.name,
        PartnerOrderNoticeSchema,
      ) as never;
      await notices.createCollection();
      await notices.createIndexes();
      await notices.collection.dropIndex(PARTNER_ORDER_NOTICE_TTL_INDEX);
      mongoPort = new MongoPartnerOrderNoticeAdapter(notices as never);

      server = await startTestPostgres();
      schema = await server.createSchema('parity');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0012_partner_order_notices.sql', schema);
      postgresPort = new PostgresPartnerOrderNoticeAdapter(prisma, schema);
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await server?.stop();
    });

    beforeEach(async () => {
      freezeNoticeClock();
      await notices.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function mongoStored(): Promise<Array<Record<string, unknown>>> {
      return connection
        .collection(PARTNER_ORDER_NOTICE_COLLECTION)
        .find({})
        .toArray() as Promise<Array<Record<string, unknown>>>;
    }

    async function postgresStored(): Promise<Array<Record<string, unknown>>> {
      const result = await pool.query(
        `SELECT ${UTC_TEXT} AS received_at, partner, outcome, reason,
                conversion_id, offer_id::text AS offer_id, conversion_status
         FROM "${schema}".${TABLE}
         ORDER BY id`,
      );
      return result.rows.map((row: Record<string, unknown>) => {
        const stored: Record<string, unknown> = {
          received_at: new Date(String(row.received_at)),
          partner: row.partner,
          outcome: row.outcome,
          reason: row.reason,
          conversion_id: row.conversion_id,
          offer_id: row.offer_id === null ? null : Number(row.offer_id),
          conversion_status: row.conversion_status,
        };
        return stored;
      });
    }

    async function assertStored(count: number): Promise<void> {
      const mongoRows = await mongoStored();
      const postgresRows = await postgresStored();
      expect(mongoRows).toHaveLength(count);
      expect(postgresRows).toHaveLength(count);
      expect(logical(postgresRows)).toEqual(logical(mongoRows));
    }

    async function sameReads(
      partner: string,
      from: Date,
      to: Date,
    ): Promise<void> {
      const [mongoLatest, postgresLatest] = await Promise.all([
        mongoPort.latestReceivedAt(partner),
        postgresPort.latestReceivedAt(partner),
      ]);
      expect(postgresLatest).toEqual(mongoLatest);
      const [mongoCounts, postgresCounts] = await Promise.all([
        mongoPort.outcomeCounts(partner, from, to),
        postgresPort.outcomeCounts(partner, from, to),
      ]);
      expect(sortedCounts(postgresCounts)).toEqual(sortedCounts(mongoCounts));
      const [mongoGroups, postgresGroups] = await Promise.all([
        mongoPort.awaitingPullGroups(partner, from, to),
        postgresPort.awaitingPullGroups(partner, from, to),
      ]);
      expect(sortedGroups(postgresGroups)).toEqual(sortedGroups(mongoGroups));
    }

    async function bothInsert(row: PartnerNoticeInsert): Promise<void> {
      await mongoPort.insert(row);
      await postgresPort.insert(row);
    }

    it('lists the differences with a reason and a decision each', () => {
      expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
        'mongo-store-fields',
        'omitted-optional',
        'unknown-outcome',
        'nul-character',
        'retention-until-ttl',
      ]);
      for (const difference of KNOWN_DIFFERENCES) {
        expect(difference.reason).not.toBe('');
        expect(difference.decision).not.toBe('');
      }
    });

    it('an empty window still has the stored rows, and both answers are none', async () => {
      await bothInsert(
        notice({ received_at: new Date('2026-11-09T23:00:00.000Z') }),
      );
      await bothInsert(notice({ received_at: TO, outcome: 'held' }));
      await assertStored(2);
      const mongoCounts = await mongoPort.outcomeCounts('involve', FROM, TO);
      const postgresCounts = await postgresPort.outcomeCounts(
        'involve',
        FROM,
        TO,
      );
      expect(mongoCounts).toEqual([]);
      expect(postgresCounts).toEqual([]);
      const mongoGroups = await mongoPort.awaitingPullGroups(
        'involve',
        FROM,
        TO,
      );
      const postgresGroups = await postgresPort.awaitingPullGroups(
        'involve',
        FROM,
        TO,
      );
      expect(mongoGroups).toEqual([]);
      expect(postgresGroups).toEqual([]);
      await expect(mongoPort.latestReceivedAt('involve')).resolves.toEqual(TO);
      await expect(postgresPort.latestReceivedAt('involve')).resolves.toEqual(
        TO,
      );
    });

    it('a tie between two partners stays two counts of 2', async () => {
      await bothInsert(notice());
      await bothInsert(
        notice({ received_at: new Date('2026-11-10T13:00:00.000Z') }),
      );
      await bothInsert(notice({ partner: 'optimise' }));
      await bothInsert(
        notice({
          partner: 'optimise',
          received_at: new Date('2026-11-10T14:00:00.000Z'),
        }),
      );
      await assertStored(4);
      await expect(
        mongoPort.outcomeCounts('involve', FROM, TO),
      ).resolves.toEqual([{ _id: 'saved', count: 2 }]);
      await expect(
        postgresPort.outcomeCounts('involve', FROM, TO),
      ).resolves.toEqual([{ _id: 'saved', count: 2 }]);
      await expect(
        postgresPort.outcomeCounts('optimise', FROM, TO),
      ).resolves.toEqual([{ _id: 'saved', count: 2 }]);
      await sameReads('involve', FROM, TO);
      await sameReads('optimise', FROM, TO);
    });

    it('a row at from is counted and a row at to is not, on both stores', async () => {
      await bothInsert(notice({ received_at: FROM }));
      await bothInsert(
        notice({ received_at: new Date('2026-11-09T23:00:00.000Z') }),
      );
      await bothInsert(notice({ received_at: TO, outcome: 'held' }));
      await bothInsert(
        notice({
          partner: 'involveX',
          received_at: new Date('2026-11-10T18:00:00.000Z'),
        }),
      );
      await bothInsert(
        notice({
          partner: 'INVOLVE',
          received_at: new Date('2026-11-10T19:00:00.000Z'),
        }),
      );
      await assertStored(5);
      await expect(
        mongoPort.outcomeCounts('involve', FROM, TO),
      ).resolves.toEqual([{ _id: 'saved', count: 1 }]);
      await expect(
        postgresPort.outcomeCounts('involve', FROM, TO),
      ).resolves.toEqual([{ _id: 'saved', count: 1 }]);
      // latestReceivedAt ignores the totals window. The row at `to` is the
      // newest involve notice, and it is still outside the counted range.
      await expect(mongoPort.latestReceivedAt('involve')).resolves.toEqual(TO);
      await expect(postgresPort.latestReceivedAt('involve')).resolves.toEqual(
        TO,
      );
      await expect(postgresPort.latestReceivedAt('INVOLVE')).resolves.toEqual(
        new Date('2026-11-10T19:00:00.000Z'),
      );
      await sameReads('involve', FROM, TO);
    });

    it('insert leaves the decoy rows unchanged on both stores', async () => {
      const decoy = notice({
        partner: 'optimise',
        outcome: 'held',
        received_at: new Date('2026-11-01T00:00:00.000Z'),
        conversion_id: 'DECOY',
      });
      const saved = notice({
        conversion_id: '9001',
        offer_id: 10,
        conversion_status: 'pending',
      });
      await bothInsert(decoy);
      await bothInsert(saved);
      await assertStored(2);
      const mongoRows = logical(await mongoStored());
      const postgresRows = logical(await postgresStored());
      expect(postgresRows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            partner: 'optimise',
            conversion_id: 'DECOY',
            outcome: 'held',
          }),
          expect.objectContaining({
            partner: 'involve',
            conversion_id: '9001',
            offer_id: 10,
            conversion_status: 'pending',
          }),
        ]),
      );
      expect(mongoRows).toEqual(postgresRows);
    });

    it('two inserts of the same notice are two rows on both stores', async () => {
      await bothInsert(notice());
      await bothInsert(
        notice({ received_at: new Date('2026-11-10T12:00:01.000Z') }),
      );
      await assertStored(2);
    });

    it('a notice 364 days old is counted on both stores', async () => {
      const now = Date.now();
      const at364 = new Date(now - 364 * DAY_MS);
      const from = new Date(now - 400 * DAY_MS);
      const to = new Date(now + DAY_MS);
      await bothInsert(notice({ received_at: at364 }));
      await bothInsert(
        notice({
          partner: 'optimise',
          received_at: new Date(now - 10 * DAY_MS),
        }),
      );
      await assertStored(2);
      await expect(
        mongoPort.outcomeCounts('involve', from, to),
      ).resolves.toEqual([{ _id: 'saved', count: 1 }]);
      await expect(
        postgresPort.outcomeCounts('involve', from, to),
      ).resolves.toEqual([{ _id: 'saved', count: 1 }]);
      await expect(postgresPort.latestReceivedAt('involve')).resolves.toEqual(
        at364,
      );
      await sameReads('involve', from, to);
    });

    it('awaiting-pull keeps one partner when the other logged the same order', async () => {
      const earlier = new Date('2026-11-10T08:00:00.000Z');
      const later = new Date('2026-11-10T18:00:00.000Z');
      await bothInsert(
        notice({
          received_at: earlier,
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        }),
      );
      await bothInsert(
        notice({
          received_at: later,
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        }),
      );
      await bothInsert(
        notice({
          partner: 'optimise',
          received_at: later,
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: '9101',
        }),
      );
      await assertStored(3);
      const expected = [{ _id: '9101', count: 2, latest_at: later }];
      await expect(
        mongoPort.awaitingPullGroups('involve', FROM, TO),
      ).resolves.toEqual(expected);
      await expect(
        postgresPort.awaitingPullGroups('involve', FROM, TO),
      ).resolves.toEqual(expected);
      await sameReads('involve', FROM, TO);
    });

    it('awaiting-pull counts the row at from and drops the row at to, a longer partner and another outcome', async () => {
      await bothInsert(
        notice({
          received_at: FROM,
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: 'EDGE-FROM',
        }),
      );
      await bothInsert(
        notice({
          received_at: TO,
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: 'EDGE-TO',
        }),
      );
      await bothInsert(
        notice({
          partner: 'involveX',
          received_at: AT,
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: 'LONGER',
        }),
      );
      await bothInsert(
        notice({
          received_at: AT,
          outcome: 'held',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: 'OTHER-OUTCOME',
        }),
      );
      await assertStored(4);
      const expected = [{ _id: 'EDGE-FROM', count: 1, latest_at: FROM }];
      await expect(
        mongoPort.awaitingPullGroups('involve', FROM, TO),
      ).resolves.toEqual(expected);
      await expect(
        postgresPort.awaitingPullGroups('involve', FROM, TO),
      ).resolves.toEqual(expected);
      await sameReads('involve', FROM, TO);
    });

    it('awaiting-pull reads a notice 364 days old on both stores', async () => {
      const now = Date.now();
      const at364 = new Date(now - 364 * DAY_MS);
      const from = new Date(now - 400 * DAY_MS);
      const to = new Date(now + DAY_MS);
      await bothInsert(
        notice({
          received_at: at364,
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
          conversion_id: 'D364',
        }),
      );
      await assertStored(1);
      const expected = [{ _id: 'D364', count: 1, latest_at: at364 }];
      await expect(
        mongoPort.awaitingPullGroups('involve', from, to),
      ).resolves.toEqual(expected);
      await expect(
        postgresPort.awaitingPullGroups('involve', from, to),
      ).resolves.toEqual(expected);
      await sameReads('involve', from, to);
    });

    describe('KNOWN_DIFFERENCES, pinned as each store behaves', () => {
      it('mongo-store-fields: MongoDB rows carry _id and no __v', async () => {
        await bothInsert(notice());
        const mongo = (await mongoStored())[0];
        const postgres = (await postgresStored())[0];
        expect(mongo._id).toBeInstanceOf(mongoose.Types.ObjectId);
        expect(mongo).not.toHaveProperty('__v');
        expect(postgres).not.toHaveProperty('_id');
        expect(postgres).not.toHaveProperty('id');
      });

      it('omitted-optional: MongoDB omits the key, PostgreSQL stores NULL', async () => {
        await bothInsert(notice());
        const mongo = (await mongoStored())[0];
        const postgres = (await postgresStored())[0];
        expect(mongo).not.toHaveProperty('conversion_id');
        expect(mongo).not.toHaveProperty('offer_id');
        expect(mongo).not.toHaveProperty('conversion_status');
        expect(postgres.conversion_id).toBeNull();
        expect(postgres.offer_id).toBeNull();
        expect(postgres.conversion_status).toBeNull();
        await sameReads('involve', FROM, TO);
      });

      it('unknown-outcome: MongoDB refuses it, PostgreSQL stores it', async () => {
        const row = notice({
          outcome: 'something_else' as PartnerNoticeInsert['outcome'],
        });
        const mongoFailure = await mongoPort.insert(row).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        const postgresFailure = await postgresPort.insert(row).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        expect(mongoFailure).toBeInstanceOf(Error);
        expect(postgresFailure).toBeUndefined();
        expect(await mongoStored()).toHaveLength(0);
        expect(await postgresStored()).toHaveLength(1);
      });

      it('nul-character: MongoDB stores U+0000, PostgreSQL throws', async () => {
        const row = notice({ partner: 'a\u0000b' });
        await mongoPort.insert(row);
        expect((await mongoStored())[0].partner).toBe('a\u0000b');
        const failure = await postgresPort.insert(row).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        expect(failure).toBeInstanceOf(Error);
        expect(sqlStateOf(failure)).toBe('22021');
        expect(await postgresStored()).toHaveLength(0);
      });

      it('retention-until-ttl: a 366-day row is stored on both, and only PostgreSQL hides it', async () => {
        const now = Date.now();
        const at366 = new Date(now - 366 * DAY_MS + 60_000);
        const from = new Date(now - 400 * DAY_MS);
        const to = new Date(now + DAY_MS);
        await bothInsert(notice({ received_at: at366 }));
        expect(await mongoStored()).toHaveLength(1);
        expect(await postgresStored()).toHaveLength(1);
        await expect(mongoPort.latestReceivedAt('involve')).resolves.toEqual(
          at366,
        );
        await expect(
          postgresPort.latestReceivedAt('involve'),
        ).resolves.toBeNull();
        await expect(
          mongoPort.outcomeCounts('involve', from, to),
        ).resolves.toEqual([{ _id: 'saved', count: 1 }]);
        await expect(
          postgresPort.outcomeCounts('involve', from, to),
        ).resolves.toEqual([]);
      });

      it('retention-until-ttl: a 366-day awaiting-pull row is stored on both, and only PostgreSQL hides it', async () => {
        const now = Date.now();
        const at366 = new Date(now - 366 * DAY_MS + 60_000);
        const from = new Date(now - 400 * DAY_MS);
        const to = new Date(now + DAY_MS);
        await bothInsert(
          notice({
            received_at: at366,
            outcome: 'dropped',
            reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
            conversion_id: 'D366',
          }),
        );
        expect(await mongoStored()).toHaveLength(1);
        expect(await postgresStored()).toHaveLength(1);
        await expect(
          mongoPort.awaitingPullGroups('involve', from, to),
        ).resolves.toEqual([{ _id: 'D366', count: 1, latest_at: at366 }]);
        await expect(
          postgresPort.awaitingPullGroups('involve', from, to),
        ).resolves.toEqual([]);
      });

      it('a blank partner is refused by both stores, and nothing is stored', async () => {
        const row = notice({ partner: '' });
        const mongoFailure = await mongoPort.insert(row).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        const postgresFailure = await postgresPort.insert(row).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        expect(mongoFailure).toBeInstanceOf(Error);
        expect(postgresFailure).toBeInstanceOf(Error);
        expect(sqlStateOf(postgresFailure)).toBe('23514');
        expect(await mongoStored()).toHaveLength(0);
        expect(await postgresStored()).toHaveLength(0);
      });
    });
  },
);
