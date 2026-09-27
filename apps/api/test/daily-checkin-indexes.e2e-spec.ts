import mongoose, { Types } from 'mongoose';
import type { Query } from 'mongoose';

import { DAILY_CHECKIN_BOOST_PLACEMENT_ID } from '@gogocash/contracts';
import { pointLedgerKeyFilter } from '../src/point/point-ledger-idempotency';
import {
  activeDailyCheckinCouponFilter,
  dailyCheckinCouponSourceKeyFilter,
} from '../src/withdraw/daily-checkin-coupon-issuer';
import {
  addDays,
  bangkokMidnight,
  bangkokNoon,
  connect,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  snapshotEnv,
  timeBudget,
  type EnvSnapshot,
  type Harness,
} from './daily-checkin-e2e-harness';
import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * Daily Rewards hot paths on a REAL replica set with realistic volume: every
 * query a claim, a status read, the boost, the budget alert and the PDPA
 * export/erasure send is explained on the real collection with the real
 * declared indexes, and must be served by an index (IXSCAN), never a
 * collection scan. Plus time budgets for a member with 1000 days of history,
 * and the PDPA export/erasure staying inside one member (IDOR).
 *
 * The filters below are the production filters, built the way the service
 * builds them. Runs only when MONGO_URI is a loopback URI, in a per-run
 * database (local-mongo-e2e.ts).
 */
const suite = describeLocalMongo;
// Hundreds of real transactions per test: allow for a busy shared host.
jest.setTimeout(120_000);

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
  let connection: mongoose.Connection;
  let h: Harness;
  let env: EnvSnapshot;
  let heavy: string;
  let heavyOid: Types.ObjectId;
  let today: string;

  beforeAll(async () => {
    env = snapshotEnv();
    enableDailyRewards();
    connection = await connect(perRunDatabaseUri('dc_index'));
    h = await makeHarness(connection, 'dc_index');

    heavy = await h.member();
    heavyOid = new Types.ObjectId(heavy);
    today = addDays(START_DAY, HISTORY_DAYS);

    // 1000 consecutive days for one member (142 full cycles and change) with
    // a Point row per day, a coupon per completed cycle, and a boost permit
    // per day, plus 5000 check-ins for 200 other members as background.
    const checkins = [];
    const points = [];
    const coupons = [];
    const permits = [];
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
        schedule_version: '5-10-15-20-25-35-50',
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
      permits.push({
        permit_id: `perm-${heavy}-${i}`,
        user_id: heavyOid,
        placement_id: DAILY_CHECKIN_BOOST_PLACEMENT_ID,
        status: 'consumed',
        day_key: dayKey,
        expires_at: bangkokNoon(dayKey),
        boost_points: 5,
        ssv_transaction_id: `txn-${heavy}-${i}`,
      });
      if (cycleDay === 7) {
        coupons.push({
          code: `FREEWD${String(i).padStart(10, '0')}`,
          name: 'Free withdrawal (Daily Rewards)',
          discount_mode: 'waive',
          discount_value: 0,
          currency: 'THB',
          start_at: bangkokNoon(dayKey),
          end_at: bangkokNoon(addDays(dayKey, 30)),
          disabled: false,
          quantity: 1,
          quantity_used: 1,
          assigned_user_id: heavyOid,
          source: 'daily_checkin',
          source_key: `daily_checkin:${heavy}:${cycleId}`,
          createdAt: bangkokNoon(dayKey),
        });
      }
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
          schedule_version: '5-10-15-20-25-35-50',
          point_idempotency_key: `daily_checkin:${other.toHexString()}:${dayKey}`,
          createdAt: bangkokNoon(dayKey),
        });
      }
      // Admin-authored coupons have no source / assignee.
      coupons.push({
        code: `ADMIN${m}X${Date.now()}`,
        name: 'admin',
        discount_mode: 'fixed',
        discount_value: 10,
        currency: 'THB',
        start_at: bangkokNoon(START_DAY),
        end_at: bangkokNoon(today),
        disabled: false,
        quantity_used: 0,
        createdAt: bangkokNoon(START_DAY),
      });
    }
    await h.checkinModel.collection.insertMany(checkins);
    await h.pointModel.collection.insertMany(points);
    await h.couponModel.collection.insertMany(coupons);
    await h.permitModel.collection.insertMany(permits);
  }, 120_000);

  afterAll(async () => {
    await h?.drop();
    await dropPerRunDatabase(connection);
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

    it('claim: the coupon source_key replay lookup (partial unique index)', async () => {
      noCollscan(
        await planStages(
          h.couponModel.findOne(
            dailyCheckinCouponSourceKeyFilter(
              `daily_checkin:${heavy}:${today}`,
            ),
          ) as never,
        ),
      );
    });

    it('every filter a Day-7 claim and a status read actually send is index-served', async () => {
      // Capture the real filters instead of restating them, so a changed
      // query in the service or the issuer is explained as it ships.
      const captured: Array<{
        model: string;
        filter: Record<string, unknown>;
      }> = [];
      const spies = (
        [
          ['checkins', h.checkinModel],
          ['points', h.pointModel],
          ['coupons', h.couponModel],
          ['permits', h.permitModel],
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
        expect(res.granted.coupon_issued).toBe(true);
        await h.service.getStatus(member, bangkokNoon(day));
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }

      const models = {
        checkins: h.checkinModel,
        points: h.pointModel,
        coupons: h.couponModel,
        permits: h.permitModel,
      } as const;
      expect(captured.map((c) => c.model)).toEqual(
        expect.arrayContaining(['checkins', 'points', 'coupons', 'permits']),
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

    it('claim/status: the active-coupon read', async () => {
      noCollscan(
        await planStages(
          h.couponModel
            .findOne(activeDailyCheckinCouponFilter(heavyOid, new Date()))
            .sort({ end_at: 1 }) as never,
        ),
      );
    });

    it('status: the latest-coupon read', async () => {
      noCollscan(
        await planStages(
          h.couponModel
            .findOne({ assigned_user_id: heavyOid, source: 'daily_checkin' })
            .sort({ createdAt: -1 }) as never,
        ),
      );
    });

    it('D8 alert: the per-Bangkok-day coupon count', async () => {
      const dayEnd = bangkokMidnight(addDays(today, 1));
      const filter = {
        source: 'daily_checkin',
        createdAt: {
          $gte: new Date(dayEnd.getTime() - 86_400_000),
          $lt: dayEnd,
        },
      };
      noCollscan(await planStages(h.couponModel.find(filter) as never));
      const agg = await h.couponModel
        .aggregate([{ $match: filter }, { $count: 'n' }])
        .explain('queryPlanner');
      noCollscan(stagesOf(winningPlan(agg)));
    });

    it('boost: the consumed-today read and count', async () => {
      const filter = {
        user_id: heavyOid,
        day_key: today,
        placement_id: DAILY_CHECKIN_BOOST_PLACEMENT_ID,
        status: 'consumed',
      };
      noCollscan(await planStages(h.permitModel.findOne(filter) as never));
    });

    it('boost: the outstanding-permit read', async () => {
      noCollscan(
        await planStages(
          h.permitModel.findOne({
            user_id: heavyOid,
            status: 'issued',
            expires_at: { $gt: new Date() },
          }) as never,
        ),
      );
    });

    it('PDPA export and erasure filters', async () => {
      noCollscan(
        await planStages(
          h.checkinModel
            .find({ user_id: heavyOid })
            .sort({ day_key: 1 }) as never,
        ),
      );
      noCollscan(
        await planStages(
          h.couponModel
            .find({ assigned_user_id: heavyOid, source: 'daily_checkin' })
            .sort({ createdAt: 1 }) as never,
        ),
      );
      noCollscan(
        await planStages(
          h.couponModel.find({
            assigned_user_id: heavyOid,
            source: 'daily_checkin',
            quantity_used: { $lt: 1 },
          }) as never,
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
      // 1000 % 7 = 6, so today is a Day 7: every earlier coupon is used, so
      // this cycle's coupon is issued too.
      expect(res.granted.cycle_day).toBe(7);
      expect(res.granted.coupon_issued).toBe(true);
      expect(elapsed).toBeLessThan(timeBudget(500));
    });

    it('the PDPA export of 1000+ rows returns inside 1000 ms and only this member', async () => {
      const started = performance.now();
      const exported = await h.memberData.gatherForUser(heavy);
      const elapsed = performance.now() - started;
      expect(exported.dailyCheckins).toHaveLength(HISTORY_DAYS + 1);
      // 142 seeded cycles plus the one the claim above completed.
      expect(exported.dailyCheckinCoupons).toHaveLength(
        Math.floor(HISTORY_DAYS / 7) + 1,
      );
      // Allowlisted fields only: no codes, keys or member ids.
      const raw = JSON.stringify(exported);
      expect(raw).not.toContain('FREEWD');
      expect(raw).not.toContain('daily_checkin:');
      expect(raw).not.toContain(heavy);
      expect(elapsed).toBeLessThan(timeBudget(1000));
    });
  });

  describe('PDPA erasure stays inside one member', () => {
    it('purging member B removes B only; member A keeps every row and coupon', async () => {
      const memberA = await h.member();
      const memberB = await h.member();
      const day = addDays(today, 5);
      for (const userHex of [memberA, memberB]) {
        await h.seedRun(userHex, addDays(day, -1), 6);
        await h.service.claim(userHex, bangkokNoon(day));
      }
      const beforeA = await h.counts(memberA);
      expect(beforeA).toMatchObject({ checkins: 7, coupons: 1 });

      const purged = await h.memberData.purgeForUser(
        new Types.ObjectId(memberB),
      );
      expect(purged).toEqual({ checkins: 7, coupons: 1 });

      expect(await h.counts(memberA)).toEqual(beforeA);
      expect(await h.counts(memberB)).toMatchObject({
        checkins: 0,
        coupons: 0,
      });
      const exportB = await h.memberData.gatherForUser(memberB);
      expect(exportB).toEqual({ dailyCheckins: [], dailyCheckinCoupons: [] });
      for (const bad of ['', 'not-an-id', '{"$gt":""}']) {
        expect(await h.memberData.gatherForUser(bad)).toEqual({
          dailyCheckins: [],
          dailyCheckinCoupons: [],
        });
      }
    });
  });
});
