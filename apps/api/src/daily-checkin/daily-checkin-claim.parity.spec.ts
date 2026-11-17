import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
} from 'src/test-support/local-postgres';

import type { DailyCheckinService } from './daily-checkin.service';
import {
  addDays,
  bangkokMidnight,
  bangkokNoon,
  connectReplicaSet,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  settleAll,
  snapshotEnv,
  type EnvSnapshot,
  type Harness,
} from './testing/daily-checkin-mongo-harness';
import {
  buildClaimSide,
  percentile,
  sqlCheckins,
  sqlPoints,
  sqlSeedRun,
  startPostgresSide,
  type ClaimSide,
  type PostgresSide,
} from './testing/daily-checkin-postgres-harness';

/**
 * #6602 Part 5: the daily check-in claim answers the same on MongoDB and on
 * PostgreSQL.
 *
 * Both stores run at once, each behind the REAL `DailyCheckinService`. A
 * scenario is a list of claims and status reads with an injected clock. The
 * spec plays it on both services for the SAME member id, then compares:
 *
 * - every response, strictly (`toStrictEqual`: the same keys, the same values,
 *   dates and `next_reset_at` to the millisecond), and every error by its
 *   class, HTTP status and `code`;
 * - the stored rows, field by field after mapping names (an ObjectId to its
 *   hex, a column with no value to an absent field), with the same key sets.
 *   The store-only fields (`_id`, `__v`, the timestamps) are asserted
 *   separately, not compared: ids and clocks differ by construction.
 *
 * A difference that exists is listed in `KNOWN_DIFFERENCES` and pinned by a
 * test that asserts what each store does. The comparison is never loosened.
 *
 * It also measures what a claim costs on each store (console.log, numbers
 * only; min / median / max over RUNS runs, never one number, and no assertion
 * on timing), with one line naming the durability settings of both test
 * servers and the pool sizes, read from the servers themselves. Needs a real MongoDB and the throwaway PostgreSQL; either one missing
 * skips the file:
 * `npm run test:mongo -w gogocash-api -- src/daily-checkin/daily-checkin-claim.parity.spec.ts`.
 */

interface KnownDifference {
  id: string;
  reason: string;
  decision: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'storage-built-by-the-process-or-by-a-migration',
    reason:
      'On MongoDB the service builds `daily_checkins` and its unique fence at the first claim. On PostgreSQL `ensureStorage` only checks the catalog, and a claim against a schema without migration 0002 fails closed, on its first READ, with 42P01 (never reaching the check that names the migration).',
    decision:
      'None while the migration runs before the first request. Decide whether `claim` should call `ensureStorageReady` before `loadState` so the named message is the one a deploy mistake meets.',
  },
  {
    id: 'store-only-fields',
    reason:
      'A MongoDB row carries `_id`, `__v`, `createdAt`; a PostgreSQL row has `id`, `created_at` and no `__v`. Compared by the port (`StoredDailyCheckin`) the service reads the same rows; read raw they differ in these fields only.',
    decision: 'None: the service reads rows through the port.',
  },
];

externalPostgresConfigured();
const mongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);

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
  console.warn(`[daily check-in claim parity spec] skipped: ${reason}`);
}

const BASE_DAY = '2026-09-01';
const POOL_MAX = 10;
const SEQUENTIAL = 200;
const PARALLEL = 200;
const RUNS = 5;

type Step = { op: 'claim' | 'status'; at: Date };
type Outcome =
  | { kind: 'ok'; value: unknown }
  | { kind: 'error'; name: string; status?: number; code?: unknown };

const claimAt = (at: Date): Step => ({ op: 'claim', at });
const statusAt = (at: Date): Step => ({ op: 'status', at });
const noonOf = (offset: number) => bangkokNoon(addDays(BASE_DAY, offset));

async function play(
  service: DailyCheckinService,
  userHex: string,
  steps: Step[],
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const step of steps) {
    try {
      const value =
        step.op === 'claim'
          ? await service.claim(userHex, step.at)
          : await service.getStatus(userHex, step.at);
      outcomes.push({ kind: 'ok', value });
    } catch (error) {
      const http = error instanceof HttpException;
      outcomes.push({
        kind: 'error',
        name: (error as Error).constructor.name,
        ...(http
          ? {
              status: error.getStatus(),
              code: (error.getResponse() as Record<string, unknown>).code,
            }
          : {}),
      });
    }
  }
  return outcomes;
}

type Seed =
  | { kind: 'run'; lastDayOffset: number; cycleDay: number }
  | { kind: 'point'; dayOffset: number; points: number };

type Scenario = {
  name: string;
  seed?: Seed;
  steps: Step[];
  /** Responses that are `ok` and rows that must remain, so two empties cannot pass. */
  okCount: number;
  rows: { checkins: number; points: number };
};

const MIDNIGHT_DAY = addDays(BASE_DAY, 80);
const midnight = bangkokMidnight(MIDNIGHT_DAY);
const lastMs = new Date(midnight.getTime() - 1);
const D_DAY = addDays(BASE_DAY, 100);
const dMidnight = bangkokMidnight(addDays(D_DAY, 1));
const dLastMs = new Date(dMidnight.getTime() - 1);

const SCENARIOS: Scenario[] = [
  {
    name: 'a status read of a member with no rows',
    steps: [statusAt(noonOf(0))],
    okCount: 1,
    rows: { checkins: 0, points: 0 },
  },
  {
    name: 'a first claim',
    steps: [claimAt(noonOf(0)), statusAt(noonOf(0))],
    okCount: 2,
    rows: { checkins: 1, points: 1 },
  },
  {
    name: 'a second claim the same day is replayed',
    steps: [claimAt(noonOf(0)), claimAt(noonOf(0)), claimAt(noonOf(0))],
    okCount: 3,
    rows: { checkins: 1, points: 1 },
  },
  {
    name: 'two full cycles pay the schedule twice',
    steps: Array.from({ length: 14 }, (_, i) => claimAt(noonOf(40 + i))),
    okCount: 14,
    rows: { checkins: 14, points: 14 },
  },
  {
    name: 'Day 1..7, cycle_complete continues the streak, a missed day resets to Day 1, then a status after a gap',
    steps: [
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 14].map((o) =>
        claimAt(noonOf(60 + o)),
      ),
      statusAt(noonOf(60 + 16)),
    ],
    okCount: 13,
    rows: { checkins: 12, points: 12 },
  },
  {
    name: '23:59:59.999 and 00:00:00.000 Bangkok are two different days',
    steps: [claimAt(lastMs), claimAt(lastMs), claimAt(midnight)],
    okCount: 3,
    rows: { checkins: 2, points: 2 },
  },
  {
    name: 'a day-D claim and status after day D+1 committed are refused as superseded',
    seed: { kind: 'run', lastDayOffset: 99, cycleDay: 3 },
    steps: [
      claimAt(dMidnight),
      claimAt(dLastMs),
      statusAt(dLastMs),
      statusAt(dMidnight),
    ],
    okCount: 2,
    rows: { checkins: 4, points: 1 },
  },
  {
    name: 'a Day-7 claim on a seeded run of six days',
    seed: { kind: 'run', lastDayOffset: 119, cycleDay: 6 },
    steps: [claimAt(noonOf(120)), claimAt(noonOf(120)), claimAt(noonOf(121))],
    okCount: 3,
    rows: { checkins: 8, points: 2 },
  },
  {
    name: 'a claim after a long gap on a seeded run',
    seed: { kind: 'run', lastDayOffset: 129, cycleDay: 4 },
    steps: [statusAt(noonOf(140)), claimAt(noonOf(140))],
    okCount: 2,
    rows: { checkins: 5, points: 1 },
  },
  {
    name: 'a Point row already holding the key with another effect fails the claim and writes nothing',
    seed: { kind: 'point', dayOffset: 150, points: 7 },
    steps: [claimAt(noonOf(150)), statusAt(noonOf(150))],
    okCount: 1,
    rows: { checkins: 0, points: 1 },
  },
];

type Row = Record<string, unknown>;

const STORE_ONLY = ['_id', '__v', 'createdAt', 'updatedAt'] as const;

function withoutStoreFields(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(
      ([key]) => !(STORE_ONLY as readonly string[]).includes(key),
    ),
  );
}

describeBoth('Daily Rewards claim: MongoDB and PostgreSQL agree', () => {
  jest.setTimeout(300_000);

  const database = `daily_checkin_parity_${process.pid}_${Date.now()}`;
  const mongo = mongoUri ? localMongoDatabaseUri(mongoUri, database) : '';
  let connection: mongoose.Connection;
  let h: Harness;
  let side: PostgresSide;
  let pg: ClaimSide;
  let env: EnvSnapshot;
  let errorLog: jest.SpyInstance;
  let warnLog: jest.SpyInstance;

  beforeAll(async () => {
    env = snapshotEnv();
    connection = await connectReplicaSet(mongo, database);
    h = await makeHarness(connection, 'dc_parity');
    side = await startPostgresSide(POOL_MAX);
    pg = await buildClaimSide(side, h.userModel);
  });

  afterAll(async () => {
    await side?.stop();
    await connection?.dropDatabase();
    await connection?.close();
    restoreEnv(env);
  });

  beforeEach(() => {
    enableDailyRewards();
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    warnLog = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    errorLog.mockRestore();
    warnLog.mockRestore();
  });

  async function mongoRows(userHex: string) {
    const user_id = new Types.ObjectId(userHex);
    const [checkins, points] = await Promise.all([
      h.checkinModel.find({ user_id }).sort({ day_key: 1 }).lean(),
      h.pointModel.find({ user_id }).sort({ idempotency_key: 1 }).lean(),
    ]);
    return { checkins: checkins as Row[], points: points as Row[] };
  }

  /** PostgreSQL rows mapped to the names and shapes MongoDB's lean read gives. */
  async function postgresRows(userHex: string) {
    const [checkins, points] = await Promise.all([
      sqlCheckins(side, userHex),
      sqlPoints(side, userHex),
    ]);
    return {
      checkins: checkins.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(
            ([key, value]) => key !== 'created_at' && value !== null,
          ),
        ),
      ) as Row[],
      points: points.map((row) => {
        const { user_id_kind, created_at, updated_at, ...rest } = row;
        expect(user_id_kind).toBe('objectid');
        expect(created_at).toBeInstanceOf(Date);
        expect(updated_at).toBeInstanceOf(Date);
        return Object.fromEntries(
          Object.entries(rest).filter(([, value]) => value !== null),
        );
      }) as Row[],
    };
  }

  async function seedBoth(userHex: string, seed: Seed) {
    if (seed.kind === 'run') {
      await h.seedRun(
        userHex,
        addDays(BASE_DAY, seed.lastDayOffset),
        seed.cycleDay,
      );
      await sqlSeedRun(
        side,
        userHex,
        addDays(BASE_DAY, seed.lastDayOffset),
        seed.cycleDay,
      );
      return;
    }
    const key = `daily_checkin:${userHex}:${addDays(BASE_DAY, seed.dayOffset)}`;
    await h.pointModel.collection.insertOne({
      user_id: new Types.ObjectId(userHex),
      conversion_id: 0,
      point: seed.points,
      type: 'add',
      action: 'daily_checkin',
      idempotency_key: key,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await side.reads.query(
      `INSERT INTO "${side.schema}".points
         (id, user_id, user_id_kind, point, conversion_id, type, action,
          idempotency_key, created_at, updated_at)
       VALUES ($1, $2, 'objectid', $3, 0, 'add', 'daily_checkin', $4, now(), now())`,
      [new Types.ObjectId().toHexString(), userHex, seed.points, key],
    );
  }

  describe('sequential scenarios: same responses, same rows', () => {
    it.each(SCENARIOS.map((s) => [s.name, s] as const))(
      '%s',
      async (_name, scenario) => {
        const userHex = await h.member();
        if (scenario.seed) await seedBoth(userHex, scenario.seed);

        const onMongo = await play(h.service, userHex, scenario.steps);
        const onPostgres = await play(pg.service, userHex, scenario.steps);

        expect(onMongo.filter((o) => o.kind === 'ok')).toHaveLength(
          scenario.okCount,
        );
        // Strict: the same keys, values, and dates to the millisecond.
        expect(onPostgres).toStrictEqual(onMongo);

        const a = await mongoRows(userHex);
        const b = await postgresRows(userHex);
        expect({
          checkins: a.checkins.length,
          points: a.points.length,
        }).toEqual(scenario.rows);
        expect(b.checkins.map(withoutStoreFields)).toStrictEqual(
          a.checkins.map((row) =>
            withoutStoreFields({ ...row, user_id: String(row.user_id) }),
          ),
        );
        expect(b.points.map(withoutStoreFields)).toStrictEqual(
          a.points.map((row) => {
            expect(row.user_id).toBeInstanceOf(Types.ObjectId);
            return withoutStoreFields({ ...row, user_id: String(row.user_id) });
          }),
        );
        for (const row of a.checkins) {
          expect(row.createdAt).toBeInstanceOf(Date);
        }
      },
    );
  });

  describe('known differences, pinned', () => {
    it('storage-built-by-the-process-or-by-a-migration: MongoDB builds the table at the first claim, PostgreSQL fails closed on its first read', async () => {
      expect(KNOWN_DIFFERENCES.map((d) => d.id)).toContain(
        'storage-built-by-the-process-or-by-a-migration',
      );
      const userHex = await h.member();
      const now = noonOf(0);

      // MongoDB: no collection at all, and the claim grants.
      const fresh = await makeHarness(connection, 'dc_parity_boot', {
        checkinStorage: 'service',
      });
      try {
        const member = await fresh.member();
        const granted = await fresh.service.claim(member, now);
        expect(granted.replayed).toBe(false);
        expect((await fresh.counts(member)).checkins).toBe(1);
      } finally {
        await fresh.drop();
      }

      // PostgreSQL: no table, no grant, and the error is the driver's.
      const schema = await side.server.createSchema('parityempty');
      const empty = await buildClaimSide(side, h.userModel, { schema });
      const missing = await empty.service.claim(userHex, now).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(sqlStateOf(missing)).toBe('42P01');
    });

    it('store-only-fields: a raw MongoDB row has _id, __v and createdAt, a raw PostgreSQL row has none of __v', async () => {
      const userHex = await h.member();
      await h.service.claim(userHex, noonOf(0));
      await pg.service.claim(userHex, noonOf(0));
      const [mongoRow] = (await mongoRows(userHex)).checkins;
      const [postgresRow] = await sqlCheckins(side, userHex);
      expect(Object.keys(mongoRow).sort()).toEqual([
        '__v',
        '_id',
        'createdAt',
        'cycle_day',
        'cycle_id',
        'day_key',
        'point_idempotency_key',
        'points',
        'schedule_version',
        'streak_length',
        'user_id',
      ]);
      expect(Object.keys(postgresRow)).not.toContain('__v');
      expect(postgresRow.created_at).toBeInstanceOf(Date);
    });
  });

  describe('what a claim costs (a local number on a loaded 8 GB laptop)', () => {
    type Sample = { wallMs: number; p50: number; p95: number };

    function summarise(wallMs: number, each: number[]): Sample {
      return {
        wallMs: Math.round(wallMs),
        p50: Number(percentile(each, 0.5).toFixed(1)),
        p95: Number(percentile(each, 0.95).toFixed(1)),
      };
    }

    async function timeSequential(
      service: DailyCheckinService,
      members: string[],
    ): Promise<Sample> {
      const now = noonOf(300);
      const each: number[] = [];
      const started = performance.now();
      for (const userHex of members) {
        const t = performance.now();
        await service.claim(userHex, now);
        each.push(performance.now() - t);
      }
      return summarise(performance.now() - started, each);
    }

    async function timeParallel(
      service: DailyCheckinService,
      userHex: string,
    ): Promise<Sample> {
      const now = noonOf(301);
      const each: number[] = [];
      const started = performance.now();
      const { rejected } = await settleAll(
        Array.from({ length: PARALLEL }, async () => {
          const t = performance.now();
          const response = await service.claim(userHex, now);
          each.push(performance.now() - t);
          return response;
        }),
      );
      expect(rejected).toEqual([]);
      return summarise(performance.now() - started, each);
    }

    /** min / median / max of one measure over the runs. */
    function spread(samples: Sample[], key: keyof Sample): string {
      const sorted = samples.map((s) => s[key]).sort((a, b) => a - b);
      return `${sorted[0]} / ${sorted[Math.floor(sorted.length / 2)]} / ${sorted[sorted.length - 1]}`;
    }

    /** What the two test servers are set to, as the servers themselves say. */
    async function durabilityLine(): Promise<string> {
      const setting = async (name: string): Promise<string> => {
        const { rows } = await side.reads.query(`SHOW ${name}`);
        return String((rows[0] as Record<string, unknown>)[name]);
      };
      const admin = connection.db.admin();
      const status = (await admin.command({ serverStatus: 1 })) as {
        storageEngine?: { name?: string; persistent?: boolean };
      };
      const cmdLine = (await admin.command({ getCmdLineOpts: 1 })) as {
        parsed?: { storage?: unknown; replication?: unknown };
        argv?: string[];
      };
      const rwConcern = (await admin
        .command({ getDefaultRWConcern: 1 })
        .catch(() => null)) as {
        defaultWriteConcern?: unknown;
      } | null;
      const client = connection.getClient() as unknown as {
        options: { maxPoolSize?: number; writeConcern?: unknown };
      };
      return JSON.stringify({
        postgres: {
          fsync: await setting('fsync'),
          synchronous_commit: await setting('synchronous_commit'),
          maxConnections: await setting('max_connections'),
          startedWith:
            'fsync=off (apps/api/src/test-support/local-postgres.ts), no other durability flag',
          poolMax: POOL_MAX,
        },
        mongo: {
          storageEngine: status.storageEngine,
          startedWith: cmdLine.argv?.filter((a) => !a.includes('/')).join(' '),
          journal:
            'default (scripts/mongo-test-replset.mjs sets no journal flag)',
          defaultWriteConcern: rwConcern?.defaultWriteConcern ?? 'unset',
          driverWriteConcern: client.options.writeConcern ?? 'unset',
          maxPoolSize: client.options.maxPoolSize,
        },
      });
    }

    it(`${SEQUENTIAL} sequential claims by different members, and ${PARALLEL} parallel claims by one member: ${RUNS} runs on each store`, async () => {
      const sequential = { mongo: [] as Sample[], postgres: [] as Sample[] };
      const parallel = { mongo: [] as Sample[], postgres: [] as Sample[] };

      // Warm both stores (connections, plans) before anything is timed.
      const warm = await h.member();
      await h.service.claim(warm, noonOf(299));
      await pg.service.claim(warm, noonOf(299));

      for (let run = 0; run < RUNS; run += 1) {
        const stores: Array<['mongo' | 'postgres', DailyCheckinService]> = [
          ['mongo', h.service],
          ['postgres', pg.service],
        ];
        // Alternate which store goes first, so neither always runs warm.
        if (run % 2 === 1) stores.reverse();
        for (const [store, service] of stores) {
          const members = await Promise.all(
            Array.from({ length: SEQUENTIAL }, () => h.member()),
          );
          sequential[store].push(await timeSequential(service, members));
          parallel[store].push(await timeParallel(service, await h.member()));
        }
      }

      console.log(
        '[claim-timing] these are local numbers from one loaded 8 GB laptop. The two test servers are configured differently (durability as printed below), so this is not a comparison of the stores and says nothing about production',
      );
      console.log(
        `[claim-timing] durability and pools: ${await durabilityLine()}`,
      );
      for (const store of ['mongo', 'postgres'] as const) {
        for (const [name, samples] of [
          [`${SEQUENTIAL} sequential, different members`, sequential[store]],
          [`${PARALLEL} parallel, one member`, parallel[store]],
        ] as const) {
          console.log(
            `[claim-timing] ${store} ${name}, ${RUNS} runs, min / median / max (ms): wall ${spread(samples, 'wallMs')}; per-claim p50 ${spread(samples, 'p50')}; per-claim p95 ${spread(samples, 'p95')}`,
          );
        }
      }
    });
  });
});
