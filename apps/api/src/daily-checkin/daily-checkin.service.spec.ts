import {
  ConflictException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { DailyCheckinCouponIssuer } from 'src/withdraw/daily-checkin-coupon-issuer';

import { DailyCheckinService } from './daily-checkin.service';
import {
  FakeCollection,
  fakeModel,
  type FakeSession,
} from './testing/fake-mongo';

/**
 * Daily Rewards claim and status, against an in-memory Mongo stand-in that
 * enforces the real unique indexes and transaction visibility (see
 * testing/fake-mongo.ts), with the REAL S10 coupon issuer. The properties
 * pinned here are the money ones: one ledger row per member per Bangkok day,
 * at most one coupon per completed cycle, all-or-nothing writes, and replays
 * that report success without granting twice.
 */

const MEMBER = '64b000000000000000000001';
const OTHER_MEMBER = '64b000000000000000000002';
const APPROVED_SCHEDULE = '5,10,15,20,25,35,50';

const ENV_KEYS = [
  'DAILY_CHECKIN_ENABLED',
  'DAILY_CHECKIN_COUPON_ENABLED',
  'DAILY_CHECKIN_SCHEDULE',
  'DAILY_CHECKIN_COUPON_TTL_DAYS',
  'REWARDED_ADS_ENABLED',
] as const;

/** Noon in Bangkok (05:00Z) on a Bangkok calendar day. */
function bangkokNoon(dayKey: string): Date {
  return new Date(`${dayKey}T05:00:00.000Z`);
}

/** Noon in Bangkok `offset` days after 2026-09-01. */
function day(offset: number): Date {
  return new Date(Date.UTC(2026, 8, 1 + offset, 5, 0, 0));
}

type Member = {
  market?: string;
  verified_phone_e164?: string | null;
  deletion_requested_at?: Date | null;
  deletion_scheduled_for?: Date | null;
};

function harness(member: Member = {}) {
  const checkins = new FakeCollection('daily_checkins', [
    { fields: ['user_id', 'day_key'] },
  ]);
  const points = new FakeCollection('points', [
    {
      fields: ['idempotency_key'],
      partial: (doc) =>
        typeof doc.idempotency_key === 'string' && doc.idempotency_key > '',
    },
  ]);
  const coupons = new FakeCollection('withdraw_fee_coupons', [
    { fields: ['code'] },
    {
      fields: ['source_key'],
      partial: (doc) => typeof doc.source_key === 'string',
    },
  ]);
  const users = new FakeCollection('users');
  const permits = new FakeCollection('rewarded_ad_permits');
  const activity = new FakeCollection('admin_activity_events');

  for (const id of [MEMBER, OTHER_MEMBER]) {
    users.insert({
      _id: new Types.ObjectId(id),
      market: 'TH',
      verified_phone_e164: id === MEMBER ? '+66800000001' : '+66800000002',
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      ...(id === MEMBER ? member : {}),
    });
  }

  const checkinModel = fakeModel(checkins);
  const pointModel = fakeModel(points);
  const couponModel = fakeModel(coupons);
  const userModel = fakeModel(users);
  const permitModel = fakeModel(permits);

  const appendRequired = jest.fn(
    async (input: Record<string, unknown>, session?: unknown) => {
      activity.insert(input, session as FakeSession | undefined);
    },
  );
  const issuer = new DailyCheckinCouponIssuer(
    couponModel as never,
    { appendRequired } as never,
  );
  const capture = jest.fn(async (..._args: unknown[]) => undefined);
  const recordIssued = jest.fn(async (_now: Date): Promise<void> => undefined);
  const service = new DailyCheckinService(
    checkinModel as never,
    pointModel as never,
    userModel as never,
    permitModel as never,
    issuer,
    { capture } as never,
    { recordIssued } as never,
  );

  return {
    service,
    issuer,
    capture,
    pointModel,
    recordIssued,
    appendRequired,
    checkins,
    points,
    coupons,
    permits,
    activity,
    checkinModel,
    events: () => capture.mock.calls.map((call) => call[0] as string),
    eventProps: (name: string) =>
      capture.mock.calls
        .filter((call) => call[0] === name)
        .map((call) => call[2] as Record<string, unknown>),
  };
}

type Harness = ReturnType<typeof harness>;

async function claimDays(h: Harness, offsets: number[], userId = MEMBER) {
  const results = [];
  for (const offset of offsets) {
    results.push(await h.service.claim(userId, day(offset)));
  }
  return results;
}

/** Lets a started-but-not-awaited promise chain run. */
function flushAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function errorBody(error: unknown): Record<string, unknown> {
  return (error as HttpException).getResponse() as Record<string, unknown>;
}

describe('DailyCheckinService', () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

  beforeAll(() => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
  });

  beforeEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.DAILY_CHECKIN_ENABLED = '1';
    process.env.DAILY_CHECKIN_SCHEDULE = APPROVED_SCHEDULE;
  });

  afterAll(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  describe('switches and configuration', () => {
    it('answers 404 DAILY_CHECKIN_DISABLED on every read and write while the switch is not "1"', async () => {
      const h = harness();
      for (const value of [undefined, '0', 'true']) {
        if (value === undefined) delete process.env.DAILY_CHECKIN_ENABLED;
        else process.env.DAILY_CHECKIN_ENABLED = value;
        for (const call of <Array<() => unknown>>[
          () => h.service.getSchedule(),
          () => h.service.getStatus(MEMBER, day(0)),
          () => h.service.claim(MEMBER, day(0)),
          () => h.service.todayBoostQuote(MEMBER, day(0)),
        ]) {
          const error = await Promise.resolve()
            .then(call)
            .catch((e: unknown) => e);
          expect(error).toBeInstanceOf(NotFoundException);
          expect(errorBody(error).code).toBe('DAILY_CHECKIN_DISABLED');
        }
      }
      expect(h.points.docs).toHaveLength(0);
      expect(h.checkins.docs).toHaveLength(0);
    });

    it.each([
      ['a missing schedule', { DAILY_CHECKIN_SCHEDULE: undefined }],
      ['a 6-day schedule', { DAILY_CHECKIN_SCHEDULE: '5,10,15,20,25,35' }],
      ['a 51-point day', { DAILY_CHECKIN_SCHEDULE: '5,10,15,20,25,35,51' }],
      ['a bad coupon TTL', { DAILY_CHECKIN_COUPON_TTL_DAYS: '0' }],
    ])(
      'answers 503 DAILY_CHECKIN_MISCONFIGURED on %s and grants nothing',
      async (_label, env) => {
        for (const [key, value] of Object.entries(env)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        const h = harness();
        for (const call of <Array<() => unknown>>[
          () => h.service.getSchedule(),
          () => h.service.getStatus(MEMBER, day(0)),
          () => h.service.claim(MEMBER, day(0)),
        ]) {
          const error = await Promise.resolve()
            .then(call)
            .catch((e: unknown) => e);
          expect(error).toBeInstanceOf(ServiceUnavailableException);
          expect(errorBody(error).code).toBe('DAILY_CHECKIN_MISCONFIGURED');
        }
        expect(h.points.docs).toHaveLength(0);
      },
    );

    it('serves the public schedule from the server setting only', () => {
      const h = harness();
      expect(h.service.getSchedule()).toEqual({
        days: [
          { day: 1, points: 5, reward: 'points' },
          { day: 2, points: 10, reward: 'points' },
          { day: 3, points: 15, reward: 'points' },
          { day: 4, points: 20, reward: 'points' },
          { day: 5, points: 25, reward: 'points' },
          { day: 6, points: 35, reward: 'points' },
          { day: 7, points: 50, reward: 'points' },
        ],
        daily_point_cap: 50,
      });
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '1';
      expect(h.service.getSchedule().days[6]).toEqual({
        day: 7,
        points: 50,
        reward: 'points_and_withdraw_fee_waiver',
      });
    });

    it('refuses a missing or malformed member id without reading the ledger', async () => {
      const h = harness();
      for (const userId of ['', 'not-an-id', '64b00000000000000000000']) {
        await expect(h.service.claim(userId, day(0))).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      }
      expect(h.points.docs).toHaveLength(0);
    });
  });

  describe('status', () => {
    it('shows a first-time member Day 1 as today with the server schedule and nothing invented', async () => {
      const h = harness();
      const status = await h.service.getStatus(
        MEMBER,
        bangkokNoon('2026-09-27'),
      );
      expect(status).toEqual({
        day_key: '2026-09-27',
        timezone: 'Asia/Bangkok',
        next_reset_at: '2026-09-27T17:00:00.000Z',
        daily_point_cap: 50,
        schedule_version: '5-10-15-20-25-35-50',
        cycle: {
          current_day: 1,
          claimed_today: false,
          streak_length: 0,
          days: [
            { day: 1, points: 5, reward: 'points', state: 'today' },
            { day: 2, points: 10, reward: 'points', state: 'upcoming' },
            { day: 3, points: 15, reward: 'points', state: 'upcoming' },
            { day: 4, points: 20, reward: 'points', state: 'upcoming' },
            { day: 5, points: 25, reward: 'points', state: 'upcoming' },
            { day: 6, points: 35, reward: 'points', state: 'upcoming' },
            { day: 7, points: 50, reward: 'points', state: 'upcoming' },
          ],
        },
        boost: null,
        coupon: { status: 'none', eligible: false },
      });
      expect(h.points.docs).toHaveLength(0);
    });

    it('reflects claimed days, today and the standing streak mid-cycle', async () => {
      const h = harness();
      await claimDays(h, [0, 1]);
      const before = await h.service.getStatus(MEMBER, day(2));
      expect(before.cycle).toMatchObject({
        current_day: 3,
        claimed_today: false,
        streak_length: 2,
      });
      expect(before.cycle.days.map((d) => d.state)).toEqual([
        'claimed',
        'claimed',
        'today',
        'upcoming',
        'upcoming',
        'upcoming',
        'upcoming',
      ]);

      await h.service.claim(MEMBER, day(2));
      const after = await h.service.getStatus(MEMBER, day(2));
      expect(after.cycle).toMatchObject({
        current_day: 3,
        claimed_today: true,
        streak_length: 3,
      });
      expect(after.cycle.days.map((d) => d.state)).toEqual([
        'claimed',
        'claimed',
        'claimed',
        'upcoming',
        'upcoming',
        'upcoming',
        'upcoming',
      ]);
    });

    it('shows a missed day as a broken streak and a fresh Day 1', async () => {
      const h = harness();
      await claimDays(h, [0, 1, 2]);
      const status = await h.service.getStatus(MEMBER, day(4));
      expect(status.cycle).toMatchObject({
        current_day: 1,
        claimed_today: false,
        streak_length: 0,
      });
      expect(status.cycle.days[0].state).toBe('today');
      expect(
        status.cycle.days.slice(1).every((d) => d.state === 'upcoming'),
      ).toBe(true);
    });

    it('shows claimed days at the points actually granted after a mid-cycle schedule change', async () => {
      const h = harness();
      await claimDays(h, [0, 1]);
      process.env.DAILY_CHECKIN_SCHEDULE = '10,20,30,40,45,45,50';
      const status = await h.service.getStatus(MEMBER, day(2));
      expect(status.schedule_version).toBe('10-20-30-40-45-45-50');
      expect(status.cycle.days.slice(0, 3)).toEqual([
        { day: 1, points: 5, reward: 'points', state: 'claimed' },
        { day: 2, points: 10, reward: 'points', state: 'claimed' },
        { day: 3, points: 30, reward: 'points', state: 'today' },
      ]);
      const claim = await h.service.claim(MEMBER, day(2));
      expect(claim.granted.points).toBe(30);
      expect(h.checkins.committed({ day_key: '2026-09-03' })[0]).toMatchObject({
        points: 30,
        schedule_version: '10-20-30-40-45-45-50',
      });
    });

    it('fails a read on corrupted ledger state instead of guessing', async () => {
      const h = harness();
      h.checkins.insert({
        user_id: new Types.ObjectId(MEMBER),
        day_key: '2026-09-01',
        cycle_id: '2026-09-01',
        cycle_day: 9,
        streak_length: 1,
        points: 5,
        schedule_version: 'x',
        point_idempotency_key: `daily_checkin:${MEMBER}:2026-09-01`,
      });
      await expect(h.service.getStatus(MEMBER, day(1))).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      await expect(h.service.claim(MEMBER, day(1))).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      expect(h.points.docs).toHaveLength(0);
    });
  });

  describe('claim', () => {
    it("looks the day's Point row up with the index-served typed filter", async () => {
      // `uniq_point_idempotency_key` is partial on `$type: 'string'`; a bare
      // equality cannot use it and scans the whole points ledger inside the
      // claim transaction. The fake matches both forms, so pin the shape.
      const h = harness();
      const findOne = jest.spyOn(h.pointModel, 'findOne');

      await h.service.claim(MEMBER, bangkokNoon('2026-09-27'));

      expect(findOne.mock.calls.map(([filter]) => filter)).toEqual([
        {
          idempotency_key: {
            $eq: `daily_checkin:${MEMBER}:2026-09-27`,
            $type: 'string',
          },
        },
      ]);
    });

    it('grants Day 1 once: one ledger row, one check-in row, and the status in the reply', async () => {
      const h = harness();
      const reply = await h.service.claim(MEMBER, bangkokNoon('2026-09-27'));

      expect(reply.replayed).toBe(false);
      expect(reply.granted).toEqual({
        points: 5,
        cycle_day: 1,
        streak_length: 1,
        coupon_issued: false,
      });
      expect(reply.cycle).toMatchObject({
        current_day: 1,
        claimed_today: true,
        streak_length: 1,
      });

      const ledger = h.points.committed();
      expect(ledger).toHaveLength(1);
      expect(ledger[0]).toMatchObject({
        point: 5,
        type: 'add',
        action: 'daily_checkin',
        conversion_id: 0,
        idempotency_key: `daily_checkin:${MEMBER}:2026-09-27`,
      });
      expect(String(ledger[0].user_id)).toBe(MEMBER);

      const rows = h.checkins.committed();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        day_key: '2026-09-27',
        cycle_id: '2026-09-27',
        cycle_day: 1,
        streak_length: 1,
        points: 5,
        schedule_version: '5-10-15-20-25-35-50',
        point_idempotency_key: `daily_checkin:${MEMBER}:2026-09-27`,
      });
      expect(rows[0].coupon_id).toBeUndefined();
    });

    it('replays a second claim on the same day as success with the original grant', async () => {
      const h = harness();
      const first = await h.service.claim(MEMBER, bangkokNoon('2026-09-27'));
      h.capture.mockClear();
      process.env.DAILY_CHECKIN_SCHEDULE = '10,20,30,40,45,45,50';
      const second = await h.service.claim(
        MEMBER,
        new Date('2026-09-27T16:59:59.999Z'),
      );

      expect(second.replayed).toBe(true);
      expect(second.granted).toEqual(first.granted);
      expect(h.points.committed()).toHaveLength(1);
      expect(h.checkins.committed()).toHaveLength(1);
      expect(h.capture).not.toHaveBeenCalled();
    });

    it('turns concurrent double taps into exactly one grant and replays for the rest', async () => {
      const h = harness();
      const now = bangkokNoon('2026-09-27');
      const replies = await Promise.all(
        Array.from({ length: 5 }, () => h.service.claim(MEMBER, now)),
      );

      expect(replies.filter((r) => !r.replayed)).toHaveLength(1);
      expect(replies.filter((r) => r.replayed)).toHaveLength(4);
      for (const reply of replies) {
        expect(reply.granted).toEqual({
          points: 5,
          cycle_day: 1,
          streak_length: 1,
          coupon_issued: false,
        });
      }
      expect(h.points.committed()).toHaveLength(1);
      expect(h.checkins.committed()).toHaveLength(1);
      expect(h.eventProps('points_granted')).toHaveLength(1);
    });

    it('keeps members apart: one member claiming never claims for another', async () => {
      const h = harness();
      await h.service.claim(MEMBER, day(0));
      const other = await h.service.claim(OTHER_MEMBER, day(0));
      expect(other.replayed).toBe(false);
      expect(h.points.committed()).toHaveLength(2);
    });

    it('advances one cycle day per consecutive Bangkok day and pays the schedule', async () => {
      const h = harness();
      const replies = await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
      expect(replies.map((r) => r.granted.points)).toEqual([
        5, 10, 15, 20, 25, 35, 50,
      ]);
      expect(replies.map((r) => r.granted.cycle_day)).toEqual([
        1, 2, 3, 4, 5, 6, 7,
      ]);
      expect(replies.map((r) => r.granted.streak_length)).toEqual([
        1, 2, 3, 4, 5, 6, 7,
      ]);
      const total = h.points
        .committed()
        .reduce((sum, row) => sum + Number(row.point), 0);
      expect(total).toBe(160);
      expect(new Set(h.checkins.committed().map((r) => r.cycle_id))).toEqual(
        new Set(['2026-09-01']),
      );
    });

    it('starts a new cycle at Day 1 after Day 7 and keeps the streak going', async () => {
      const h = harness();
      await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
      h.capture.mockClear();
      const eighth = await h.service.claim(MEMBER, day(7));
      expect(eighth.granted).toMatchObject({
        points: 5,
        cycle_day: 1,
        streak_length: 8,
      });
      expect(h.checkins.committed({ day_key: '2026-09-08' })[0].cycle_id).toBe(
        '2026-09-08',
      );
      expect(h.eventProps('streak_continued')).toEqual([
        { streak_length: 8, streak_type: 'daily_checkin' },
      ]);
      expect(h.events()).not.toContain('streak_broken');
    });

    it('resets to Day 1 after a missed day, never takes back earned points, and reports the lost streak', async () => {
      const h = harness();
      await claimDays(h, [0, 1, 2]);
      h.capture.mockClear();
      const reply = await h.service.claim(MEMBER, day(5));
      expect(reply.granted).toMatchObject({
        points: 5,
        cycle_day: 1,
        streak_length: 1,
      });
      expect(h.points.committed()).toHaveLength(4);
      expect(h.eventProps('streak_broken')).toEqual([
        { streak_length: 3, streak_type: 'daily_checkin' },
      ]);
      expect(h.events()).not.toContain('streak_continued');
    });

    it('emits points_granted with the daily_checkin source and no streak event on a first claim', async () => {
      const h = harness();
      await h.service.claim(MEMBER, day(0));
      expect(h.events()).toEqual(['points_granted']);
      expect(h.capture.mock.calls[0][1]).toMatchObject({
        userId: MEMBER,
        distinctId: MEMBER,
        platform: 'api',
      });
      expect(h.eventProps('points_granted')).toEqual([
        { points: 5, reason: 'daily_checkin', source: 'daily_checkin' },
      ]);

      await h.service.claim(MEMBER, day(1));
      expect(h.eventProps('streak_continued')).toEqual([
        { streak_length: 2, streak_type: 'daily_checkin' },
      ]);
    });

    it('still answers success when analytics capture fails after commit', async () => {
      const h = harness();
      h.capture.mockRejectedValue(new Error('posthog down'));
      const reply = await h.service.claim(MEMBER, day(0));
      expect(reply.replayed).toBe(false);
      expect(h.points.committed()).toHaveLength(1);
    });
  });

  describe('Bangkok day authority', () => {
    it('puts 16:59:59Z and 17:00:00Z on different days, so both claims grant', async () => {
      const h = harness();
      const late = await h.service.claim(
        MEMBER,
        new Date('2026-09-27T16:59:59.000Z'),
      );
      const early = await h.service.claim(
        MEMBER,
        new Date('2026-09-27T17:00:00.000Z'),
      );
      expect(late.day_key).toBe('2026-09-27');
      expect(early.day_key).toBe('2026-09-28');
      expect(early.replayed).toBe(false);
      expect(early.granted).toMatchObject({ cycle_day: 2, points: 10 });
      expect(early.next_reset_at).toBe('2026-09-28T17:00:00.000Z');
    });

    it('never records a streak reset for a double tap racing across Bangkok midnight', async () => {
      // Write skew: 23:59:59.999 (day D) and 00:00:00.000 (day D+1) insert
      // different day keys, so the unique index alone lets the D+1 claim plan
      // `gap` from a view that misses the uncommitted day-D row. Both claims
      // write the shared last row, so the later one retries and continues.
      const h = harness();
      await h.service.claim(MEMBER, new Date('2026-09-25T05:00:00.000Z'));
      await h.service.claim(MEMBER, new Date('2026-09-26T05:00:00.000Z'));

      const [late, early] = await Promise.allSettled([
        h.service.claim(MEMBER, new Date('2026-09-27T16:59:59.999Z')),
        h.service.claim(MEMBER, new Date('2026-09-27T17:00:00.000Z')),
      ]);

      const rows = h.checkins
        .committed({})
        .sort((a, b) => String(a.day_key).localeCompare(String(b.day_key)));
      expect(rows.map((row) => [row.day_key, row.cycle_day])).toEqual([
        ['2026-09-25', 1],
        ['2026-09-26', 2],
        ['2026-09-27', 3],
        ['2026-09-28', 4],
      ]);
      expect(late).toMatchObject({
        status: 'fulfilled',
        value: { day_key: '2026-09-27', granted: { cycle_day: 3 } },
      });
      expect(early).toMatchObject({
        status: 'fulfilled',
        value: {
          day_key: '2026-09-28',
          granted: { cycle_day: 4, streak_length: 4 },
        },
      });
      expect(rows.map((row) => row.next_day_key)).toEqual([
        '2026-09-26',
        '2026-09-27',
        '2026-09-28',
        undefined,
      ]);
    });

    describe('a day-D claim that loses Bangkok midnight to day D+1', () => {
      const D_LAST_MS = new Date('2026-09-27T16:59:59.999Z');
      const D1_MIDNIGHT = new Date('2026-09-27T17:00:00.000Z');
      let warn: jest.SpyInstance;
      let error: jest.SpyInstance;

      beforeEach(() => {
        warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => {});
        error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});
      });

      afterEach(() => {
        warn.mockRestore();
        error.mockRestore();
      });

      async function seedTwoDays(h: Harness) {
        await h.service.claim(MEMBER, new Date('2026-09-25T05:00:00.000Z'));
        await h.service.claim(MEMBER, new Date('2026-09-26T05:00:00.000Z'));
      }

      function dayRows(h: Harness) {
        return h.checkins
          .committed({})
          .sort((a, b) => String(a.day_key).localeCompare(String(b.day_key)))
          .map((row) => [row.day_key, row.cycle_day]);
      }

      function expectSuperseded(caught: unknown) {
        expect(caught).toBeInstanceOf(ConflictException);
        expect(errorBody(caught).code).toBe('DAILY_CHECKIN_SUPERSEDED');
        expect(warn).toHaveBeenCalledWith('daily_checkin_claim_superseded');
        expect(error).not.toHaveBeenCalled();
      }

      it('is refused as superseded (409, a warning, not a 500) once D+1 is recorded, and writes nothing', async () => {
        const h = harness();
        await seedTwoDays(h);
        const early = await h.service.claim(MEMBER, D1_MIDNIGHT);
        expect(early.granted).toMatchObject({ cycle_day: 1, streak_length: 1 });

        const caught = await h.service.claim(MEMBER, D_LAST_MS).catch((e) => e);

        expectSuperseded(caught);
        expect(dayRows(h)).toEqual([
          ['2026-09-25', 1],
          ['2026-09-26', 2],
          ['2026-09-28', 1],
        ]);
        expect(h.points.committed({})).toHaveLength(3);
      });

      it('answers a status read on the older day the same way', async () => {
        const h = harness();
        await seedTwoDays(h);
        await h.service.claim(MEMBER, D1_MIDNIGHT);
        expectSuperseded(
          await h.service.getStatus(MEMBER, D_LAST_MS).catch((e) => e),
        );
      });

      it('is refused as superseded when both race and D+1 starts first', async () => {
        const h = harness();
        await seedTwoDays(h);

        const [early, late] = await Promise.allSettled([
          h.service.claim(MEMBER, D1_MIDNIGHT),
          h.service.claim(MEMBER, D_LAST_MS),
        ]);

        expect(early).toMatchObject({
          status: 'fulfilled',
          value: { day_key: '2026-09-28', replayed: false },
        });
        expect(late.status).toBe('rejected');
        expectSuperseded((late as PromiseRejectedResult).reason);
        expect(dayRows(h)).toEqual([
          ['2026-09-25', 1],
          ['2026-09-26', 2],
          ['2026-09-28', 1],
        ]);
      });

      it('still answers its own grant when it committed first and D+1 commits before its read-back', async () => {
        const h = harness();
        await seedTwoDays(h);
        // Hold the day-D request between its commit and its read-back (the
        // session end sits between the two) while the D+1 claim commits.
        const db = h.checkinModel.db as {
          startSession: () => Promise<FakeSession>;
        };
        const start = db.startSession;
        let early: Promise<unknown> | undefined;
        db.startSession = async () => {
          db.startSession = start;
          const session = await start();
          const end = session.endSession.bind(session);
          session.endSession = async () => {
            await end();
            early = h.service.claim(MEMBER, D1_MIDNIGHT);
            await early;
          };
          return session;
        };

        const late = await h.service.claim(MEMBER, D_LAST_MS);

        expect(late).toMatchObject({
          day_key: '2026-09-27',
          replayed: false,
          granted: { cycle_day: 3, streak_length: 3 },
          cycle: { current_day: 3, claimed_today: true },
        });
        await expect(early).resolves.toMatchObject({
          day_key: '2026-09-28',
          granted: { cycle_day: 4, streak_length: 4 },
        });
        expect(dayRows(h)).toEqual([
          ['2026-09-25', 1],
          ['2026-09-26', 2],
          ['2026-09-27', 3],
          ['2026-09-28', 4],
        ]);
        expect(error).not.toHaveBeenCalled();
      });

      it('still fails closed as corruption (500, error log) on a row two or more days ahead', async () => {
        const h = harness();
        await seedTwoDays(h);
        await h.service.claim(MEMBER, new Date('2026-09-30T05:00:00.000Z'));

        const caught = await h.service.claim(MEMBER, D_LAST_MS).catch((e) => e);

        expect(caught).toBeInstanceOf(InternalServerErrorException);
        expect(error).toHaveBeenCalledWith('daily_checkin_state_invalid');
        expect(h.points.committed({})).toHaveLength(3);
      });
    });

    it.each([
      [
        'month',
        '2026-09-30T16:59:59.999Z',
        '2026-09-30T17:00:00.000Z',
        '2026-10-01',
      ],
      [
        'year',
        '2026-12-31T16:59:59.999Z',
        '2026-12-31T17:00:00.000Z',
        '2027-01-01',
      ],
      [
        'leap day',
        '2028-02-28T17:00:00.000Z',
        '2028-02-29T17:00:00.000Z',
        '2028-03-01',
      ],
    ])(
      'treats the %s rollover as consecutive days',
      async (_label, first, second, secondKey) => {
        const h = harness();
        await h.service.claim(MEMBER, new Date(first));
        const next = await h.service.claim(MEMBER, new Date(second));
        expect(next.day_key).toBe(secondKey);
        expect(next.granted).toMatchObject({ cycle_day: 2, streak_length: 2 });
      },
    );
  });

  describe('Day-7 free-withdrawal coupon', () => {
    beforeEach(() => {
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '1';
    });

    it('issues one waive coupon bound to the member, in the same commit as the points', async () => {
      const h = harness();
      const replies = await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
      const seventh = replies[6];

      expect(seventh.granted).toEqual({
        points: 50,
        cycle_day: 7,
        streak_length: 7,
        coupon_issued: true,
      });
      const issued = h.coupons.committed();
      expect(issued).toHaveLength(1);
      expect(issued[0]).toMatchObject({
        discount_mode: 'waive',
        currency: 'THB',
        quantity: 1,
        usage_per_user: 1,
        applies_to: ['bank_transfer'],
        source: 'daily_checkin',
        source_key: `daily_checkin:${MEMBER}:2026-09-01`,
      });
      expect(String(issued[0].assigned_user_id)).toBe(MEMBER);
      expect(
        String(h.checkins.committed({ day_key: '2026-09-07' })[0].coupon_id),
      ).toBe(String(issued[0]._id));

      expect(seventh.coupon).toEqual({
        status: 'active',
        code: issued[0].code,
        expires_at: (issued[0].end_at as Date).toISOString(),
        currency: 'THB',
        eligible: false,
        ineligible_reason: 'already_holding',
      });
      expect(seventh.cycle.days[6]).toEqual({
        day: 7,
        points: 50,
        reward: 'points_and_withdraw_fee_waiver',
        state: 'claimed',
      });
      expect(h.eventProps('withdraw_fee_coupon_issued')).toEqual([
        { source: 'daily_checkin', discount_mode: 'waive' },
      ]);
      expect(JSON.stringify(h.capture.mock.calls)).not.toContain(
        String(issued[0].code),
      );
      expect(h.activity.committed()).toHaveLength(1);
    });

    it('never mints a second coupon for concurrent Day-7 claims', async () => {
      const h = harness();
      await claimDays(h, [0, 1, 2, 3, 4, 5]);
      const replies = await Promise.all(
        Array.from({ length: 4 }, () => h.service.claim(MEMBER, day(6))),
      );
      expect(replies.filter((r) => !r.replayed)).toHaveLength(1);
      expect(replies.every((r) => r.granted.coupon_issued)).toBe(true);
      expect(h.coupons.committed()).toHaveLength(1);
      expect(h.points.committed()).toHaveLength(7);
      expect(h.eventProps('withdraw_fee_coupon_issued')).toHaveLength(1);
    });

    it('rolls back the points and the check-in when the coupon write fails', async () => {
      const h = harness();
      await claimDays(h, [0, 1, 2, 3, 4, 5]);
      jest
        .spyOn(h.issuer, 'issue')
        .mockRejectedValueOnce(new Error('coupon store unavailable'));
      await expect(h.service.claim(MEMBER, day(6))).rejects.toThrow(
        'coupon store unavailable',
      );
      expect(h.points.committed()).toHaveLength(6);
      expect(h.checkins.committed({ day_key: '2026-09-07' })).toHaveLength(0);
      expect(h.coupons.committed()).toHaveLength(0);

      const retried = await h.service.claim(MEMBER, day(6));
      expect(retried.replayed).toBe(false);
      expect(retried.granted.coupon_issued).toBe(true);
      expect(h.points.committed()).toHaveLength(7);
    });

    it('grants points only on Day 7 while the coupon brake is off, and the card data says so', async () => {
      delete process.env.DAILY_CHECKIN_COUPON_ENABLED;
      const h = harness();
      const replies = await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
      expect(replies[6].granted.coupon_issued).toBe(false);
      expect(replies[6].cycle.days[6].reward).toBe('points');
      expect(replies[5].cycle.days[6].reward).toBe('points');
      expect(replies[6].coupon).toEqual({ status: 'none', eligible: false });
      expect(h.coupons.committed()).toHaveLength(0);
      expect(h.events()).not.toContain('withdraw_fee_coupon_issued');
    });

    it.each([
      ['phone_unverified', { verified_phone_e164: null }],
      ['lane_unsupported', { market: 'VN' }],
      [
        'deletion_scheduled',
        {
          deletion_requested_at: new Date('2026-09-01T00:00:00Z'),
          deletion_scheduled_for: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    ])('grants points only and explains %s', async (reason, member) => {
      const h = harness(member as Member);
      const before = await h.service.getStatus(MEMBER, day(0));
      expect(before.coupon).toEqual({
        status: 'none',
        eligible: false,
        ineligible_reason: reason,
      });
      const replies = await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
      expect(replies[6].granted).toMatchObject({
        points: 50,
        coupon_issued: false,
      });
      expect(replies[6].coupon).toEqual({
        status: 'none',
        eligible: false,
        ineligible_reason: reason,
      });
      expect(h.coupons.committed()).toHaveLength(0);
    });

    it('shows a verified TH member as eligible before Day 7', async () => {
      const h = harness();
      const status = await h.service.getStatus(MEMBER, day(0));
      expect(status.coupon).toEqual({ status: 'none', eligible: true });
    });

    it('grants points only when the member still holds an unused coupon from an earlier cycle', async () => {
      const h = harness();
      await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
      const first = h.coupons.committed();
      expect(first).toHaveLength(1);

      const replies = await claimDays(h, [7, 8, 9, 10, 11, 12, 13]);
      expect(replies[6].granted).toMatchObject({
        cycle_day: 7,
        points: 50,
        coupon_issued: false,
      });
      expect(h.coupons.committed()).toHaveLength(1);
      expect(replies[6].coupon).toMatchObject({
        status: 'active',
        code: first[0].code,
        eligible: false,
        ineligible_reason: 'already_holding',
      });
      expect(replies[6].cycle.days[6].reward).toBe('points');
    });

    describe('D8 budget alert hook', () => {
      it('starts the budget check after the commit that issued a coupon, with the claim clock', async () => {
        const h = harness();
        const committedAtCheck: number[] = [];
        h.recordIssued.mockImplementation(async () => {
          committedAtCheck.push(h.coupons.committed().length);
        });
        await claimDays(h, [0, 1, 2, 3, 4, 5]);
        await flushAsync();
        expect(h.recordIssued).not.toHaveBeenCalled();

        const seventh = await h.service.claim(MEMBER, day(6));
        await flushAsync();

        expect(seventh.granted.coupon_issued).toBe(true);
        expect(h.recordIssued).toHaveBeenCalledTimes(1);
        expect(h.recordIssued).toHaveBeenCalledWith(day(6));
        // The coupon was already committed when the check counted.
        expect(committedAtCheck).toEqual([1]);
      });

      it('does not count a replay or a concurrent loser as another coupon', async () => {
        const h = harness();
        await claimDays(h, [0, 1, 2, 3, 4, 5]);
        await Promise.all(
          Array.from({ length: 4 }, () => h.service.claim(MEMBER, day(6))),
        );
        await h.service.claim(MEMBER, day(6));
        await flushAsync();

        expect(h.coupons.committed()).toHaveLength(1);
        expect(h.recordIssued).toHaveBeenCalledTimes(1);
      });

      it('does not run on a Day 7 that issued no coupon', async () => {
        const h = harness();
        await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
        await claimDays(h, [7, 8, 9, 10, 11, 12, 13]);
        await flushAsync();
        // Second Day 7 was already_holding: points only.
        expect(h.coupons.committed()).toHaveLength(1);
        expect(h.recordIssued).toHaveBeenCalledTimes(1);

        delete process.env.DAILY_CHECKIN_COUPON_ENABLED;
        const braked = harness();
        await claimDays(braked, [0, 1, 2, 3, 4, 5, 6]);
        await flushAsync();
        expect(braked.recordIssued).not.toHaveBeenCalled();
      });

      it('still answers the Day-7 claim when the budget check rejects', async () => {
        const h = harness();
        h.recordIssued.mockRejectedValue(new Error('alert store down'));
        const replies = await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
        await flushAsync();

        expect(replies[6].replayed).toBe(false);
        expect(replies[6].granted.coupon_issued).toBe(true);
        expect(h.coupons.committed()).toHaveLength(1);
      });

      it('still answers the Day-7 claim when the budget check throws synchronously', async () => {
        const h = harness();
        h.recordIssued.mockImplementation(() => {
          throw new Error('not a promise');
        });
        const replies = await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
        await flushAsync();

        expect(replies[6].granted.coupon_issued).toBe(true);
      });

      it('does not hold the Day-7 reply while the budget check is still running', async () => {
        const h = harness();
        h.recordIssued.mockImplementation(() => new Promise<void>(() => {}));

        const replies = await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);

        expect(replies[6].granted.coupon_issued).toBe(true);
        expect(h.recordIssued).toHaveBeenCalledTimes(1);
      });
    });

    it('reports a used coupon without its code', async () => {
      const h = harness();
      await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
      const [coupon] = h.coupons.committed();
      coupon.quantity_used = 1;
      const status = await h.service.getStatus(MEMBER, day(7));
      expect(status.coupon).toEqual({
        status: 'redeemed',
        expires_at: (coupon.end_at as Date).toISOString(),
        currency: 'THB',
        eligible: true,
      });
      expect(JSON.stringify(status)).not.toContain(String(coupon.code));
    });
  });

  describe('optional ad boost', () => {
    it('is null while rewarded ads are off', async () => {
      const h = harness();
      await h.service.claim(MEMBER, day(0));
      expect((await h.service.getStatus(MEMBER, day(0))).boost).toBeNull();
      expect(await h.service.todayBoostQuote(MEMBER, day(0))).toBeNull();
    });

    it('offers min(base, 50 - base) only after today is claimed, and never on a 50-point day', async () => {
      process.env.REWARDED_ADS_ENABLED = '1';
      const h = harness();

      const unclaimed = await h.service.getStatus(MEMBER, day(0));
      expect(unclaimed.boost).toEqual({
        available: false,
        points: 5,
        claimed: false,
      });
      expect(await h.service.todayBoostQuote(MEMBER, day(0))).toBeNull();

      await h.service.claim(MEMBER, day(0));
      expect((await h.service.getStatus(MEMBER, day(0))).boost).toEqual({
        available: true,
        points: 5,
        claimed: false,
      });
      expect(await h.service.todayBoostQuote(MEMBER, day(0))).toEqual({
        day_key: '2026-09-01',
        base_points: 5,
        boost_points: 5,
      });

      const boosts = [];
      for (let offset = 1; offset <= 6; offset += 1) {
        await h.service.claim(MEMBER, day(offset));
        boosts.push((await h.service.getStatus(MEMBER, day(offset))).boost);
      }
      expect(boosts.map((b) => b?.points)).toEqual([10, 15, 20, 25, 15, 0]);
      expect(boosts[5]).toEqual({
        available: false,
        points: 0,
        claimed: false,
      });
      expect(await h.service.todayBoostQuote(MEMBER, day(6))).toBeNull();
    });

    it('reports a boost already consumed today as claimed', async () => {
      process.env.REWARDED_ADS_ENABLED = '1';
      const h = harness();
      await h.service.claim(MEMBER, day(0));
      h.permits.insert({
        user_id: new Types.ObjectId(MEMBER),
        placement_id: 'daily_checkin_boost',
        status: 'consumed',
        day_key: '2026-09-01',
      });
      expect((await h.service.getStatus(MEMBER, day(0))).boost).toEqual({
        available: false,
        points: 5,
        claimed: true,
      });
    });
  });

  describe('storage readiness', () => {
    it('creates the collection and its indexes before the first claim transaction', async () => {
      const h = harness();
      const createCollection = jest.spyOn(h.checkinModel, 'createCollection');
      const createIndexes = jest.spyOn(h.checkinModel, 'createIndexes');
      await h.service.claim(MEMBER, day(0));
      await h.service.claim(MEMBER, day(1));
      expect(createCollection).toHaveBeenCalledTimes(1);
      expect(createIndexes).toHaveBeenCalledTimes(1);
    });

    it('refuses to claim, and grants nothing, while the unique index cannot be ensured', async () => {
      const h = harness();
      jest
        .spyOn(h.checkinModel, 'createIndexes')
        .mockRejectedValueOnce(new Error('index build failed'));
      await expect(h.service.claim(MEMBER, day(0))).rejects.toThrow();
      expect(h.points.docs).toHaveLength(0);
      expect(h.checkins.docs).toHaveLength(0);

      const retried = await h.service.claim(MEMBER, day(0));
      expect(retried.replayed).toBe(false);
    });

    it('does not fail module init when Mongo is not ready yet', async () => {
      const h = harness();
      jest
        .spyOn(h.checkinModel, 'createCollection')
        .mockRejectedValueOnce(new Error('buffering timed out'));
      await expect(h.service.onModuleInit()).resolves.toBeUndefined();
    });
  });

  describe('ledger conflicts', () => {
    it('fails closed when the day key is already bound to a different ledger effect', async () => {
      const h = harness();
      h.points.insert({
        user_id: new Types.ObjectId(MEMBER),
        point: 999,
        type: 'add',
        action: 'daily_checkin',
        conversion_id: 0,
        idempotency_key: `daily_checkin:${MEMBER}:2026-09-01`,
      });
      await expect(h.service.claim(MEMBER, day(0))).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(h.checkins.committed()).toHaveLength(0);
      expect(h.points.committed()).toHaveLength(1);
    });
  });
});
