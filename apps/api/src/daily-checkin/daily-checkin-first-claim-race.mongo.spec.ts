import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  Barrier,
  makeBarrierService,
} from './testing/daily-checkin-mongo-barrier';
import {
  APPROVED_POINTS,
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

/**
 * #6610: a member's very first claims for two adjacent Bangkok days, sent at
 * the same moment (a double tap straddling midnight), must not both record
 * Day 1. The race is forced, not hoped for: a barrier holds every claim until
 * all of them are inside their transaction and have read the (empty) rows,
 * then releases them together.
 *
 * Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback replica set.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const BASE_DAY = '2026-09-01';

type Row = {
  day_key: string;
  cycle_id: string;
  cycle_day: number;
  streak_length: number;
  points: number;
};

suite(
  'Daily Rewards first claim racing across Bangkok midnight (#6610)',
  () => {
    jest.setTimeout(120_000);

    const database = `daily_checkin_first_race_${process.pid}_${Date.now()}`;
    const mongoUri = baseMongoUri
      ? localMongoDatabaseUri(baseMongoUri, database)
      : '';
    let connection: mongoose.Connection;
    let h: Harness;
    let env: EnvSnapshot;
    let offset = 0;

    beforeAll(async () => {
      env = snapshotEnv();
      connection = await connectReplicaSet(mongoUri, database);
      h = await makeHarness(connection, 'dc_first_race');
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
      restoreEnv(env);
    });

    beforeEach(() => {
      enableDailyRewards();
      h.capture.mockClear();
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** A fresh pair of adjacent days far from every other test's days. */
    function nextDays(): { dDay: string; nextDay: string } {
      offset += 3;
      const dDay = addDays(BASE_DAY, offset);
      return { dDay, nextDay: addDays(dDay, 1) };
    }

    async function rowsOf(userHex: string): Promise<Row[]> {
      return (await h.checkinModel
        .find({ user_id: new Types.ObjectId(userHex) })
        .sort({ day_key: 1 })
        .lean()) as unknown as Row[];
    }

    /**
     * The allowed ends for a first claim on day D racing a first claim on D+1:
     *  - D wins: D is Day 1 (5), D+1 is Day 2 (10), streak 2, same cycle;
     *  - D+1 wins: D+1 is Day 1 and alone, and D was refused as superseded
     *    (the designed 409), exactly as for a member with history.
     * Never two Day 1 rows on adjacent days. Returns which one happened.
     */
    async function expectValidEnd(
      userHex: string,
      dDay: string,
      nextDay: string,
    ): Promise<'d-then-d+1' | 'd+1-wins'> {
      const rows = await rowsOf(userHex);
      const points = await h.pointModel
        .find({ user_id: new Types.ObjectId(userHex) })
        .lean();
      expect(points).toHaveLength(rows.length);
      expect(new Set(rows.map((r) => r.day_key)).size).toBe(rows.length);
      const view = rows.map((r) => ({
        day: r.day_key,
        cycle_day: r.cycle_day,
        streak: r.streak_length,
        points: r.points,
      }));
      if (rows.length === 2) {
        expect(view).toEqual([
          {
            day: dDay,
            cycle_day: 1,
            streak: 1,
            points: APPROVED_POINTS[0],
          },
          {
            day: nextDay,
            cycle_day: 2,
            streak: 2,
            points: APPROVED_POINTS[1],
          },
        ]);
        expect(rows[1].cycle_id).toBe(dDay);
        return 'd-then-d+1';
      }
      expect(view).toEqual([
        { day: nextDay, cycle_day: 1, streak: 1, points: APPROVED_POINTS[0] },
      ]);
      return 'd+1-wins';
    }

    /** A fence write only ever meets a WriteConflict the port re-runs. */
    function expectOnlyTransientFenceFailures(failures: unknown[]): void {
      for (const error of failures) {
        expect(error).not.toBeInstanceOf(DuplicateKeyError);
        expect((error as { errorLabels?: string[] }).errorLabels).toContain(
          'TransientTransactionError',
        );
      }
    }

    function expectSuperseded(error: unknown): void {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(409);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'DAILY_CHECKIN_SUPERSEDED',
      });
    }

    it('two first claims for adjacent days, both open before either writes, do not both record Day 1', async () => {
      const { dDay, nextDay } = nextDays();
      const userHex = await h.member();
      const midnight = bangkokMidnight(nextDay);
      const lastMs = new Date(midnight.getTime() - 1);
      const barrier = new Barrier(2, 30_000);
      const { service, checkins } = makeBarrierService(h, barrier);
      barrier.arm();

      const { fulfilled, rejected } = await settleAll([
        service.claim(userHex, lastMs),
        service.claim(userHex, midnight),
      ]);

      expect(barrier.timedOut).toBe(false);
      expect(barrier.arrivalsAtRelease).toBe(2);
      for (const error of rejected) expectSuperseded(error);
      const end = await expectValidEnd(userHex, dDay, nextDay);
      expectOnlyTransientFenceFailures(checkins.fenceFailures);
      expect(fulfilled).toHaveLength(end === 'd-then-d+1' ? 2 : 1);
      expect(fulfilled.every((r) => !r.replayed)).toBe(true);
    });

    it('20 first claims for one member, 10 per day, all open before any writes, end in a valid chain', async () => {
      const { dDay, nextDay } = nextDays();
      const userHex = await h.member();
      const midnight = bangkokMidnight(nextDay);
      const lastMs = new Date(midnight.getTime() - 1);
      const N = 20;
      const barrier = new Barrier(N, 60_000);
      const { service, checkins } = makeBarrierService(h, barrier);
      barrier.arm();

      const { fulfilled, rejected } = await settleAll(
        Array.from({ length: N }, (_, i) =>
          service.claim(userHex, i % 2 === 0 ? lastMs : midnight),
        ),
      );

      expect(barrier.timedOut).toBe(false);
      expect(barrier.arrivalsAtRelease).toBe(N);
      for (const error of rejected) expectSuperseded(error);
      const end = await expectValidEnd(userHex, dDay, nextDay);
      expectOnlyTransientFenceFailures(checkins.fenceFailures);
      expect(fulfilled.length + rejected.length).toBe(N);
      // One non-replayed answer per committed row.
      expect(fulfilled.filter((r) => !r.replayed)).toHaveLength(
        end === 'd-then-d+1' ? 2 : 1,
      );
    });

    it('24 members, each with a first claim on each day, all 48 open before any writes, none records Day 1 twice', async () => {
      const { dDay, nextDay } = nextDays();
      const members = await Promise.all(
        Array.from({ length: 24 }, () => h.member()),
      );
      const midnight = bangkokMidnight(nextDay);
      const lastMs = new Date(midnight.getTime() - 1);
      const barrier = new Barrier(members.length * 2, 90_000);
      const { service, checkins } = makeBarrierService(h, barrier);
      barrier.arm();

      const { rejected } = await settleAll(
        members.flatMap((userHex) => [
          service.claim(userHex, lastMs),
          service.claim(userHex, midnight),
        ]),
      );

      expect(barrier.timedOut).toBe(false);
      expect(barrier.arrivalsAtRelease).toBe(members.length * 2);
      for (const error of rejected) expectSuperseded(error);
      expectOnlyTransientFenceFailures(checkins.fenceFailures);
      const ends = new Set<string>();
      for (const userHex of members) {
        ends.add(await expectValidEnd(userHex, dDay, nextDay));
      }
      expect(ends.size).toBeGreaterThan(0);
    });

    describe('a member with history takes the writes it always took', () => {
      it('writes no fence record, and records the successor on its last row only', async () => {
        const userHex = await h.member();
        const today = addDays(BASE_DAY, 200);
        await h.seedRun(userHex, addDays(today, -1), 3);
        const barrier = new Barrier(1, 30_000);
        const { service, checkins } = makeBarrierService(h, barrier);

        const claimed = await service.claim(userHex, bangkokNoon(today));

        expect(claimed.granted).toMatchObject({
          cycle_day: 4,
          streak_length: 4,
        });
        expect(checkins.calls.fenceFirstClaim).toBeUndefined();
        expect(checkins.calls.recordSuccessor).toBe(1);
        expect(
          await h.fenceModel.countDocuments({
            user_id: new Types.ObjectId(userHex),
          }),
        ).toBe(0);
      });

      it('a first claim writes the fence record once, and the claims after it do not touch it', async () => {
        const userHex = await h.member();
        const today = addDays(BASE_DAY, 210);
        const barrier = new Barrier(1, 30_000);
        const { service, checkins } = makeBarrierService(h, barrier);
        const fence = () =>
          h.fenceModel
            .findOne({ user_id: new Types.ObjectId(userHex) })
            .lean() as Promise<{ claims?: number } | null>;

        await service.claim(userHex, bangkokNoon(today));
        expect(checkins.calls.fenceFirstClaim).toBe(1);
        expect((await fence())?.claims).toBe(1);

        await service.claim(userHex, bangkokNoon(addDays(today, 1)));
        await service.claim(userHex, bangkokNoon(addDays(today, 2)));
        expect(checkins.calls.fenceFirstClaim).toBe(1);
        expect(checkins.calls.recordSuccessor).toBe(2);
        expect((await fence())?.claims).toBe(1);
      });
    });
  },
);
