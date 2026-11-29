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

import { MongoUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.mongo.adapter';
import { PostgresUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.postgres.adapter';
import type {
  StoredUntaggedOrderAlertSettings,
  UntaggedOrderAlertSettingsPort,
  UntaggedOrderAlertSettingsWrite,
} from './untagged-order-alert-settings.port';
import {
  UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION,
  UntaggedOrderAlertSettings,
  UntaggedOrderAlertSettingsSchema,
} from './schemas/untagged-order-alert-settings.schema';

/**
 * #6416 Part 1e: `UntaggedOrderAlertSettingsPort` answers the same on MongoDB
 * and on PostgreSQL.
 *
 * Both stores run at once. Each scenario is a list of port calls. The spec
 * applies it to both adapters, asserts the stored count on both stores, then
 * reads the singleton back with `read` and compares the answers:
 *
 * - the set of keys on each row must be equal, after MongoDB's `__v` is
 *   removed and pinned;
 * - each value must have the same type. A `Date` on both sides is equal to
 *   the millisecond; a string is equal to the character;
 * - each row must be a plain object.
 *
 * A scenario whose expected count is 0 still asserts that count on both
 * stores. At least one scenario writes a row, so a run where neither store
 * was written cannot pass.
 *
 * Needs a real MongoDB (`QA_LOCAL_MONGO_URI`, a loopback URI: `npm run
 * test:mongo`) and a PostgreSQL (`POSTGRES_TEST_BIN`, or the server
 * `POSTGRES_TEST_URL` names). When either store is missing, the whole file
 * skips. Plain `npx jest` skips it for lack of MongoDB, which is what CI does.
 */

interface KnownDifference {
  id: string;
  reason: string;
  /** Whether the settings service can send the value that differs. */
  serviceCanSend: boolean;
  decision: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'mongo-version-key',
    reason:
      'MongoDB returns the singleton with `__v` (a number). PostgreSQL returns no version key.',
    serviceCanSend: false,
    decision:
      'None for the service, which reads weekly_threshold and alert_enabled. The port type does not include __v. The Mongo adapter still returns the lean document, as it did before this Part.',
  },
  {
    id: 'nul-character',
    reason:
      'A string with a NUL character (U+0000) is stored by MongoDB. PostgreSQL text refuses it and the write throws.',
    serviceCanSend: false,
    decision:
      'None while updated_by is an admin id. Decide whether the port must refuse it on both stores if a later caller can send one.',
  },
];

// First, before any reason to skip: an empty or unusable POSTGRES_TEST_URL
// fails this file. It must never skip or fall back to the local server.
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
  console.warn(
    `[untagged-order-alert-settings parity spec] skipped: ${reason}`,
  );
}

const TABLE = 'untagged_order_alert_settings';
const T0 = new Date('2026-11-01T01:02:03.004Z');
const T1 = new Date('2026-11-02T05:06:07.008Z');
const T2 = new Date('2026-11-03T09:10:11.012Z');

const FIRST: UntaggedOrderAlertSettingsWrite = {
  weekly_threshold: 7,
  alert_enabled: true,
  updated_by: 'admin-1',
};

type Scenario = {
  name: string;
  expectedCount: number;
  run: (port: UntaggedOrderAlertSettingsPort) => Promise<void>;
};

const SCENARIOS: Scenario[] = [
  { name: 'an empty store', expectedCount: 0, run: async () => undefined },
  {
    name: 'the first update creates the singleton',
    expectedCount: 1,
    run: async (port) => {
      jest.setSystemTime(T1);
      await port.update(FIRST);
    },
  },
  {
    name: 'a second update replaces the three fields and keeps createdAt',
    expectedCount: 1,
    run: async (port) => {
      jest.setSystemTime(T1);
      await port.update(FIRST);
      jest.setSystemTime(T2);
      await port.update({
        weekly_threshold: 4,
        alert_enabled: false,
        updated_by: 'admin-2',
      });
    },
  },
  {
    name: 'a patch of weekly_threshold leaves alert_enabled and updated_by',
    expectedCount: 1,
    run: async (port) => {
      jest.setSystemTime(T1);
      await port.update(FIRST);
      jest.setSystemTime(T2);
      await port.update({
        weekly_threshold: 9,
        alert_enabled: true,
        updated_by: 'admin-1',
      });
    },
  },
  {
    name: 'an equal updated_at and an earlier updated_at both win',
    expectedCount: 1,
    run: async (port) => {
      jest.setSystemTime(T1);
      await port.update(FIRST);
      jest.setSystemTime(T1);
      await port.update({
        weekly_threshold: 8,
        alert_enabled: false,
        updated_by: 'equal',
      });
      jest.setSystemTime(T0);
      await port.update({
        weekly_threshold: 3,
        alert_enabled: true,
        updated_by: 'earlier',
      });
    },
  },
  {
    name: 'a non-ASCII editor id round-trips',
    expectedCount: 1,
    run: async (port) => {
      jest.setSystemTime(T1);
      await port.update({
        ...FIRST,
        updated_by: '\u0e1c\u0e39\u0e49\u0e14\u0e39\u0e41\u0e25-1',
      });
    },
  },
  {
    name: 'alert_enabled false and the lowest threshold the service can store',
    expectedCount: 1,
    run: async (port) => {
      jest.setSystemTime(T1);
      await port.update({
        weekly_threshold: 1,
        alert_enabled: false,
        updated_by: 'admin-1',
      });
    },
  },
];

/** Timers the driver and the pool need. `Date` stays frozen. */
const LIVE_TIMERS = [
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

function withoutVersion(
  row: StoredUntaggedOrderAlertSettings | null,
): StoredUntaggedOrderAlertSettings | null {
  if (row === null) return null;
  const { __v, ...rest } = row as Record<string, unknown>;
  if (__v !== undefined) expect(typeof __v).toBe('number');
  return rest as StoredUntaggedOrderAlertSettings;
}

describeBoth(
  'UntaggedOrderAlertSettingsPort parity: MongoDB and PostgreSQL (#6416)',
  () => {
    jest.setTimeout(120_000);
    const database = `parity_untagged_settings_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let settings: Model<UntaggedOrderAlertSettings>;
    let server: TestPostgres;
    let schema: string;
    let pool: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
    let mongoPort: UntaggedOrderAlertSettingsPort;
    let postgresPort: UntaggedOrderAlertSettingsPort;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(mongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      settings = connection.model(
        UntaggedOrderAlertSettings.name,
        UntaggedOrderAlertSettingsSchema,
      ) as never;
      await settings.createCollection();
      await settings.createIndexes();
      mongoPort = new MongoUntaggedOrderAlertSettingsAdapter(settings);

      server = await startTestPostgres();
      schema = await server.createSchema('parity');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(
        pool,
        '0015_untagged_order_alert_settings.sql',
        schema,
      );
      postgresPort = new PostgresUntaggedOrderAlertSettingsAdapter(
        prisma,
        schema,
      );
      jest.useFakeTimers({ now: T1, doNotFake: [...LIVE_TIMERS] });
    });

    afterAll(async () => {
      jest.useRealTimers();
      await prisma?.$disconnect().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await server?.stop();
    });

    beforeEach(async () => {
      jest.setSystemTime(T1);
      await settings.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    async function counts(): Promise<{ mongo: number; postgres: number }> {
      const mongo = await connection
        .collection(UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION)
        .countDocuments({});
      const result = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "${schema}".${TABLE}`,
      );
      return { mongo, postgres: result.rows[0]?.n ?? -1 };
    }

    it('has a scenario that writes, so an empty pair of stores cannot pass', () => {
      expect(SCENARIOS.some((scenario) => scenario.expectedCount > 0)).toBe(
        true,
      );
    });

    describe('every read answers the same on both stores', () => {
      it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
        '%s',
        async (_name, scenario) => {
          expect(await counts()).toEqual({ mongo: 0, postgres: 0 });
          await scenario.run(mongoPort);
          await scenario.run(postgresPort);
          expect(await counts()).toEqual({
            mongo: scenario.expectedCount,
            postgres: scenario.expectedCount,
          });
          const mongo = await mongoPort.read();
          const postgres = await postgresPort.read();
          if (scenario.expectedCount === 0) {
            expect(mongo).toBeNull();
            expect(postgres).toBeNull();
          } else {
            expect(mongo).not.toBeNull();
            expect(postgres).not.toBeNull();
          }
          if (postgres !== null) expect(postgres).not.toHaveProperty('__v');
          expect(describeValue(postgres)).toEqual(
            describeValue(withoutVersion(mongo)),
          );
        },
      );
    });

    describe('KNOWN_DIFFERENCES, pinned as each store behaves', () => {
      it('lists the differences with a reason, a decision, and whether the service can send each', () => {
        expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
          'mongo-version-key',
          'nul-character',
        ]);
        for (const difference of KNOWN_DIFFERENCES) {
          expect(difference.reason).not.toBe('');
          expect(difference.decision).not.toBe('');
          expect(difference.serviceCanSend).toBe(false);
        }
      });

      it('mongo-version-key: MongoDB rows carry __v, PostgreSQL rows do not', async () => {
        jest.setSystemTime(T1);
        await mongoPort.update(FIRST);
        await postgresPort.update(FIRST);
        const mongo = await mongoPort.read();
        const postgres = await postgresPort.read();
        expect(typeof (mongo as Record<string, unknown>).__v).toBe('number');
        expect(Object.keys(postgres ?? {})).not.toContain('__v');
        expect(Object.getPrototypeOf(postgres)).toBe(Object.prototype);
        expect(describeValue(withoutVersion(mongo))).toEqual(
          describeValue(postgres),
        );
      });

      it('nul-character: MongoDB stores U+0000 in updated_by, PostgreSQL throws', async () => {
        const withNul: UntaggedOrderAlertSettingsWrite = {
          ...FIRST,
          updated_by: 'a\u0000b',
        };
        await mongoPort.update(withNul);
        expect((await mongoPort.read())?.updated_by).toBe('a\u0000b');
        const failure = await postgresPort.update(withNul).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        expect(failure).toBeInstanceOf(Error);
        expect(sqlStateOf(failure)).toBe('22021');
        await expect(postgresPort.read()).resolves.toBeNull();
      });
    });
  },
);
