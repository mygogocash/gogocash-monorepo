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

import { MongoSchedulerHealthAdapter } from './scheduler-health.mongo.adapter';
import { PostgresSchedulerHealthAdapter } from './scheduler-health.postgres.adapter';
import type {
  FlowHealthStamp,
  HeartbeatBeat,
  SchedulerHealthPort,
  StoredFlowHealth,
  StoredHeartbeat,
} from './scheduler-health.port';
import {
  SCHEDULED_FLOW_HEALTH_COLLECTION,
  ScheduledFlowHealth,
  ScheduledFlowHealthSchema,
  type ScheduledFlowKey,
} from './schemas/scheduled-flow-health.schema';
import {
  SchedulerHeartbeat,
  SchedulerHeartbeatSchema,
} from './schemas/scheduler-heartbeat.schema';

/**
 * #6416 Part 1c: `SchedulerHealthPort` answers the same on MongoDB and on
 * PostgreSQL. Each scenario writes both stores, asserts the stored rows on
 * both, then compares the port's lists. An empty pair of lists cannot pass.
 *
 * Needs a real MongoDB (`QA_LOCAL_MONGO_URI`, a loopback URI: `npm run
 * test:mongo`) and a PostgreSQL (`POSTGRES_TEST_BIN`, or the server
 * `POSTGRES_TEST_URL` names). When either store is missing, the whole file
 * skips. Plain `npx jest` skips it for lack of MongoDB, which is what CI does.
 */

interface KnownDifference {
  id: string;
  reason: string;
  /** Whether the service can send the value that differs. */
  serviceCanSend: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'mongo-store-fields',
    reason:
      'MongoDB returns each row with `__v`. PostgreSQL has no version key. Both stores return `createdAt` and `updatedAt`, which Mongoose fills and the adapter writes from the same clock.',
    serviceCanSend:
      'No. The heartbeat writer and the flow recorder never set `__v`, `createdAt` or `updatedAt`. The watchdog reads `_id`, `owner_token` and `beat_at`. The digest reads `_id`, `last_run_at`, `last_outcome` and `last_error`.',
  },
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB. PostgreSQL text refuses it and the write throws (SQLSTATE 22021), and the row is not stored.',
    serviceCanSend:
      'Not on the paths that write today. `owner_token` is a UUID. `last_error` is the first trimmed line of a thrown error, which would have to contain U+0000. The recorder does not send one.',
  },
  {
    id: 'absent-last-ok',
    reason:
      'A failure that has never succeeded leaves `last_ok_at` unset on MongoDB, so the lean row has no such key. PostgreSQL stores NULL and the port omits the key. A stored NULL and a missing key are the same answer here.',
    serviceCanSend:
      'Yes. `ScheduledFlowHealthService` omits `last_ok_at` on a failure on purpose, including the first time that flow fails.',
  },
  {
    id: 'check-constraints',
    reason:
      'PostgreSQL CHECK constraints refuse an empty heartbeat id, an empty owner_token and an empty flow id. The write throws (SQLSTATE 23514) and stores nothing. A last_outcome other than ok or failed does not reach that CHECK through this adapter: last_ok_at is bound only for those two outcomes, so the write throws SQLSTATE 22007 and stores nothing. MongoDB updateOne upsert stores all four: Mongoose required and enum run on save(), not on updateOne.',
    serviceCanSend:
      'No. scheduledBeat returns before beat() when the service name is empty. The owner token is a UUID drawn once per process. The flow key and the outcome are the literal unions the recorder sends.',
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
  console.warn(`[scheduler-health parity spec] skipped: ${reason}`);
}

const HEARTBEATS = 'scheduler_heartbeats';
const T0 = new Date('2026-11-16T05:00:00.000Z');
const T1 = new Date('2026-11-16T06:00:00.000Z');
const T_EARLY = new Date('2026-11-16T04:00:00.000Z');
const BOOT = new Date('2026-11-16T03:00:00.000Z');
const CLOCK_LATE = new Date('2026-11-16T08:00:00.000Z');
const CLOCK_EARLY = new Date('2026-11-16T07:00:00.000Z');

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

function beat(overrides: Partial<HeartbeatBeat> = {}): HeartbeatBeat {
  return {
    _id: 'worker',
    owner_token: 'target',
    beat_at: T0,
    boot_at: BOOT,
    ...overrides,
  };
}

const OK: FlowHealthStamp = {
  last_run_at: T0,
  last_outcome: 'ok',
  last_ok_at: T0,
  last_error: null,
};

function describeValue(value: unknown): unknown {
  if (value instanceof Date) {
    return { type: 'Date', ms: value.getTime(), iso: value.toISOString() };
  }
  if (typeof value === 'string') return { type: 'string', value };
  if (Array.isArray(value)) {
    return { type: 'array', value: value.map(describeValue) };
  }
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return {
      type: 'object',
      plain: Object.getPrototypeOf(object) === Object.prototype,
      keys: Object.keys(object).sort(),
      values: Object.fromEntries(
        Object.keys(object)
          .sort()
          .map((key) => [key, describeValue(object[key])]),
      ),
    };
  }
  return {
    type: value === null ? 'null' : typeof value,
    value: value === undefined ? 'undefined' : String(value),
  };
}

function withoutVersion(row: Record<string, unknown>): Record<string, unknown> {
  const { __v, ...rest } = row;
  expect(__v).toBe(0);
  return rest;
}

describeBoth(
  'SchedulerHealthPort parity: MongoDB and PostgreSQL (#6416)',
  () => {
    jest.setTimeout(120_000);
    const database = `parity_scheduler_health_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let heartbeats: Model<SchedulerHeartbeat>;
    let flows: Model<ScheduledFlowHealth>;
    let server: TestPostgres;
    let schema: string;
    let pool: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
    let mongoPort: SchedulerHealthPort;
    let postgresPort: SchedulerHealthPort;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(mongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      heartbeats = connection.model(
        SchedulerHeartbeat.name,
        SchedulerHeartbeatSchema,
      ) as never;
      flows = connection.model(
        ScheduledFlowHealth.name,
        ScheduledFlowHealthSchema,
      ) as never;
      await heartbeats.createCollection();
      await flows.createCollection();
      await heartbeats.createIndexes();
      await flows.createIndexes();
      mongoPort = new MongoSchedulerHealthAdapter(heartbeats, flows);

      server = await startTestPostgres();
      schema = await server.createSchema('parity');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0013_scheduler_health.sql', schema);
      postgresPort = new PostgresSchedulerHealthAdapter(prisma, schema);
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await server?.stop();
    });

    beforeEach(async () => {
      await heartbeats.deleteMany({});
      await flows.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${HEARTBEATS}`);
      await pool.query(`TRUNCATE "${schema}".scheduled_flow_health`);
      jest.useFakeTimers({ now: CLOCK_LATE, doNotFake: [...DO_NOT_FAKE] });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function mongoHeartbeatRows() {
      return connection
        .collection(HEARTBEATS)
        .find({})
        .sort({ _id: 1 })
        .toArray();
    }

    async function mongoFlowRows() {
      return connection
        .collection(SCHEDULED_FLOW_HEALTH_COLLECTION)
        .find({})
        .sort({ _id: 1 })
        .toArray();
    }

    async function pgHeartbeatRows() {
      const result = await pool.query(
        `SELECT id AS "_id", owner_token, beat_at, boot_at,
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM "${schema}".${HEARTBEATS}
         ORDER BY id`,
      );
      return result.rows as Array<Record<string, unknown>>;
    }

    async function pgFlowRows() {
      const result = await pool.query(
        `SELECT flow AS "_id", last_run_at, last_outcome, last_ok_at, last_error,
                created_at AS "createdAt", updated_at AS "updatedAt"
         FROM "${schema}".scheduled_flow_health
         ORDER BY flow`,
      );
      return result.rows as Array<Record<string, unknown>>;
    }

    function heartbeatFacts(rows: Array<Record<string, unknown>>) {
      return rows.map((row) => ({
        _id: row._id,
        owner_token: row.owner_token,
        beat_at:
          row.beat_at instanceof Date ? row.beat_at.toISOString() : row.beat_at,
        boot_at:
          row.boot_at instanceof Date ? row.boot_at.toISOString() : row.boot_at,
      }));
    }

    function flowFacts(rows: Array<Record<string, unknown>>) {
      return rows.map((row) => ({
        _id: row._id,
        last_outcome: row.last_outcome,
        last_error: row.last_error ?? null,
        last_run_at:
          row.last_run_at instanceof Date
            ? row.last_run_at.toISOString()
            : row.last_run_at,
        last_ok_at:
          row.last_ok_at instanceof Date
            ? row.last_ok_at.toISOString()
            : (row.last_ok_at ?? null),
      }));
    }

    async function assertHeartbeats(expected: Array<Record<string, unknown>>) {
      const mongo = heartbeatFacts(await mongoHeartbeatRows());
      const postgres = heartbeatFacts(await pgHeartbeatRows());
      expect(mongo).toEqual(expected);
      expect(postgres).toEqual(expected);
      expect(mongo.length).toBeGreaterThan(0);
    }

    async function assertFlows(expected: Array<Record<string, unknown>>) {
      const mongo = flowFacts(await mongoFlowRows());
      const postgres = flowFacts(await pgFlowRows());
      expect(mongo).toEqual(expected);
      expect(postgres).toEqual(expected);
      expect(mongo.length).toBeGreaterThan(0);
    }

    async function both(run: (port: SchedulerHealthPort) => Promise<void>) {
      // Each store starts from the same clock. A scenario that moves it must
      // not leave the next store already on the earlier instant.
      jest.setSystemTime(CLOCK_LATE);
      await run(mongoPort);
      jest.setSystemTime(CLOCK_LATE);
      await run(postgresPort);
    }

    function compareLists(
      mongo: Array<StoredHeartbeat | StoredFlowHealth>,
      postgres: Array<StoredHeartbeat | StoredFlowHealth>,
    ) {
      expect(postgres).toHaveLength(mongo.length);
      expect(mongo.length).toBeGreaterThan(0);
      const mongoPlain = mongo.map((row) =>
        withoutVersion(row as unknown as Record<string, unknown>),
      );
      expect(describeValue(postgres)).toEqual(describeValue(mongoPlain));
      for (const row of postgres) {
        expect(Object.keys(row)).not.toContain('__v');
        expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
      }
    }

    it('lists the differences with a reason and whether the service can send each', () => {
      expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
        'mongo-store-fields',
        'nul-character',
        'absent-last-ok',
        'check-constraints',
      ]);
      for (const difference of KNOWN_DIFFERENCES) {
        expect(difference.reason).not.toBe('');
        expect(difference.serviceCanSend).not.toBe('');
      }
    });

    it('a second beat moves the stamp and two beats stay one row, on both stores', async () => {
      await both(async (port) => {
        await port.recordBeat(
          beat({ _id: 'svc', owner_token: 'first', beat_at: T0 }),
        );
        await port.recordBeat(
          beat({ _id: 'svc', owner_token: 'second', beat_at: T1 }),
        );
      });
      const expected = [
        {
          _id: 'svc',
          owner_token: 'second',
          beat_at: T1.toISOString(),
          boot_at: BOOT.toISOString(),
        },
      ];
      await assertHeartbeats(expected);
      compareLists(
        await mongoPort.listHeartbeats(),
        await postgresPort.listHeartbeats(),
      );
    });

    it('two heartbeat ids stay two rows, on both stores', async () => {
      await both(async (port) => {
        await port.recordBeat(beat({ _id: 'b-service', owner_token: 'b' }));
        await port.recordBeat(
          beat({ _id: 'a-service', owner_token: 'a', beat_at: T1 }),
        );
      });
      await assertHeartbeats([
        {
          _id: 'a-service',
          owner_token: 'a',
          beat_at: T1.toISOString(),
          boot_at: BOOT.toISOString(),
        },
        {
          _id: 'b-service',
          owner_token: 'b',
          beat_at: T0.toISOString(),
          boot_at: BOOT.toISOString(),
        },
      ]);
      compareLists(
        [...(await mongoPort.listHeartbeats())].sort((a, b) =>
          a._id < b._id ? -1 : 1,
        ),
        [...(await postgresPort.listHeartbeats())].sort((a, b) =>
          a._id < b._id ? -1 : 1,
        ),
      );
    });

    it('pins last_ok_at across ok, then failed, then ok, on both stores', async () => {
      await both(async (port) => {
        await port.stampFlow('daily_points', {
          last_run_at: T_EARLY,
          last_outcome: 'ok',
          last_ok_at: T_EARLY,
          last_error: null,
        });
        await port.stampFlow('daily_points', {
          last_run_at: T0,
          last_outcome: 'failed',
          last_error: 'broke',
        });
        await port.stampFlow('daily_points', {
          last_run_at: T1,
          last_outcome: 'ok',
          last_ok_at: T1,
          last_error: null,
        });
      });
      await assertFlows([
        {
          _id: 'daily_points',
          last_outcome: 'ok',
          last_error: null,
          last_run_at: T1.toISOString(),
          last_ok_at: T1.toISOString(),
        },
      ]);
      compareLists(await mongoPort.listFlows(), await postgresPort.listFlows());
    });

    it('an earlier heartbeat write wins on both stores', async () => {
      await both(async (port) => {
        await port.recordBeat(
          beat({ _id: 'svc', owner_token: 'first', beat_at: T1 }),
        );
        jest.setSystemTime(CLOCK_EARLY);
        await port.recordBeat(
          beat({
            _id: 'svc',
            owner_token: 'earlier-write',
            beat_at: T_EARLY,
          }),
        );
      });
      await assertHeartbeats([
        {
          _id: 'svc',
          owner_token: 'earlier-write',
          beat_at: T_EARLY.toISOString(),
          boot_at: BOOT.toISOString(),
        },
      ]);
      const postgres = await postgresPort.listHeartbeats();
      const mongo = await mongoPort.listHeartbeats();
      expect(postgres).toHaveLength(1);
      expect(mongo).toHaveLength(1);
      expect(postgres[0].owner_token).toBe('earlier-write');
      expect(mongo[0].owner_token).toBe('earlier-write');
      compareLists(mongo, postgres);
    });

    it('an earlier flow write wins and keeps last_ok_at, on both stores', async () => {
      await both(async (port) => {
        await port.stampFlow('daily_points', {
          ...OK,
          last_run_at: T1,
          last_ok_at: T1,
        });
        jest.setSystemTime(CLOCK_EARLY);
        await port.stampFlow('daily_points', {
          last_run_at: T_EARLY,
          last_outcome: 'failed',
          last_error: 'earlier-fail',
        });
      });
      await assertFlows([
        {
          _id: 'daily_points',
          last_outcome: 'failed',
          last_error: 'earlier-fail',
          last_run_at: T_EARLY.toISOString(),
          last_ok_at: T1.toISOString(),
        },
      ]);
      compareLists(await mongoPort.listFlows(), await postgresPort.listFlows());
    });

    it('a write leaves every decoy, on both stores', async () => {
      const decoys: HeartbeatBeat[] = [
        beat({ _id: 'partner-other', owner_token: 'decoy-partner' }),
        beat({ _id: 'day-2026-11-16', owner_token: 'decoy-day' }),
        beat({ _id: 'Worker', owner_token: 'decoy-case' }),
        beat({ _id: 'worker-extra', owner_token: 'decoy-prefix' }),
      ];
      await both(async (port) => {
        for (const decoy of decoys) await port.recordBeat(decoy);
        await port.recordBeat(beat({ _id: 'worker', owner_token: 'target' }));
        await port.stampFlow('partner-other' as ScheduledFlowKey, OK);
        await port.stampFlow('Daily_Points' as ScheduledFlowKey, {
          ...OK,
          last_run_at: T1,
          last_ok_at: T1,
        });
        await port.stampFlow('daily_points_extra' as ScheduledFlowKey, OK);
        await port.stampFlow('daily_points', OK);
      });
      await assertHeartbeats(
        [
          ['Worker', 'decoy-case'],
          ['day-2026-11-16', 'decoy-day'],
          ['partner-other', 'decoy-partner'],
          ['worker', 'target'],
          ['worker-extra', 'decoy-prefix'],
        ].map(([id, owner]) => ({
          _id: id,
          owner_token: owner,
          beat_at: T0.toISOString(),
          boot_at: BOOT.toISOString(),
        })),
      );
      await assertFlows(
        [
          'Daily_Points',
          'daily_points',
          'daily_points_extra',
          'partner-other',
        ].map((id) => ({
          _id: id,
          last_outcome: 'ok',
          last_error: null,
          last_run_at:
            id === 'Daily_Points' ? T1.toISOString() : T0.toISOString(),
          last_ok_at:
            id === 'Daily_Points' ? T1.toISOString() : T0.toISOString(),
        })),
      );
      compareLists(
        [...(await mongoPort.listHeartbeats())].sort((a, b) =>
          a._id < b._id ? -1 : 1,
        ),
        [...(await postgresPort.listHeartbeats())].sort((a, b) =>
          a._id < b._id ? -1 : 1,
        ),
      );
    });

    it('mongo-store-fields: MongoDB rows carry __v, PostgreSQL rows do not', async () => {
      await both(async (port) => {
        await port.recordBeat(beat());
      });
      const mongo = await mongoPort.listHeartbeats();
      const postgres = await postgresPort.listHeartbeats();
      expect(mongo).toHaveLength(1);
      expect(postgres).toHaveLength(1);
      expect((mongo[0] as unknown as Record<string, unknown>).__v).toBe(0);
      expect(Object.keys(postgres[0])).not.toContain('__v');
      expect((postgres[0] as unknown as { createdAt: Date }).createdAt).toEqual(
        (mongo[0] as unknown as { createdAt: Date }).createdAt,
      );
    });

    it('nul-character: MongoDB stores U+0000, PostgreSQL throws and stores nothing', async () => {
      const withNul = beat({ owner_token: 'a\u0000b' });
      await mongoPort.recordBeat(withNul);
      const stored = await mongoPort.listHeartbeats();
      expect(stored[0].owner_token).toBe('a\u0000b');
      const failure = await postgresPort.recordBeat(withNul).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(sqlStateOf(failure)).toBe('22021');
      await expect(postgresPort.listHeartbeats()).resolves.toEqual([]);
    });

    it('absent-last-ok: a first failure omits last_ok_at on both answers', async () => {
      const stamp: FlowHealthStamp = {
        last_run_at: T0,
        last_outcome: 'failed',
        last_error: 'first',
      };
      await both((port) => port.stampFlow('purchase_pull', stamp));
      await assertFlows([
        {
          _id: 'purchase_pull',
          last_outcome: 'failed',
          last_error: 'first',
          last_run_at: T0.toISOString(),
          last_ok_at: null,
        },
      ]);
      const mongo = await mongoPort.listFlows();
      const postgres = await postgresPort.listFlows();
      expect(mongo[0]).not.toHaveProperty('last_ok_at');
      expect(postgres[0]).not.toHaveProperty('last_ok_at');
      compareLists(mongo, postgres);
    });

    it('check-constraints: MongoDB stores values the CHECKs refuse, and PostgreSQL throws', async () => {
      const emptyId = beat({ _id: '', owner_token: 'token-empty-id' });
      await mongoPort.recordBeat(emptyId);
      const mongoEmptyId = await mongoPort.listHeartbeats();
      expect(mongoEmptyId).toHaveLength(1);
      expect(mongoEmptyId[0]._id).toBe('');
      expect(mongoEmptyId[0].owner_token).toBe('token-empty-id');
      const emptyIdFailure = await postgresPort.recordBeat(emptyId).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(emptyIdFailure).toBeInstanceOf(Error);
      expect(sqlStateOf(emptyIdFailure)).toBe('23514');
      await expect(postgresPort.listHeartbeats()).resolves.toEqual([]);

      const emptyToken = beat({ _id: 'svc-empty-token', owner_token: '' });
      await mongoPort.recordBeat(emptyToken);
      const mongoEmptyToken = (await mongoPort.listHeartbeats()).find(
        (row) => row._id === 'svc-empty-token',
      );
      expect(mongoEmptyToken?.owner_token).toBe('');
      const emptyTokenFailure = await postgresPort.recordBeat(emptyToken).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(emptyTokenFailure).toBeInstanceOf(Error);
      expect(sqlStateOf(emptyTokenFailure)).toBe('23514');
      await expect(postgresPort.listHeartbeats()).resolves.toEqual([]);

      await mongoPort.stampFlow('' as ScheduledFlowKey, OK);
      const mongoEmptyFlow = await mongoPort.listFlows();
      expect(mongoEmptyFlow.map((row) => row._id)).toContain('');
      const emptyFlowFailure = await postgresPort
        .stampFlow('' as ScheduledFlowKey, OK)
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(emptyFlowFailure).toBeInstanceOf(Error);
      expect(sqlStateOf(emptyFlowFailure)).toBe('23514');
      await expect(postgresPort.listFlows()).resolves.toEqual([]);

      const badOutcome = {
        last_run_at: T0,
        last_outcome: 'other',
        last_error: 'not-an-enum',
      } as unknown as FlowHealthStamp;
      await mongoPort.stampFlow('daily_points', badOutcome);
      const mongoBad = (await mongoPort.listFlows()).find(
        (row) => row._id === 'daily_points',
      );
      expect(mongoBad?.last_outcome).toBe('other');
      const badOutcomeFailure = await postgresPort
        .stampFlow('daily_points', badOutcome)
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(badOutcomeFailure).toBeInstanceOf(Error);
      expect(sqlStateOf(badOutcomeFailure)).toBe('22007');
      await expect(postgresPort.listFlows()).resolves.toEqual([]);
    });
  },
);
