import mongoose, { Types } from 'mongoose';
import type { Query } from 'mongoose';

import { pointLedgerKeyFilter } from 'src/point/point-ledger-idempotency';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  APPROVED_SCHEDULE_VERSION,
  addDays,
  bangkokNoon,
  connectReplicaSet,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  snapshotEnv,
  timeBudget,
  type EnvSnapshot,
  type Harness,
} from './testing/daily-checkin-mongo-harness';

/**
 * Daily Rewards hot paths on a REAL replica set with realistic volume: every
 * query a claim, a status read and the PDPA export/erasure send is explained
 * on the real collection with the real declared indexes, and must be served by
 * an index (IXSCAN), never a collection scan. Plus time budgets for a member
 * with 1000 days of history, and the PDPA export/erasure staying inside one
 * member (IDOR).
 *
 * Ported from gogocash-v2 `test/daily-checkin-indexes.e2e-spec.ts`. Production
 * left out the Day-7 coupon, its D8 budget alert and the rewarded-ad boost,
 * so the coupon, alert and permit queries (and their seed data) are dropped.
 *
 * The filters below are the production filters, built the way the service
 * builds them. Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback
 * replica set, as the other *.mongo.spec.ts suites; runs in its own database,
 * dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const HISTORY_DAYS = 1000;
const OTHER_MEMBERS = 200;
const OTHER_ROWS_EACH = 25;
const START_DAY = '2024-01-01';

type Plan = Record<string, unknown>;

/** Every `stage` name in a winning plan, classic or SBE shaped. */
function stagesOf(plan: unknown, out: string[] = []): string[] {
  if (!plan || typeof plan !== 'object') return out;
  const node = plan as Plan;
  if (typeof node.stage === 'string') out.push(node.stage);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => stagesOf(child, out));
    else if (value && typeof value === 'object') stagesOf(value, out);
  }
  return out;
}

function winningPlan(explain: unknown): unknown {
  const e = explain as Plan;
  const planner =
    (e.queryPlanner as Plan | undefined) ??
    // aggregate explain wraps the cursor stage
    (((e.stages as Plan[] | undefined)?.[0]?.$cursor as Plan | undefined)
      ?.queryPlanner as Plan | undefined);
  const winning = planner?.winningPlan as Plan | undefined;
  return winning?.queryPlan ?? winning;
}

async function planStages(query: Query<unknown, unknown>): Promise<string[]> {
  const explain = await query.explain('queryPlanner');
  const doc = Array.isArray(explain) ? explain[0] : explain;
  return stagesOf(winningPlan(doc));
}

suite('Daily Rewards hot queries — real Mongo indexes and budgets', () => {
  // Thousands of seeded rows and real transactions: allow for a busy host.
  jest.setTimeout(120_000);

  const database = `daily_checkin_indexes_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let h: Harness;
  let env: EnvSnapshot;
  let heavy: string;
  let heavyOid: Types.ObjectId;
  let today: string;

  beforeAll(async () => {
    env = snapshotEnv();
    enableDailyRewards();
    connection = await connectReplicaSet(mongoUri, database);
    h = await makeHarness(connection, 'dc_index');

    heavy = await h.member();
    heavyOid = new Types.ObjectId(heavy);
    today = addDays(START_DAY, HISTORY_DAYS);

    // 1000 consecutive days for one member (142 full cycles and change) with
    // a Point row per day, plus 5000 check-ins for 200 other members as
    // background.
    const checkins = [];
    const points = [];
    for (let i = 0; i < HISTORY_DAYS; i += 1) {
      const dayKey = addDays(START_DAY, i);
      const cycleDay = (i % 7) + 1;
      const cycleId = addDays(START_DAY, i - (cycleDay - 1));
      const key = `daily_checkin:${heavy}:${dayKey}`;
      checkins.push({
        user_id: heavyOid,
        day_key: dayKey,
        cycle_id: cycleId,
        cycle_day: cycleDay,
        streak_length: i + 1,
        points: [5, 10, 15, 20, 25, 35, 50][cycleDay - 1],
        schedule_version: APPROVED_SCHEDULE_VERSION,
        point_idempotency_key: key,
        createdAt: bangkokNoon(dayKey),
      });
      points.push({
        user_id: heavyOid,
        conversion_id: 0,
        point: 5,
        type: 'add',
        action: 'daily_checkin',
        idempotency_key: key,
      });
    }
    for (let m = 0; m < OTHER_MEMBERS; m += 1) {
      const other = new Types.ObjectId();
      for (let i = 0; i < OTHER_ROWS_EACH; i += 1) {
        const dayKey = addDays(START_DAY, i * 3);
        checkins.push({
          user_id: other,
          day_key: dayKey,
          cycle_id: dayKey,
          cycle_day: 1,
          streak_length: 1,
          points: 5,
          schedule_version: APPROVED_SCHEDULE_VERSION,
          point_idempotency_key: `daily_checkin:${other.toHexString()}:${dayKey}`,
          createdAt: bangkokNoon(dayKey),
        });
      }
    }
    await h.checkinModel.collection.insertMany(checkins);
    await h.pointModel.collection.insertMany(points);
  }, 120_000);

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
    restoreEnv(env);
  });

  const noCollscan = (stages: string[]) => {
    expect(stages).not.toContain('COLLSCAN');
    expect(
      stages.some(
        (s) =>
          s === 'IXSCAN' ||
          s === 'EXPRESS_IXSCAN' ||
          s === 'IDHACK' ||
          s === 'COUNT_SCAN',
      ),
    ).toBe(true);
  };

  describe('the declared indexes on the real collections', () => {
    it('exist by name, unique where the one-grant-per-day guarantee relies on it', async () => {
      expect(await h.checkinModel.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_daily_checkin_user_day',
            key: { user_id: 1, day_key: 1 },
            unique: true,
          }),
          expect.objectContaining({
            name: 'daily_checkin_user_created',
            key: { user_id: 1, createdAt: -1 },
          }),
        ]),
      );
      expect(await h.pointModel.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_point_idempotency_key',
            key: { idempotency_key: 1 },
            unique: true,
            partialFilterExpression: {
              idempotency_key: { $type: 'string', $gt: '' },
            },
          }),
        ]),
      );

      // A second row for one member and Bangkok day, or a second Point for
      // one ledger key, is refused by the server itself (E11000).
      const dayKey = addDays(START_DAY, 3);
      const duplicateCheckin = await h.checkinModel.collection
        .insertOne({
          user_id: heavyOid,
          day_key: dayKey,
          cycle_id: dayKey,
          cycle_day: 1,
          streak_length: 1,
          points: 5,
          schedule_version: APPROVED_SCHEDULE_VERSION,
          point_idempotency_key: `daily_checkin:${heavy}:${dayKey}`,
        })
        .catch((e: unknown) => e);
      expect(duplicateCheckin).toMatchObject({ code: 11000 });
      const duplicatePoint = await h.pointModel.collection
        .insertOne({
          user_id: heavyOid,
          conversion_id: 0,
          point: 5,
          type: 'add',
          action: 'daily_checkin',
          idempotency_key: `daily_checkin:${heavy}:${dayKey}`,
        })
        .catch((e: unknown) => e);
      expect(duplicatePoint).toMatchObject({ code: 11000 });
      expect(
        await h.checkinModel.countDocuments({
          user_id: heavyOid,
          day_key: dayKey,
        }),
      ).toBe(1);
    });
  });

  describe('explain(): every hot filter uses an index', () => {
    it('claim/status: the member ledger read (latest 7 by day_key)', async () => {
      noCollscan(
        await planStages(
          h.checkinModel
            .find({ user_id: heavyOid })
            .sort({ day_key: -1 })
            .limit(7) as never,
        ),
      );
    });

    it('claim: the Point idempotency lookup (partial unique index)', async () => {
      noCollscan(
        await planStages(
          h.pointModel.findOne(
            pointLedgerKeyFilter(`daily_checkin:${heavy}:${today}`),
          ) as never,
        ),
      );
    });

    it('every filter a Day-7 claim and a status read actually send is index-served', async () => {
      // Capture the real filters instead of restating them, so a changed
      // query in the service is explained as it ships.
      const captured: Array<{
        model: string;
        filter: Record<string, unknown>;
      }> = [];
      const spies = (
        [
          ['checkins', h.checkinModel],
          ['points', h.pointModel],
          ['users', h.userModel],
        ] as const
      ).flatMap(([name, model]) =>
        (['find', 'findOne', 'countDocuments', 'updateOne'] as const).map(
          (method) => {
            const target = model as unknown as Record<
              string,
              (...a: unknown[]) => unknown
            >;
            const original = target[method].bind(model);
            return jest
              .spyOn(target, method)
              .mockImplementation((filter: unknown, ...rest: unknown[]) => {
                captured.push({
                  model: name,
                  filter: filter as Record<string, unknown>,
                });
                return original(filter, ...rest);
              });
          },
        ),
      );
      const member = await h.member();
      const day = addDays(today, 20);
      await h.seedRun(member, addDays(day, -1), 6);
      try {
        const res = await h.service.claim(member, bangkokNoon(day));
        expect(res.granted).toMatchObject({
          cycle_day: 7,
          points: 50,
          coupon_issued: false,
        });
        await h.service.getStatus(member, bangkokNoon(day));
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }

      const models = {
        checkins: h.checkinModel,
        points: h.pointModel,
        users: h.userModel,
      } as const;
      expect(captured.map((c) => c.model)).toEqual(
        expect.arrayContaining(['checkins', 'points', 'users']),
      );
      for (const { model, filter } of captured) {
        const stages = await planStages(
          (
            models[
              model as keyof typeof models
            ] as unknown as mongoose.Model<unknown>
          )
            .find(filter)
            .limit(1) as never,
        );
        expect({
          model,
          filter,
          collscan: stages.includes('COLLSCAN'),
        }).toEqual({
          model,
          filter,
          collscan: false,
        });
      }
    });

    it('PDPA export and erasure filter', async () => {
      noCollscan(
        await planStages(
          h.checkinModel
            .find({ user_id: heavyOid })
            .sort({ day_key: 1 }) as never,
        ),
      );
    });
  });

  describe('time budgets with 1000 days of history', () => {
    it('status reads the whole card well inside 250 ms', async () => {
      const started = performance.now();
      const status = await h.service.getStatus(heavy, bangkokNoon(today));
      const elapsed = performance.now() - started;
      expect(status.cycle.current_day).toBe((HISTORY_DAYS % 7) + 1);
      expect(status.cycle.streak_length).toBe(HISTORY_DAYS);
      expect(elapsed).toBeLessThan(timeBudget(250));
    });

    it('a claim on top of 1000 days commits well inside 500 ms and continues the streak', async () => {
      const started = performance.now();
      const res = await h.service.claim(heavy, bangkokNoon(today));
      const elapsed = performance.now() - started;
      expect(res.granted.streak_length).toBe(HISTORY_DAYS + 1);
      // 1000 % 7 = 6, so today is a Day 7: points only in production.
      expect(res.granted.cycle_day).toBe(7);
      expect(res.granted.points).toBe(50);
      expect(res.granted.coupon_issued).toBe(false);
      expect(elapsed).toBeLessThan(timeBudget(500));
    });

    it('the PDPA export of 1000+ rows returns inside 1000 ms and only this member', async () => {
      const started = performance.now();
      const exported = await h.memberData.gatherForUser(heavy);
      const elapsed = performance.now() - started;
      expect(Object.keys(exported)).toEqual(['dailyCheckins']);
      expect(exported.dailyCheckins).toHaveLength(HISTORY_DAYS + 1);
      // Allowlisted fields only: no ledger keys or member ids.
      const raw = JSON.stringify(exported);
      expect(raw).not.toContain('daily_checkin:');
      expect(raw).not.toContain(heavy);
      expect(elapsed).toBeLessThan(timeBudget(1000));
    });
  });

  describe('PDPA erasure stays inside one member', () => {
    it('purging member B removes B only; member A keeps every row', async () => {
      const memberA = await h.member();
      const memberB = await h.member();
      const day = addDays(today, 5);
      for (const userHex of [memberA, memberB]) {
        await h.seedRun(userHex, addDays(day, -1), 6);
        await h.service.claim(userHex, bangkokNoon(day));
      }
      const beforeA = await h.counts(memberA);
      expect(beforeA).toEqual({ checkins: 7, points: 1 });

      const purged = await h.memberData.purgeForUser(
        new Types.ObjectId(memberB),
      );
      expect(purged).toEqual({ checkins: 7 });

      expect(await h.counts(memberA)).toEqual(beforeA);
      // Check-ins go; the Point rows they granted follow the account's
      // existing ledger rule and are not touched here.
      expect(await h.counts(memberB)).toEqual({ checkins: 0, points: 1 });
      const exportB = await h.memberData.gatherForUser(memberB);
      expect(exportB).toEqual({ dailyCheckins: [] });
      for (const bad of ['', 'not-an-id', '{"$gt":""}']) {
        expect(await h.memberData.gatherForUser(bad)).toEqual({
          dailyCheckins: [],
        });
      }
    });
  });
});
