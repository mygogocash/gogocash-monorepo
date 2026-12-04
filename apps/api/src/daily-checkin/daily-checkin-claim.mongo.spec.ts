import {
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  APPROVED_POINTS,
  NO_COUPON,
  addDays,
  bangkokMidnight,
  bangkokNoon,
  connectReplicaSet,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  settleAll,
  snapshotEnv,
  timeBudget,
  type EnvSnapshot,
  type Harness,
} from './testing/daily-checkin-mongo-harness';

/**
 * Daily Rewards claim under stress, against a REAL replica set: real
 * `withTransaction`, real unique indexes and the real points ledger. The
 * in-memory fake behind daily-checkin.service.spec.ts was built from the same
 * assumptions as the implementation; only a real server proves that 200
 * racing claims commit exactly one grant and that an abort leaves nothing
 * behind.
 *
 * Ported from gogocash-v2 `test/daily-checkin-claim.e2e-spec.ts`. Production
 * left out v2's Day-7 withdraw-fee coupon and the rewarded-ad boost, so Day 7
 * pays points only (`coupon_issued: false`, `coupon` always
 * `{ status: 'none', eligible: false }`, `boost` always `null`); cases that
 * only tested the coupon are dropped, and the abort/retry injections that hung
 * off the coupon's audit append now hang off the Point insert instead.
 *
 * Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback replica set,
 * as the other *.mongo.spec.ts suites; runs in its own database, dropped in
 * afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const PARALLEL = 200;
const BASE_DAY = '2026-09-01';

suite('Daily Rewards claim — real Mongo stress', () => {
  // Hundreds of real transactions per test: allow for a busy shared host.
  jest.setTimeout(120_000);

  const database = `daily_checkin_claim_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let h: Harness;
  let env: EnvSnapshot;

  beforeAll(async () => {
    env = snapshotEnv();
    connection = await connectReplicaSet(mongoUri, database);
    h = await makeHarness(connection, 'dc_claim');
  });

  afterAll(async () => {
    await connection?.dropDatabase();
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
        expect(response.boost).toBeNull();
        expect(response.coupon).toEqual(NO_COUPON);
      }
      expect(await h.counts(userHex)).toEqual({ checkins: 1, points: 1 });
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
      const starts = members.flatMap((userHex) =>
        Array.from({ length: 5 }, () => () => h.service.claim(userHex, now)),
      );
      // Shuffle before any claim starts, so duplicates for one member
      // interleave with other members. A claim starts when it is called, so
      // shuffling the started promises would not change the order.
      starts.sort(() => Math.random() - 0.5);
      const calls = starts.map((start) => start());

      const { fulfilled, rejected } = await settleAll(calls);

      expect(rejected).toEqual([]);
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(members.length);
      for (const userHex of members) {
        expect(await h.counts(userHex)).toEqual({ checkins: 1, points: 1 });
      }
    });
  });

  describe('Day 7 pays points only (coupon not ported)', () => {
    it(`${PARALLEL} parallel Day-7 claims grant 50 points once, with v2's coupon and ads switches on`, async () => {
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
          coupon_issued: false,
        });
        expect(response.coupon).toEqual(NO_COUPON);
        expect(response.boost).toBeNull();
      }
      // Seeded rows carry no Point rows; only today's claim wrote one, at
      // the 50-point daily cap.
      expect(await h.counts(userHex)).toEqual({ checkins: 7, points: 1 });
      expect(await h.pointsFor(userHex, 'daily_checkin')).toBe(50);
      const row = await h.checkinModel
        .findOne({ user_id: new Types.ObjectId(userHex), day_key: today })
        .lean();
      expect(row).not.toHaveProperty('coupon_id');
    });

    it('two full cycles pay the schedule twice, points only, with one cycle day and one streak step per day', async () => {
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
      expect(grants.every((g) => g.granted.coupon_issued === false)).toBe(true);
      expect(await h.pointsFor(userHex, 'daily_checkin')).toBe(
        2 * APPROVED_POINTS.reduce((a, b) => a + b, 0),
      );
    });
  });

  describe('streak rules', () => {
    it('Day 1..7, then cycle_complete continues the streak, a missed day resets to Day 1', async () => {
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
      expect(await h.counts(userHex)).toEqual({ checkins: 5, points: 2 });
      expect(loggedErrors()).toEqual([]);
    });
  });

  describe('first-ever claims racing across Bangkok midnight', () => {
    it('never grants twice for one day or more than the schedule', async () => {
      // These claims are not held open together, so this test only bounds
      // the outcome: one row and one Point per day, each paying its own
      // recorded cycle day. That a first claim is fenced (#6610), so Day 1
      // is no longer recorded twice, is forced and asserted in
      // daily-checkin-first-claim-race.mongo.spec.ts.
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
    async function fenceOf(userHex: string, dayKey: string) {
      const row = await h.checkinModel
        .findOne({ user_id: new Types.ObjectId(userHex), day_key: dayKey })
        .lean();
      return row?.next_day_key;
    }

    it('the Point insert failing after the fence write rolls the fence back, and the retry grants in full once', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 100);
      await h.seedRun(userHex, addDays(today, -1), 6);
      const spy = jest
        .spyOn(h.pointModel, 'create')
        .mockImplementationOnce((async () => {
          throw new Error('ledger store down');
        }) as never);

      await expect(
        h.service.claim(userHex, bangkokNoon(today)),
      ).rejects.toThrow('ledger store down');
      spy.mockRestore();

      expect(await h.counts(userHex)).toEqual({ checkins: 6, points: 0 });
      expect(h.capture).not.toHaveBeenCalled();
      // The fence written on the previous row rolled back with the rest.
      expect(await fenceOf(userHex, addDays(today, -1))).toBeUndefined();

      // Nothing left behind blocks the retry, which grants in full once.
      const retry = await h.service.claim(userHex, bangkokNoon(today));
      expect(retry.replayed).toBe(false);
      expect(retry.granted).toEqual({
        points: 50,
        cycle_day: 7,
        streak_length: 7,
        coupon_issued: false,
      });
      expect(await h.counts(userHex)).toEqual({ checkins: 7, points: 1 });
      expect(await fenceOf(userHex, addDays(today, -1))).toBe(today);
    });

    it('the check-in insert failing last rolls back the fence and the Point written before it', async () => {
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

      expect(await h.counts(userHex)).toEqual({ checkins: 6, points: 0 });
      expect(await fenceOf(userHex, addDays(today, -1))).toBeUndefined();
    });

    it('a transient error mid-transaction is retried by the driver and still grants exactly once', async () => {
      const userHex = await h.member();
      const today = addDays(BASE_DAY, 120);
      await h.seedRun(userHex, addDays(today, -1), 6);
      const realCreate = h.pointModel.create.bind(h.pointModel) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      let calls = 0;
      const spy = jest.spyOn(h.pointModel, 'create').mockImplementation((async (
        ...args: unknown[]
      ) => {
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
        return realCreate(...args);
      }) as never);

      const res = await h.service.claim(userHex, bangkokNoon(today));
      spy.mockRestore();

      expect(calls).toBe(2);
      expect(res.replayed).toBe(false);
      expect(res.granted).toEqual({
        points: 50,
        cycle_day: 7,
        streak_length: 7,
        coupon_issued: false,
      });
      expect(await h.counts(userHex)).toEqual({ checkins: 7, points: 1 });
      expect(await h.pointsFor(userHex, 'daily_checkin')).toBe(50);
    });
  });

  describe('storage readiness (production: onModuleInit does not await it)', () => {
    it('builds daily_checkins and its unique fence itself when the first claims race in on a fresh database', async () => {
      const fresh = await makeHarness(connection, 'dc_boot', {
        checkinStorage: 'service',
      });
      try {
        const name = fresh.checkinModel.collection.collectionName;
        const listed = async () =>
          connection.db.listCollections({ name }).toArray();
        expect(await listed()).toEqual([]);

        expect(fresh.service.onModuleInit()).toBeUndefined();
        const userHex = await fresh.member();
        const { fulfilled, rejected } = await settleAll(
          Array.from({ length: 50 }, () =>
            fresh.service.claim(userHex, bangkokNoon(BASE_DAY)),
          ),
        );

        expect(rejected).toEqual([]);
        expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(1);
        expect(await fresh.counts(userHex)).toEqual({
          checkins: 1,
          points: 1,
        });
        expect(await fresh.checkinModel.collection.indexes()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'uniq_daily_checkin_user_day',
              key: { user_id: 1, day_key: 1 },
              unique: true,
            }),
          ]),
        );
      } finally {
        await fresh.drop();
      }
    });
  });

  describe('member gate (#6403 Part 8r)', () => {
    it('a member whose user row is gone gets 401 for claim and status, and nothing is written', async () => {
      const userHex = await h.member();
      await h.userModel.collection.deleteOne({
        _id: new Types.ObjectId(userHex),
      });
      await expect(
        h.service.claim(userHex, bangkokNoon(BASE_DAY)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        h.service.getStatus(userHex, bangkokNoon(BASE_DAY)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(await h.counts(userHex)).toEqual({ checkins: 0, points: 0 });
    });

    it('a disabled or deletion-scheduled member still exists and is granted once', async () => {
      const userHex = await h.member({
        disabled: true,
        deletion_requested_at: new Date('2026-08-30T00:00:00.000Z'),
        deletion_scheduled_for: new Date('2026-09-30T00:00:00.000Z'),
      });
      const answer = await h.service.claim(userHex, bangkokNoon(BASE_DAY));
      expect(answer.replayed).toBe(false);
      expect(await h.counts(userHex)).toEqual({ checkins: 1, points: 1 });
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
        expect(await h.counts(userHex)).toEqual({ checkins: 0, points: 0 });
      });
    }
  });
});
