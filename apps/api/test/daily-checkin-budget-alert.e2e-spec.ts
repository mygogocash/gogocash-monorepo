import mongoose, { Types } from 'mongoose';

import { DailyCheckinCouponBudgetAlert } from '../src/daily-checkin/daily-checkin-coupon-budget-alert';
import { bangkokDayKey, nextBangkokDayStart } from '../src/utils/bangkok-day';
import {
  addDays,
  bangkokMidnight,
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
 * D8 coupon budget alert against a REAL replica set: the real claim path,
 * the real `DailyCheckinCouponBudgetAlert` counting real
 * `withdraw_fee_coupons` rows, and the real `OpsAlertService` ledger
 * (`opsalertdeliveries`, unique idempotency key). Only the mail transport is
 * a counter. What must hold: more than DAILY_CHECKIN_COUPON_DAILY_ALERT
 * (default 50) coupons in one Bangkok day sends ONE email, however many
 * claims cross the line at once and however many API instances see it.
 *
 * Runs only when MONGO_URI is a loopback URI, in a per-run database
 * (local-mongo-e2e.ts). Every test uses its own harness, so each
 * Bangkok-day tally starts at zero.
 */
const suite = describeLocalMongo;
// Hundreds of real transactions per test: allow for a busy shared host.
jest.setTimeout(120_000);

const EVENT = 'ops.rewards.daily_checkin_coupon_budget';

suite('Daily Rewards D8 coupon budget alert — real Mongo', () => {
  let connection: mongoose.Connection;
  let env: EnvSnapshot;
  const harnesses: Harness[] = [];

  beforeAll(async () => {
    env = snapshotEnv();
    connection = await connect(perRunDatabaseUri('dc_budget'));
  });

  afterAll(async () => {
    for (const h of harnesses) await h.drop();
    await dropPerRunDatabase(connection);
    await connection?.close();
    restoreEnv(env);
  });

  beforeEach(() => {
    enableDailyRewards();
  });

  async function fresh(label: string): Promise<Harness> {
    const h = await makeHarness(connection, label);
    harnesses.push(h);
    return h;
  }

  /**
   * The real clock, moved past Bangkok midnight if it is about to strike: the
   * alert tallies by the coupon's wall-clock `createdAt`, so a claim-driven
   * test must not straddle a Bangkok day.
   */
  async function safeNow(): Promise<Date> {
    const now = new Date();
    const toMidnight = nextBangkokDayStart(now).getTime() - now.getTime();
    if (toMidnight < 30_000) {
      await new Promise((resolve) => setTimeout(resolve, toMidnight + 250));
    }
    return new Date();
  }

  /** Members on Day 6 yesterday, so a claim today is their Day 7. */
  async function day6Members(h: Harness, count: number, today: string) {
    const members = await Promise.all(
      Array.from({ length: count }, () => h.member()),
    );
    await Promise.all(
      members.map((userHex) => h.seedRun(userHex, addDays(today, -1), 6)),
    );
    return members;
  }

  /** Awaits every fire-and-forget `recordIssued` the claims started. */
  async function drain(spy: jest.SpyInstance): Promise<void> {
    await Promise.all(
      spy.mock.results.map((result) => result.value as Promise<void>),
    );
  }

  it('stays quiet through exactly 50 coupons and sends one email at the 51st, then never again that day', async () => {
    const h = await fresh('dc_budget_seq');
    const spy = jest.spyOn(h.budget, 'recordIssued');
    const dispatch = jest.spyOn(h.opsAlerts, 'dispatch');
    const now = await safeNow();
    const today = bangkokDayKey(now);
    const members = await day6Members(h, 60, today);

    for (const userHex of members.slice(0, 50)) {
      const res = await h.service.claim(userHex, now);
      expect(res.granted.coupon_issued).toBe(true);
    }
    await drain(spy);
    expect(spy).toHaveBeenCalledTimes(50);
    expect(dispatch).not.toHaveBeenCalled();
    expect(await h.deliveryModel.countDocuments({})).toBe(0);

    await h.service.claim(members[50], now);
    await drain(spy);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].subject).toContain('51');

    for (const userHex of members.slice(51)) {
      await h.service.claim(userHex, now);
    }
    await drain(spy);
    // Not per request: this process stops asking once today is alerted.
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(h.sent).toHaveLength(1);
    const deliveries = await h.deliveryModel.find({}).lean();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      event_key: EVENT,
      idempotency_key: `${EVENT}:email:daily-checkin-coupon-budget:${today}`,
      status: 'sent',
    });
    expect(
      await h.couponModel.countDocuments({ source: 'daily_checkin' }),
    ).toBe(60);
  });

  it('120 concurrent Day-7 claims crossing the line send exactly one email', async () => {
    const h = await fresh('dc_budget_par');
    const spy = jest.spyOn(h.budget, 'recordIssued');
    const now = await safeNow();
    const members = await day6Members(h, 120, bangkokDayKey(now));

    const { fulfilled, rejected } = await settleAll(
      members.map((userHex) => h.service.claim(userHex, now)),
    );
    await drain(spy);

    expect(rejected).toEqual([]);
    expect(fulfilled.every((r) => r.granted.coupon_issued)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(120);
    expect(h.sent).toHaveLength(1);
    expect(await h.deliveryModel.countDocuments({})).toBe(1);
  });

  it('three API instances (separate in-process caches) still send one email between them', async () => {
    const h = await fresh('dc_budget_multi');
    const now = await safeNow();
    const today = bangkokDayKey(now);
    const members = await day6Members(h, 55, today);
    for (const userHex of members) await h.service.claim(userHex, now);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const baseline = h.sent.length;
    expect(baseline).toBe(1);

    // Two more instances that have never seen today's alert.
    const instances = [
      new DailyCheckinCouponBudgetAlert(h.couponModel, h.opsAlerts),
      new DailyCheckinCouponBudgetAlert(h.couponModel, h.opsAlerts),
    ];
    await Promise.all(
      instances.flatMap((instance) =>
        Array.from({ length: 50 }, () => instance.recordIssued(now)),
      ),
    );
    expect(h.sent).toHaveLength(1);
    expect(await h.deliveryModel.countDocuments({})).toBe(1);
  });

  it('counts only the Bangkok day of the claim: 23:59:59.999 belongs to yesterday, 00:00:00.000 to today', async () => {
    const h = await fresh('dc_budget_edge');
    const today = '2026-10-15';
    const midnight = bangkokMidnight(today);
    const endOfToday = new Date(
      bangkokMidnight(addDays(today, 1)).getTime() - 1,
    );
    const coupon = (createdAt: Date, i: number) => ({
      code: `EDGE${createdAt.getTime()}${i}`,
      name: 'edge',
      discount_mode: 'waive',
      discount_value: 0,
      currency: 'THB',
      start_at: createdAt,
      end_at: new Date(createdAt.getTime() + 86_400_000),
      disabled: false,
      quantity: 1,
      quantity_used: 0,
      source: 'daily_checkin',
      source_key: `daily_checkin:${new Types.ObjectId().toHexString()}:${i}-${createdAt.getTime()}`,
      assigned_user_id: new Types.ObjectId(),
      createdAt,
      updatedAt: createdAt,
    });
    // 100 coupons one millisecond before today and 100 at tomorrow's first
    // millisecond: neither may count toward today.
    await h.couponModel.collection.insertMany([
      ...Array.from({ length: 100 }, (_, i) =>
        coupon(new Date(midnight.getTime() - 1), i),
      ),
      ...Array.from({ length: 100 }, (_, i) =>
        coupon(bangkokMidnight(addDays(today, 1)), 1000 + i),
      ),
      // Admin-authored coupons (no source) never count either.
      ...Array.from({ length: 100 }, (_, i) => {
        const row = coupon(midnight, 2000 + i) as Record<string, unknown>;
        delete row.source;
        delete row.source_key;
        return row;
      }),
      // Exactly 50 inside today, at both edges.
      ...Array.from({ length: 25 }, (_, i) => coupon(midnight, 3000 + i)),
      ...Array.from({ length: 25 }, (_, i) => coupon(endOfToday, 4000 + i)),
    ]);

    await h.budget.recordIssued(midnight);
    await h.budget.recordIssued(endOfToday);
    expect(h.sent).toHaveLength(0);

    await h.couponModel.collection.insertOne(coupon(endOfToday, 5000));
    await h.budget.recordIssued(endOfToday);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].subject).toContain('51');
  });

  it('falls back to 50 when DAILY_CHECKIN_COUPON_DAILY_ALERT is not a positive integer, and honours a valid override', async () => {
    const today = '2026-10-20';
    const at = bangkokMidnight(today);
    const seed = async (h: Harness, n: number) =>
      h.couponModel.collection.insertMany(
        Array.from({ length: n }, (_, i) => ({
          code: `TH${i}X${Math.random().toString(36).slice(2, 10)}`,
          name: 'seed',
          discount_mode: 'waive',
          currency: 'THB',
          start_at: at,
          end_at: at,
          quantity: 1,
          quantity_used: 0,
          source: 'daily_checkin',
          createdAt: at,
        })),
      );

    // One harness; each case starts from an empty tally and ledger and a new
    // alert instance (a fresh process cache).
    const h = await fresh('dc_budget_threshold');
    const reset = async () => {
      await h.couponModel.deleteMany({});
      await h.deliveryModel.deleteMany({});
      h.sent.length = 0;
      return new DailyCheckinCouponBudgetAlert(h.couponModel, h.opsAlerts);
    };

    for (const bad of [
      'abc',
      '0',
      '-5',
      '1e3',
      '{"$gt":""}',
      '99999999999999999999',
    ]) {
      process.env.DAILY_CHECKIN_COUPON_DAILY_ALERT = bad;
      const budget = await reset();
      await seed(h, 50);
      await budget.recordIssued(at);
      expect({ bad, sent: h.sent.length }).toEqual({ bad, sent: 0 });
      await seed(h, 1);
      await budget.recordIssued(at);
      expect({ bad, sent: h.sent.length }).toEqual({ bad, sent: 1 });
    }

    process.env.DAILY_CHECKIN_COUPON_DAILY_ALERT = '3';
    const budget = await reset();
    await seed(h, 3);
    await budget.recordIssued(at);
    expect(h.sent).toHaveLength(0);
    await seed(h, 1);
    await budget.recordIssued(at);
    expect(h.sent).toHaveLength(1);
  });

  it('a mail outage never fails or rolls back the claim, and the next claim retries the alert', async () => {
    const h = await fresh('dc_budget_outage');
    process.env.DAILY_CHECKIN_COUPON_DAILY_ALERT = '1';
    const spy = jest.spyOn(h.budget, 'recordIssued');
    const now = await safeNow();
    const members = await day6Members(h, 3, bangkokDayKey(now));
    const dispatch = jest
      .spyOn(h.opsAlerts, 'dispatch')
      .mockResolvedValueOnce({ status: 'failed' });

    await h.service.claim(members[0], now);
    await h.service.claim(members[1], now);
    await drain(spy);
    // First crossing: dispatch failed before the ledger; nothing sent.
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(h.sent).toHaveLength(0);
    expect((await h.counts(members[1])).coupons).toBe(1);

    await h.service.claim(members[2], now);
    await drain(spy);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(h.sent).toHaveLength(1);
  });
});
