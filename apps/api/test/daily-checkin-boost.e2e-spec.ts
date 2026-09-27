import { ConflictException, ForbiddenException } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import { RewardedAdsSsvError } from '../src/ads/rewarded-ads-ssv';
import { RewardedAdsService } from '../src/ads/rewarded-ads.service';
import { PointService } from '../src/point/point.service';
import {
  APPROVED_POINTS,
  addDays,
  bangkokMidnight,
  bangkokNoon,
  connect,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  settleAll,
  snapshotEnv,
  type EnvSnapshot,
  type Harness,
} from './daily-checkin-e2e-harness';
import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * The Daily Rewards ad boost (D4) against a REAL replica set: the real
 * `RewardedAdsService` permit/SSV flow, the real `PointService` ledger
 * writer (idempotent upsert on `ssv:{transaction_id}`), and the real permit
 * indexes, including the partial unique "one consumed boost per member per
 * Bangkok day" fence. Only the AdMob signature check is stubbed: the
 * "query string" is the already-verified payload.
 *
 * Must hold: base + boost for one member and one Bangkok day never exceeds
 * 50, whatever mix of duplicate, replayed and racing callbacks arrives.
 *
 * Runs only when MONGO_URI is a loopback URI, in a per-run database
 * (local-mongo-e2e.ts).
 */
const suite = describeLocalMongo;
// Hundreds of real transactions per test: allow for a busy shared host.
jest.setTimeout(120_000);

const CAP = 50;
const BASE_DAY = '2027-01-10';

type Payload = { custom_data: string; transaction_id: string; user_id: string };

suite('Daily Rewards ad boost — real Mongo stress', () => {
  let connection: mongoose.Connection;
  let h: Harness;
  let env: EnvSnapshot;
  let ads: RewardedAdsService;
  let txn = 0;

  beforeAll(async () => {
    env = snapshotEnv();
    connection = await connect(perRunDatabaseUri('dc_boost'));
    h = await makeHarness(connection, 'dc_boost');
    const pointService = new PointService(
      h.userModel,
      h.pointModel,
      null as never, // conversionModel: unused by addPointsToUser
      null as never, // offerModel
      { capture: async () => undefined } as never,
      null as never, // questModel
      null as never, // socialRewardModel
      null as never, // deeplinkModel
      null as never, // membershipTierModel
      null as never, // questMediaWrite
      null as never, // questEconomicMutationPolicy
      h.adminActivity,
      null as never, // referralPayoutModel
    );
    const ssv = {
      verify: async (queryString: string) => ({
        key_id: 'e2e',
        ...(JSON.parse(queryString) as Payload),
      }),
    };
    ads = new RewardedAdsService(
      h.permitModel,
      pointService,
      ssv as never,
      h.service,
    );
  });

  afterAll(async () => {
    await h?.drop();
    await dropPerRunDatabase(connection);
    await connection?.close();
    restoreEnv(env);
  });

  beforeEach(() => {
    enableDailyRewards();
    process.env.DAILY_CHECKIN_COUPON_ENABLED = '0';
  });

  const nextTxn = () => `txn-${Date.now()}-${(txn += 1)}`;

  function ssv(permitId: string, userHex: string, transactionId = nextTxn()) {
    return JSON.stringify({
      custom_data: permitId,
      transaction_id: transactionId,
      user_id: userHex,
    });
  }

  /** Base points + boost points the member earned for `dayKey`. */
  async function dayTotal(userHex: string, dayKey: string) {
    const user_id = new Types.ObjectId(userHex);
    const row = await h.checkinModel
      .findOne({ user_id, day_key: dayKey })
      .lean();
    const base = row
      ? Number(
          (
            await h.pointModel
              .findOne({ idempotency_key: row.point_idempotency_key })
              .lean()
          )?.point ?? 0,
        )
      : 0;
    const consumed = await h.permitModel
      .find({ user_id, day_key: dayKey, status: 'consumed' })
      .lean();
    let boost = 0;
    for (const permit of consumed) {
      const minted = await h.pointModel
        .findOne({ idempotency_key: permit.point_idempotency_key })
        .lean();
      boost += Number(minted?.point ?? 0);
    }
    const boostRows = await h.pointModel.countDocuments({
      user_id,
      action: 'daily_checkin_boost',
    });
    return { base, boost, total: base + boost, boostRows };
  }

  /** A member whose claim today lands on cycle day `cycleDay`. */
  async function memberOnDay(cycleDay: number, today: string) {
    const userHex = await h.member();
    if (cycleDay > 1)
      await h.seedRun(userHex, addDays(today, -1), cycleDay - 1);
    const res = await h.service.claim(userHex, bangkokNoon(today));
    expect(res.granted.cycle_day).toBe(cycleDay);
    return userHex;
  }

  it('pays min(base, 50 - base) on every schedule day and never lets a day exceed 50', async () => {
    const today = BASE_DAY;
    for (let cycleDay = 1; cycleDay <= 7; cycleDay += 1) {
      const userHex = await memberOnDay(cycleDay, today);
      const base = APPROVED_POINTS[cycleDay - 1];
      const expectedBoost = Math.min(base, CAP - base);
      const now = bangkokNoon(today);
      if (expectedBoost === 0) {
        await expect(
          ads.issuePermit(userHex, 'daily_checkin_boost', now),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(await dayTotal(userHex, today)).toMatchObject({ total: base });
        continue;
      }
      const permit = await ads.issuePermit(userHex, 'daily_checkin_boost', now);
      const res = await ads.handleSsv({
        queryString: ssv(permit.permitId, userHex),
        now,
      });
      expect(res).toEqual({ ok: true, minted: true });
      const total = await dayTotal(userHex, today);
      expect(total).toMatchObject({ base, boost: expectedBoost, boostRows: 1 });
      expect(total.total).toBeLessThanOrEqual(CAP);
    }
  });

  it('refuses a boost permit before today is claimed', async () => {
    const userHex = await h.member();
    await expect(
      ads.issuePermit(userHex, 'daily_checkin_boost', bangkokNoon(BASE_DAY)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(
      await h.permitModel.countDocuments({
        user_id: new Types.ObjectId(userHex),
      }),
    ).toBe(0);
  });

  it('100 parallel permit requests hand out one permit', async () => {
    const today = addDays(BASE_DAY, 1);
    const userHex = await memberOnDay(2, today);
    const now = bangkokNoon(today);
    const { fulfilled, rejected } = await settleAll(
      Array.from({ length: 100 }, () =>
        ads.issuePermit(userHex, 'daily_checkin_boost', now),
      ),
    );
    expect(rejected).toEqual([]);
    expect(new Set(fulfilled.map((p) => p.permitId)).size).toBe(1);
    expect(
      await h.permitModel.countDocuments({
        user_id: new Types.ObjectId(userHex),
      }),
    ).toBe(1);
  });

  it('100 parallel deliveries of the SAME ad transaction mint the boost once', async () => {
    const today = addDays(BASE_DAY, 2);
    const userHex = await memberOnDay(3, today);
    const now = bangkokNoon(today);
    const permit = await ads.issuePermit(userHex, 'daily_checkin_boost', now);
    const query = ssv(permit.permitId, userHex);

    const { fulfilled, rejected } = await settleAll(
      Array.from({ length: 100 }, () =>
        ads.handleSsv({ queryString: query, now }),
      ),
    );

    expect(rejected).toEqual([]);
    expect(fulfilled.every((r) => r.ok)).toBe(true);
    expect(fulfilled.filter((r) => r.minted && !r.replay)).toHaveLength(1);
    expect(await dayTotal(userHex, today)).toEqual({
      base: 15,
      boost: 15,
      total: 30,
      boostRows: 1,
    });
  });

  it('100 parallel deliveries with DIFFERENT ad transactions for one permit mint once', async () => {
    const today = addDays(BASE_DAY, 3);
    const userHex = await memberOnDay(5, today);
    const now = bangkokNoon(today);
    const permit = await ads.issuePermit(userHex, 'daily_checkin_boost', now);

    const { fulfilled, rejected } = await settleAll(
      Array.from({ length: 100 }, () =>
        ads.handleSsv({ queryString: ssv(permit.permitId, userHex), now }),
      ),
    );

    expect(rejected).toEqual([]);
    expect(fulfilled.filter((r) => r.minted)).toHaveLength(1);
    const total = await dayTotal(userHex, today);
    expect(total).toEqual({ base: 25, boost: 25, total: 50, boostRows: 1 });
  });

  it('a replayed or duplicate ad token after the boost is consumed never pays again, and no second permit is issued that day', async () => {
    const today = addDays(BASE_DAY, 4);
    const userHex = await memberOnDay(4, today);
    const now = bangkokNoon(today);
    const permit = await ads.issuePermit(userHex, 'daily_checkin_boost', now);
    const firstTxn = nextTxn();
    await ads.handleSsv({
      queryString: ssv(permit.permitId, userHex, firstTxn),
      now,
    });

    // Replay of the same token: acknowledged as a replay, no new row.
    const replay = await ads.handleSsv({
      queryString: ssv(permit.permitId, userHex, firstTxn),
      now,
    });
    expect(replay).toEqual({ ok: true, minted: true, replay: true });
    // A different token on the consumed permit.
    const other = await ads.handleSsv({
      queryString: ssv(permit.permitId, userHex),
      now,
    });
    expect(other).toEqual({
      ok: true,
      minted: false,
      reason: 'permit_consumed',
    });
    // A second boost permit the same day.
    await expect(
      ads.issuePermit(userHex, 'daily_checkin_boost', now),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(await dayTotal(userHex, today)).toEqual({
      base: 20,
      boost: 20,
      total: 40,
      boostRows: 1,
    });
  });

  it('a callback landing after Bangkok midnight pays the day it was earned on, and the next day keeps its own cap', async () => {
    const dayD = addDays(BASE_DAY, 5);
    const userHex = await memberOnDay(1, dayD);
    const lateD = new Date(
      bangkokMidnight(addDays(dayD, 1)).getTime() - 5 * 60_000,
    );
    const permitD = await ads.issuePermit(
      userHex,
      'daily_checkin_boost',
      lateD,
    );

    // 00:01 on D+1: the member claims D+1 while the D permit is in flight.
    const earlyNext = new Date(
      bangkokMidnight(addDays(dayD, 1)).getTime() + 60_000,
    );
    const claimNext = await h.service.claim(userHex, earlyNext);
    expect(claimNext.granted).toMatchObject({ cycle_day: 2, points: 10 });
    // The in-flight D permit blocks a D+1 boost permit (never repurposed).
    await expect(
      ads.issuePermit(userHex, 'daily_checkin_boost', earlyNext),
    ).rejects.toBeInstanceOf(ConflictException);

    const lateCallback = await ads.handleSsv({
      queryString: ssv(permitD.permitId, userHex),
      now: new Date(earlyNext.getTime() + 60_000),
    });
    expect(lateCallback).toEqual({ ok: true, minted: true });

    const permitNext = await ads.issuePermit(
      userHex,
      'daily_checkin_boost',
      new Date(earlyNext.getTime() + 120_000),
    );
    await ads.handleSsv({
      queryString: ssv(permitNext.permitId, userHex),
      now: new Date(earlyNext.getTime() + 180_000),
    });

    const totalD = await dayTotal(userHex, dayD);
    const totalNext = await dayTotal(userHex, addDays(dayD, 1));
    expect(totalD).toMatchObject({ base: 5, boost: 5, total: 10 });
    expect(totalNext).toMatchObject({ base: 10, boost: 10, total: 20 });
  });

  it('an expired permit never mints', async () => {
    const today = addDays(BASE_DAY, 7);
    const userHex = await memberOnDay(2, today);
    const now = bangkokNoon(today);
    const permit = await ads.issuePermit(userHex, 'daily_checkin_boost', now);
    const res = await ads.handleSsv({
      queryString: ssv(permit.permitId, userHex),
      now: new Date(now.getTime() + 15 * 60_000),
    });
    expect(res).toEqual({ ok: true, minted: false, reason: 'expired' });
    expect(await dayTotal(userHex, today)).toMatchObject({
      boost: 0,
      boostRows: 0,
    });
  });

  it('a callback naming another member for this permit is refused and mints nothing (IDOR)', async () => {
    const today = addDays(BASE_DAY, 8);
    const victim = await memberOnDay(2, today);
    const attacker = await memberOnDay(2, today);
    const now = bangkokNoon(today);
    const permit = await ads.issuePermit(victim, 'daily_checkin_boost', now);

    await expect(
      ads.handleSsv({ queryString: ssv(permit.permitId, attacker), now }),
    ).rejects.toBeInstanceOf(RewardedAdsSsvError);
    expect(await dayTotal(victim, today)).toMatchObject({ boost: 0 });
    expect(await dayTotal(attacker, today)).toMatchObject({ boost: 0 });
    const stored = await h.permitModel
      .findOne({ permit_id: permit.permitId })
      .lean();
    expect(stored?.status).toBe('issued');
  });

  it('the Daily Rewards kill switch stops boost mints and permits', async () => {
    const today = addDays(BASE_DAY, 9);
    const userHex = await memberOnDay(2, today);
    const now = bangkokNoon(today);
    const permit = await ads.issuePermit(userHex, 'daily_checkin_boost', now);
    process.env.DAILY_CHECKIN_ENABLED = '0';

    const res = await ads.handleSsv({
      queryString: ssv(permit.permitId, userHex),
      now,
    });
    expect(res).toEqual({ ok: true, minted: false, reason: 'disabled' });
    await expect(
      ads.issuePermit(userHex, 'daily_checkin_boost', now),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(await dayTotal(userHex, today)).toMatchObject({
      boost: 0,
      boostRows: 0,
    });
  });

  it('interleaved stress: 30 members, each racing permits and 20 mixed callbacks, never exceed 50 on any day', async () => {
    const today = addDays(BASE_DAY, 12);
    const now = bangkokNoon(today);
    const members = await Promise.all(
      Array.from({ length: 30 }, (_, i) => memberOnDay((i % 6) + 1, today)),
    );
    const permits = await Promise.all(
      members.map(async (userHex) => {
        const racing = await settleAll(
          Array.from({ length: 5 }, () =>
            ads.issuePermit(userHex, 'daily_checkin_boost', now),
          ),
        );
        return { userHex, permitId: racing.fulfilled[0]?.permitId };
      }),
    );
    const sharedTxn = new Map(permits.map((p) => [p.userHex, nextTxn()]));
    const callbacks = permits.flatMap(({ userHex, permitId }) =>
      Array.from({ length: 20 }, (_, i) =>
        ads.handleSsv({
          queryString: ssv(
            permitId as string,
            userHex,
            i % 2 === 0 ? sharedTxn.get(userHex) : nextTxn(),
          ),
          now,
        }),
      ),
    );
    callbacks.sort(() => Math.random() - 0.5);
    const { rejected } = await settleAll(callbacks);
    expect(rejected).toEqual([]);

    for (const userHex of members) {
      const total = await dayTotal(userHex, today);
      expect(total.boostRows).toBe(1);
      expect(total.total).toBeLessThanOrEqual(CAP);
      expect(total.boost).toBe(Math.min(total.base, CAP - total.base));
    }
  });
});
