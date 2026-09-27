import {
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import { applyWithdrawFeeCouponDiscount } from '../src/withdraw/resolve-withdraw-fee';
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
 * Daily Rewards claim under stress, against a REAL replica set: real
 * `withTransaction`, real unique indexes, the real S10 coupon issuer and the
 * real admin audit append. The in-memory fake behind the unit specs was built
 * from the same assumptions as the implementation; only a real server proves
 * that 200 racing claims commit exactly one grant and that an abort leaves
 * nothing behind.
 *
 * Runs only when MONGO_URI names a loopback replica set (describe.skip
 * otherwise, so CI stays green), in a per-run database that is dropped
 * afterwards (local-mongo-e2e.ts).
 */
const suite = describeLocalMongo;
// Hundreds of real transactions per test: allow for a busy shared host.
jest.setTimeout(120_000);

const PARALLEL = 200;
const BASE_DAY = '2026-09-01';

suite('Daily Rewards claim — real Mongo stress', () => {
  let connection: mongoose.Connection;
  let h: Harness;
  let env: EnvSnapshot;

  beforeAll(async () => {
    env = snapshotEnv();
    connection = await connect(perRunDatabaseUri('dc_claim'));
    h = await makeHarness(connection, 'dc_claim');
  });

  afterAll(async () => {
    await h?.drop();
    await dropPerRunDatabase(connection);
    await connection?.close();
    restoreEnv(env);
  });

  beforeEach(() => {
    enableDailyRewards();
    h.capture.mockClear();
  });

  describe('exactly one grant per member per Bangkok day', () => {
    it(`${PARALLEL} parallel claims for one member and day commit one row, one Point, and answer the same grant`, async () => {
      const userHex = await h.member();
      const now = bangkokNoon(BASE_DAY);

      const { fulfilled, rejected } = await settleAll(
        Array.from({ length: PARALLEL }, () => h.service.claim(userHex, now)),
      );

      expect(rejected).toEqual([]);
      expect(fulfilled).toHaveLength(PARALLEL);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(1);
      for (const response of fulfilled) {
        expect(response.granted).toEqual({
          points: 5,
          cycle_day: 1,
          streak_length: 1,
          coupon_issued: false,
        });
        expect(response.day_key).toBe(BASE_DAY);
      }
      expect(await h.counts(userHex)).toEqual({
        checkins: 1,
        points: 1,
        coupons: 0,
        activity: 0,
      });
      expect(await h.pointsFor(userHex, 'daily_checkin')).toBe(5);
      // Analytics fire for the winner only.
      const granted = h.capture.mock.calls.filter(
        ([event]) => event === 'points_granted',
      );
      expect(granted).toHaveLength(1);
    });

    it('200 different members claiming at once all commit, inside a 10 s budget', async () => {
      const members = await Promise.all(
        Array.from({ length: PARALLEL }, () => h.member()),
      );
      const now = bangkokNoon(addDays(BASE_DAY, 1));
      const started = performance.now();
      const { fulfilled, rejected } = await settleAll(
        members.map((userHex) => h.service.claim(userHex, now)),
      );
      const elapsed = performance.now() - started;
      expect(rejected).toEqual([]);
      expect(fulfilled.every((r) => !r.replayed)).toBe(true);
      expect(
        await h.checkinModel.countDocuments({
          user_id: { $in: members.map((m) => new Types.ObjectId(m)) },
        }),
      ).toBe(PARALLEL);
      expect(elapsed).toBeLessThan(timeBudget(10_000));
    });

    it('interleaved claims for 40 members x 5 duplicates each grant each member exactly once', async () => {
      const members = await Promise.all(
        Array.from({ length: 40 }, () => h.member()),
      );
      const now = bangkokNoon(BASE_DAY);
      const calls = members.flatMap((userHex) =>
        Array.from({ length: 5 }, () => h.service.claim(userHex, now)),
      );
      // Shuffle so duplicates for one member interleave with other members.
      calls.sort(() => Math.random() - 0.5);

      const { fulfilled, rejected } = await settleAll(calls);

      expect(rejected).toEqual([]);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(members.length);
      for (const userHex of members) {
        const c = await h.counts(userHex);
        expect(c.checkins).toBe(1);
        expect(c.points).toBe(1);
      }
    });
  });

  describe('Day 7 coupon', () => {
    it(`${PARALLEL} parallel Day-7 claims mint exactly one coupon, one audit row and one Point`, async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 10);
      await h.seedRun(userHex, addDays(today, -1), 6);

      const { fulfilled, rejected } = await settleAll(
        Array.from({ length: PARALLEL }, () =>
          h.service.claim(userHex, bangkokNoon(today)),
        ),
      );

      expect(rejected).toEqual([]);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(1);
      for (const response of fulfilled) {
        expect(response.granted).toEqual({
          points: 50,
          cycle_day: 7,
          streak_length: 7,
          coupon_issued: true,
        });
        expect(response.coupon.status).toBe('active');
      }
      const codes = new Set(
        fulfilled.map((r) =>
          r.coupon.status === 'active' ? r.coupon.code : '',
        ),
      );
      expect(codes.size).toBe(1);
      const c = await h.counts(userHex);
      expect(c.coupons).toBe(1);
      expect(c.activity).toBe(1);
      expect(c.checkins).toBe(7);
      // Seeded rows carry no Point rows; only today's claim wrote one.
      expect(c.points).toBe(1);
      const row = await h.checkinModel
        .findOne({ user_id: new Types.ObjectId(userHex), day_key: today })
        .lean();
      const coupon = await h.couponModel
        .findOne({ assigned_user_id: new Types.ObjectId(userHex) })
        .lean();
      expect(String(row?.coupon_id)).toBe(String(coupon?._id));
      expect(coupon?.source_key).toBe(
        `daily_checkin:${userHex}:${row?.cycle_id}`,
      );
    });

    it('the issued coupon redeems only for its owner: another member, no member or a mangled id get "not owned" (IDOR)', async () => {
      const owner = await h.member();
      const stranger = await h.member();
      const today = addDays(BASE_DAY, 15);
      await h.seedRun(owner, addDays(today, -1), 6);
      await h.service.claim(owner, bangkokNoon(today));
      const doc = await h.couponModel
        .findOne({ assigned_user_id: new Types.ObjectId(owner) })
        .lean();
      expect(doc).toBeTruthy();
      const coupon = {
        _id: String(doc?._id),
        code: String(doc?.code),
        name: String(doc?.name),
        discount_mode: doc!.discount_mode,
        discount_value: Number(doc?.discount_value),
        currency: String(doc?.currency),
        disabled: Boolean(doc?.disabled),
        start_at: doc!.start_at,
        end_at: doc!.end_at,
        quantity: doc?.quantity,
        quantity_used: Number(doc?.quantity_used),
        unlimited_quantity: Boolean(doc?.unlimited_quantity),
        usage_per_user: Number(doc?.usage_per_user),
        applies_to: doc!.applies_to,
        assigned_user_id: String(doc?.assigned_user_id),
      };
      const apply = (userId: string | null | undefined) =>
        applyWithdrawFeeCouponDiscount({
          baseFee: 30,
          currency: 'THB',
          method: 'bank_transfer',
          coupon,
          userRedemptionCount: 0,
          userId,
          now: bangkokNoon(today),
        });

      expect(apply(owner)).toMatchObject({
        ok: true,
        finalFee: 0,
        discount: 30,
      });
      for (const other of [
        stranger,
        '',
        null,
        undefined,
        owner.toUpperCase(),
        ` ${owner}`,
      ]) {
        expect(apply(other)).toEqual({ ok: false, reason: 'coupon_not_owned' });
      }
    });

    it('never issues a coupon while DAILY_CHECKIN_COUPON_ENABLED is off, even under 200 parallel Day-7 claims', async () => {
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '0';
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 20);
      await h.seedRun(userHex, addDays(today, -1), 6);

      const { fulfilled, rejected } = await settleAll(
        Array.from({ length: PARALLEL }, () =>
          h.service.claim(userHex, bangkokNoon(today)),
        ),
      );

      expect(rejected).toEqual([]);
      for (const response of fulfilled) {
        expect(response.granted.coupon_issued).toBe(false);
        expect(response.granted.points).toBe(50);
        expect(response.coupon).toEqual({ status: 'none', eligible: false });
      }
      // Switching the brake back on the same day never mints retroactively.
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '1';
      const replay = await h.service.claim(userHex, bangkokNoon(today));
      expect(replay.replayed).toBe(true);
      expect(replay.granted.coupon_issued).toBe(false);
      const c = await h.counts(userHex);
      expect(c.coupons).toBe(0);
      expect(c.activity).toBe(0);
    });

    for (const value of ['', 'true', 'on', ' 1', 'yes']) {
      it(`treats DAILY_CHECKIN_COUPON_ENABLED=${JSON.stringify(value)} as off`, async () => {
        process.env.DAILY_CHECKIN_COUPON_ENABLED = value;
        const userHex = await h.member();
        const today = addDays(BASE_DAY, 30);
        await h.seedRun(userHex, addDays(today, -1), 6);
        const res = await h.service.claim(userHex, bangkokNoon(today));
        expect(res.granted.coupon_issued).toBe(false);
        expect((await h.counts(userHex)).coupons).toBe(0);
      });
    }

    it('issues one coupon per completed cycle across two full cycles, and refuses a second while the first is unused', async () => {
      const userHex = await h.member();
      const start = addDays(BASE_DAY, 40);
      const grants = [];
      for (let offset = 0; offset < 14; offset += 1) {
        grants.push(
          await h.service.claim(userHex, bangkokNoon(addDays(start, offset))),
        );
      }
      expect(grants.map((g) => g.granted.cycle_day)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 7,
      ]);
      expect(grants.map((g) => g.granted.streak_length)).toEqual(
        Array.from({ length: 14 }, (_, i) => i + 1),
      );
      expect(grants[6].granted.coupon_issued).toBe(true);
      // D6: the first coupon (30-day TTL) is still unused on the second Day 7.
      expect(grants[13].granted.coupon_issued).toBe(false);
      expect((await h.counts(userHex)).coupons).toBe(1);
      expect(await h.pointsFor(userHex, 'daily_checkin')).toBe(
        2 * APPROVED_POINTS.reduce((a, b) => a + b, 0),
      );
    });
  });

  describe('streak rules', () => {
    it('Day 1..7, then cycle_complete continues the streak, a missed day resets to Day 1', async () => {
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '0';
      const userHex = await h.member();
      const start = addDays(BASE_DAY, 60);
      // Claimed offsets: 0..8 (9 days), skip 9, claim 10..11, skip 12-13, claim 14.
      const offsets = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 14];
      const days: number[] = [];
      const streaks: number[] = [];
      for (const offset of offsets) {
        const res = await h.service.claim(
          userHex,
          bangkokNoon(addDays(start, offset)),
        );
        days.push(res.granted.cycle_day);
        streaks.push(res.granted.streak_length);
      }
      expect(days).toEqual([1, 2, 3, 4, 5, 6, 7, 1, 2, 1, 2, 1]);
      expect(streaks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 2, 1]);
      // Status the day after a gap reports streak 0 and Day 1 as today.
      const status = await h.service.getStatus(
        userHex,
        bangkokNoon(addDays(start, 16)),
      );
      expect(status.cycle.current_day).toBe(1);
      expect(status.cycle.streak_length).toBe(0);
      expect(status.cycle.days.every((d) => d.state !== 'claimed')).toBe(true);
    });
  });

  describe('Bangkok day boundary', () => {
    let errorLog: jest.SpyInstance;
    let warnLog: jest.SpyInstance;

    beforeEach(() => {
      errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      warnLog = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
    });

    afterEach(() => {
      errorLog.mockRestore();
      warnLog.mockRestore();
    });

    const loggedErrors = () => errorLog.mock.calls.map(([message]) => message);
    const supersededWarnings = () =>
      warnLog.mock.calls.filter(
        ([message]) => message === 'daily_checkin_claim_superseded',
      ).length;

    function expectSuperseded(error: unknown) {
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as HttpException).getStatus()).toBe(409);
      expect(
        ((error as HttpException).getResponse() as Record<string, unknown>)
          .code,
      ).toBe('DAILY_CHECKIN_SUPERSEDED');
    }

    it('23:59:59.999 and 00:00:00.000 Bangkok are two different days, one grant each', async () => {
      const userHex = await h.member();
      const nextDay = addDays(BASE_DAY, 80);
      const midnight = bangkokMidnight(nextDay);
      const lastMs = new Date(midnight.getTime() - 1);

      const before = await h.service.claim(userHex, lastMs);
      const beforeAgain = await h.service.claim(userHex, lastMs);
      const after = await h.service.claim(userHex, midnight);

      expect(before.day_key).toBe(addDays(nextDay, -1));
      expect(before.next_reset_at).toBe(midnight.toISOString());
      expect(beforeAgain.replayed).toBe(true);
      expect(after.day_key).toBe(nextDay);
      expect(after.replayed).toBe(false);
      expect(after.granted.cycle_day).toBe(2);
      expect(after.granted.streak_length).toBe(2);
      expect(after.next_reset_at).toBe(
        new Date(midnight.getTime() + 86_400_000).toISOString(),
      );
      expect((await h.counts(userHex)).points).toBe(2);
    });

    it.each([
      ['day D sent first', false, 90],
      ['day D+1 sent first', true, 95],
    ])(
      'two claims racing across Bangkok midnight (%s) never 500 and never break the chain',
      async (_label, d1First, offset) => {
        // Write skew probe: claim A at 23:59:59.999 (day D) and claim B at
        // 00:00:00.000 (day D+1) run at the same time, in both send orders.
        // B must never plan from a snapshot that misses A's uncommitted row
        // and record a `gap`; an A that loses midnight to a committed B is
        // refused as superseded (409, a warning), never a 500 logged as
        // ledger corruption, and an A that committed first answers its own
        // grant even when B commits before A's read-back.
        process.env.DAILY_CHECKIN_COUPON_ENABLED = '0';
        const MEMBERS = 30;
        const dDay = addDays(BASE_DAY, offset);
        const members = await Promise.all(
          Array.from({ length: MEMBERS }, () => h.member()),
        );
        await Promise.all(
          members.map((userHex) => h.seedRun(userHex, addDays(dDay, -1), 3)),
        );
        const midnight = bangkokMidnight(addDays(dDay, 1));
        const lastMs = new Date(midnight.getTime() - 1);

        const { fulfilled, rejected } = await settleAll(
          members.flatMap((userHex) =>
            d1First
              ? [
                  h.service.claim(userHex, midnight),
                  h.service.claim(userHex, lastMs),
                ]
              : [
                  h.service.claim(userHex, lastMs),
                  h.service.claim(userHex, midnight),
                ],
          ),
        );

        for (const error of rejected) expectSuperseded(error);
        expect(loggedErrors()).toEqual([]);
        expect(supersededWarnings()).toBe(rejected.length);
        expect(fulfilled.every((r) => !r.replayed)).toBe(true);

        let written = 0;
        for (const userHex of members) {
          const rows = await h.checkinModel
            .find({ user_id: new Types.ObjectId(userHex) })
            .sort({ day_key: 1 })
            .lean();
          // Whatever committed must be a valid chain of the D2 machine.
          for (let i = 1; i < rows.length; i += 1) {
            const prev = rows[i - 1];
            const row = rows[i];
            if (addDays(prev.day_key, 1) === row.day_key) {
              expect({ day: row.day_key, cycle_day: row.cycle_day }).toEqual({
                day: row.day_key,
                cycle_day: prev.cycle_day === 7 ? 1 : prev.cycle_day + 1,
              });
              expect(row.streak_length).toBe(prev.streak_length + 1);
            }
          }
          expect(rows[rows.length - 1].day_key).toBe(addDays(dDay, 1));
          // One Point per new row: a refused claim wrote nothing.
          const { checkins, points } = await h.counts(userHex);
          expect(points).toBe(checkins - 3);
          written += points;
        }
        expect(fulfilled).toHaveLength(written);
        expect(fulfilled.length + rejected.length).toBe(MEMBERS * 2);
      },
    );

    it('a day-D claim arriving after day D+1 committed is refused as superseded and writes nothing', async () => {
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '0';
      const userHex = await h.member();
      const dDay = addDays(BASE_DAY, 100);
      await h.seedRun(userHex, addDays(dDay, -1), 3);
      const midnight = bangkokMidnight(addDays(dDay, 1));
      const lastMs = new Date(midnight.getTime() - 1);

      const early = await h.service.claim(userHex, midnight);
      expect(early.granted).toMatchObject({ cycle_day: 1, streak_length: 1 });
      const before = await h.counts(userHex);

      expectSuperseded(await h.service.claim(userHex, lastMs).catch((e) => e));
      expectSuperseded(
        await h.service.getStatus(userHex, lastMs).catch((e) => e),
      );
      expect(await h.counts(userHex)).toEqual(before);
      expect(loggedErrors()).toEqual([]);
    });

    it('a day-D claim that committed first answers its own grant when day D+1 commits before its read-back', async () => {
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '0';
      const userHex = await h.member();
      const dDay = addDays(BASE_DAY, 105);
      await h.seedRun(userHex, addDays(dDay, -1), 3);
      const midnight = bangkokMidnight(addDays(dDay, 1));
      const lastMs = new Date(midnight.getTime() - 1);

      // Hold the day-D request between its commit and its read-back (its
      // session end sits between the two) while the D+1 claim commits.
      const db = h.checkinModel.db;
      const start = db.startSession.bind(db);
      let early: Promise<unknown> | undefined;
      const spy = jest
        .spyOn(db, 'startSession')
        .mockImplementationOnce(async (...args: unknown[]) => {
          const session = await start(...(args as []));
          const end = session.endSession.bind(session);
          session.endSession = (async () => {
            await end();
            early = h.service.claim(userHex, midnight);
            await early;
          }) as typeof session.endSession;
          return session;
        });
      try {
        const late = await h.service.claim(userHex, lastMs);
        expect(late).toMatchObject({
          day_key: dDay,
          replayed: false,
          granted: { cycle_day: 4, streak_length: 4 },
          cycle: { current_day: 4, claimed_today: true },
        });
      } finally {
        spy.mockRestore();
      }
      await expect(early).resolves.toMatchObject({
        day_key: addDays(dDay, 1),
        granted: { cycle_day: 5, streak_length: 5 },
      });
      expect(await h.counts(userHex)).toMatchObject({ checkins: 5, points: 2 });
      expect(loggedErrors()).toEqual([]);
    });
  });

  describe('first-ever claims racing across Bangkok midnight (known residual)', () => {
    it('can record Day 1 twice but never grants twice for one day or more than the schedule', async () => {
      // No earlier row exists to fence on (see fenceOnLastClaim): the D+1
      // claim may record Day 1 again. Bounded: one row and one Point per
      // day, each paying its own recorded cycle day.
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '0';
      const members = await Promise.all(
        Array.from({ length: 30 }, () => h.member()),
      );
      const dDay = addDays(BASE_DAY, 95);
      const midnight = bangkokMidnight(addDays(dDay, 1));
      const lastMs = new Date(midnight.getTime() - 1);

      const { rejected } = await settleAll(
        members.flatMap((userHex) => [
          h.service.claim(userHex, lastMs),
          h.service.claim(userHex, midnight),
        ]),
      );
      for (const error of rejected) expect(error).toBeInstanceOf(HttpException);

      for (const userHex of members) {
        const user_id = new Types.ObjectId(userHex);
        const rows = await h.checkinModel.find({ user_id }).lean();
        expect(new Set(rows.map((r) => r.day_key)).size).toBe(rows.length);
        const points = await h.pointModel.find({ user_id }).lean();
        expect(points).toHaveLength(rows.length);
        for (const row of rows) {
          expect(row.points).toBe(APPROVED_POINTS[row.cycle_day - 1]);
          expect(row.cycle_day).toBeLessThanOrEqual(2);
        }
      }
    });
  });

  describe('failure injection: an abort mid-claim leaves no partial write', () => {
    it('audit append failing after the Point and coupon inserts rolls back all three', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 100);
      await h.seedRun(userHex, addDays(today, -1), 6);
      const spy = jest
        .spyOn(h.adminActivity, 'appendRequired')
        .mockRejectedValueOnce(new Error('audit store down'));

      await expect(
        h.service.claim(userHex, bangkokNoon(today)),
      ).rejects.toThrow('audit store down');
      spy.mockRestore();

      const after = await h.counts(userHex);
      expect(after).toEqual({
        checkins: 6,
        points: 0,
        coupons: 0,
        activity: 0,
      });
      expect(h.capture).not.toHaveBeenCalled();
      // The fence written on the previous row rolled back with the rest.
      const previous = await h.checkinModel
        .findOne({
          user_id: new Types.ObjectId(userHex),
          day_key: addDays(today, -1),
        })
        .lean();
      expect(previous?.next_day_key).toBeUndefined();

      // Nothing left behind blocks the retry, which grants in full once.
      const retry = await h.service.claim(userHex, bangkokNoon(today));
      expect(retry.replayed).toBe(false);
      expect(retry.granted).toEqual({
        points: 50,
        cycle_day: 7,
        streak_length: 7,
        coupon_issued: true,
      });
      expect(await h.counts(userHex)).toEqual({
        checkins: 7,
        points: 1,
        coupons: 1,
        activity: 1,
      });
      const fenced = await h.checkinModel
        .findOne({
          user_id: new Types.ObjectId(userHex),
          day_key: addDays(today, -1),
        })
        .lean();
      expect(fenced?.next_day_key).toBe(today);
    });

    it('the check-in insert failing last rolls back the Point and coupon written before it', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 110);
      await h.seedRun(userHex, addDays(today, -1), 6);
      const spy = jest
        .spyOn(h.checkinModel, 'create')
        .mockImplementationOnce((async () => {
          throw new Error('primary stepped down');
        }) as never);

      await expect(
        h.service.claim(userHex, bangkokNoon(today)),
      ).rejects.toThrow('primary stepped down');
      spy.mockRestore();

      expect(await h.counts(userHex)).toEqual({
        checkins: 6,
        points: 0,
        coupons: 0,
        activity: 0,
      });
    });

    it('a transient error mid-transaction is retried by the driver and still grants exactly once', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 120);
      await h.seedRun(userHex, addDays(today, -1), 6);
      const realAppend = h.adminActivity.appendRequired.bind(h.adminActivity);
      let calls = 0;
      const spy = jest
        .spyOn(h.adminActivity, 'appendRequired')
        .mockImplementation(async (input, session) => {
          calls += 1;
          if (calls === 1) {
            // What a real WriteConflict looks like to withTransaction.
            throw new mongoose.mongo.MongoServerError({
              message: 'WriteConflict (injected)',
              code: 112,
              codeName: 'WriteConflict',
              errorLabels: ['TransientTransactionError'],
            });
          }
          return realAppend(input, session);
        });

      const res = await h.service.claim(userHex, bangkokNoon(today));
      spy.mockRestore();

      expect(calls).toBe(2);
      expect(res.granted.coupon_issued).toBe(true);
      expect(await h.counts(userHex)).toEqual({
        checkins: 7,
        points: 1,
        coupons: 1,
        activity: 1,
      });
    });
  });

  describe('kill switch and fail-closed configuration', () => {
    it('DAILY_CHECKIN_ENABLED off answers 404 and writes nothing, for claim and status', async () => {
      const userHex = await h.member();
      process.env.DAILY_CHECKIN_ENABLED = '0';
      await expect(
        h.service.claim(userHex, bangkokNoon(BASE_DAY)),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        h.service.getStatus(userHex, bangkokNoon(BASE_DAY)),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect((await h.counts(userHex)).checkins).toBe(0);
    });

    for (const schedule of [
      undefined,
      '5,10,15,20,25,35',
      '5,10,15,20,25,35,51',
      '5,10,15,20,25,35,50,5',
      '0,10,15,20,25,35,50',
      '5,10,15,20,25,35,5e1',
      '5,10,15,20,25,35,{"$gt":""}',
    ]) {
      it(`schedule ${JSON.stringify(schedule)} answers 503 and grants nothing`, async () => {
        if (schedule === undefined) delete process.env.DAILY_CHECKIN_SCHEDULE;
        else process.env.DAILY_CHECKIN_SCHEDULE = schedule;
        const userHex = await h.member();
        const error = await h.service
          .claim(userHex, bangkokNoon(BASE_DAY))
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(503);
        expect((await h.counts(userHex)).checkins).toBe(0);
      });
    }
  });
});
