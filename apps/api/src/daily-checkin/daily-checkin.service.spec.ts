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

import { MongoDailyCheckinMemberAdapter } from './daily-checkin-member.mongo.adapter';
import { DailyCheckinService } from './daily-checkin.service';
import {
  FakeCollection,
  fakeModel,
  fakePorts,
  type FakeSession,
} from './testing/fake-mongo';

/**
 * Daily Rewards claim and status, against an in-memory Mongo stand-in that
 * enforces the real unique indexes and transaction visibility (see
 * testing/fake-mongo.ts). The properties pinned here are the money ones: one
 * ledger row per member per Bangkok day, all-or-nothing writes, and replays
 * that report success without granting twice.
 *
 * Production port: v2's Day-7 coupon (S10 issuer, D8 budget alert) is not
 * ported, so its describe block is replaced by a "left out" test that pins it
 * off whatever the environment says. The rewarded-ad boost comes from the
 * rewarded-ad double (src/ads/rewarded-ads-double.service.ts, tested there);
 * here it is a stub, and these tests pin what the status asks it and that it
 * can never fail a status or a claim.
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

function harness(
  member: Member = {},
  dailyCheckinBoost: jest.Mock = jest.fn(async () => null),
) {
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
  const users = new FakeCollection('users');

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
  const userModel = fakeModel(users);

  const { pointPort, checkinPort, transactions } = fakePorts(
    pointModel,
    checkinModel,
  );
  const capture = jest.fn(async (..._args: unknown[]) => undefined);
  const service = new DailyCheckinService(
    checkinPort,
    new MongoDailyCheckinMemberAdapter(userModel as never),
    pointPort,
    transactions,
    { capture } as never,
    { dailyCheckinBoost } as never,
  );

  return {
    service,
    capture,
    dailyCheckinBoost,
    pointModel,
    checkins,
    points,
    users,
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
      // Production port: v2's coupon brake is not read, so Day 7 stays
      // points only even with it set.
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '1';
      expect(h.service.getSchedule().days[6]).toEqual({
        day: 7,
        points: 50,
        reward: 'points',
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

  // Production port: v2's Day-7 free-withdrawal coupon (withdraw-fee
  // coupons) is not ported. This replaces v2's coupon block and pins that it
  // cannot turn on: Day 7 pays points only. The boost is the rewarded-ad
  // double's answer (stubbed here; null while its switches are off).
  describe('Day-7 coupon (left out of the port) and the ad boost', () => {
    it('grants points only on Day 7 even with v2 coupon and ads switches set', async () => {
      process.env.DAILY_CHECKIN_COUPON_ENABLED = '1';
      process.env.REWARDED_ADS_ENABLED = '1';
      const h = harness();
      const replies = await claimDays(h, [0, 1, 2, 3, 4, 5, 6]);
      expect(replies[6].granted).toEqual({
        points: 50,
        cycle_day: 7,
        streak_length: 7,
        coupon_issued: false,
      });
      expect(replies[5].cycle.days[6].reward).toBe('points');
      expect(replies[6].cycle.days[6]).toEqual({
        day: 7,
        points: 50,
        reward: 'points',
        state: 'claimed',
      });
      expect(replies[6].coupon).toEqual({ status: 'none', eligible: false });
      expect(replies[6].boost).toBeNull();
      expect(h.events()).not.toContain('withdraw_fee_coupon_issued');
      expect(
        h.checkins.committed({ day_key: '2026-09-07' })[0],
      ).not.toHaveProperty('coupon_id');
    });

    it('reports no boost while the rewarded-ad double answers null (its switches off)', async () => {
      process.env.REWARDED_ADS_ENABLED = '1';
      const h = harness();
      expect((await h.service.getStatus(MEMBER, day(0))).boost).toBeNull();
      await h.service.claim(MEMBER, day(0));
      expect((await h.service.getStatus(MEMBER, day(0))).boost).toBeNull();
    });

    it("asks the double with today's scheduled base before the claim and the granted points after it", async () => {
      const boost = { available: true, points: 5, claimed: false };
      const h = harness(
        {},
        jest.fn(async () => boost),
      );
      const before = await h.service.getStatus(MEMBER, day(0));
      expect(before.boost).toEqual(boost);
      expect(h.dailyCheckinBoost).toHaveBeenLastCalledWith({
        userId: new Types.ObjectId(MEMBER),
        dayKey: '2026-09-01',
        claimedToday: false,
        basePoints: 5,
      });
      const claimed = await h.service.claim(MEMBER, day(0));
      expect(claimed.boost).toEqual(boost);
      expect(h.dailyCheckinBoost).toHaveBeenLastCalledWith({
        userId: new Types.ObjectId(MEMBER),
        dayKey: '2026-09-01',
        claimedToday: true,
        basePoints: 5,
      });
    });

    it('never fails the claim or the status when the boost lookup rejects', async () => {
      const h = harness(
        {},
        jest.fn(async () => {
          throw new Error('ads store down');
        }),
      );
      const claimed = await h.service.claim(MEMBER, day(0));
      expect(claimed.granted.points).toBe(5);
      expect(claimed.boost).toBeNull();
      expect((await h.service.getStatus(MEMBER, day(0))).boost).toBeNull();
    });
  });

  describe('daily point cap', () => {
    it('never grants more than the 50-point cap for one member on one Bangkok day', async () => {
      process.env.DAILY_CHECKIN_SCHEDULE = '50,50,50,50,50,50,50';
      const h = harness();
      const now = bangkokNoon('2026-09-27');
      await Promise.all(
        Array.from({ length: 6 }, () => h.service.claim(MEMBER, now)),
      );
      await h.service.claim(MEMBER, new Date('2026-09-27T16:59:59.999Z'));
      const total = h.points
        .committed()
        .reduce((sum, row) => sum + Number(row.point), 0);
      expect(total).toBe(50);
      expect((await h.service.getStatus(MEMBER, now)).daily_point_cap).toBe(50);
    });

    it('fails closed on a stored check-in above the cap instead of trusting it', async () => {
      const h = harness();
      h.checkins.insert({
        user_id: new Types.ObjectId(MEMBER),
        day_key: '2026-09-01',
        cycle_id: '2026-09-01',
        cycle_day: 1,
        streak_length: 1,
        points: 51,
        schedule_version: 'x',
        point_idempotency_key: `daily_checkin:${MEMBER}:2026-09-01`,
      });
      await expect(h.service.claim(MEMBER, day(1))).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      expect(h.points.docs).toHaveLength(0);
    });
  });

  describe('member gate', () => {
    it('refuses a token whose member row is gone: 401, nothing granted', async () => {
      const h = harness();
      h.users.docs.splice(0, h.users.docs.length);
      await expect(h.service.claim(MEMBER, day(0))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(h.service.getStatus(MEMBER, day(0))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(h.points.docs).toHaveLength(0);
      expect(h.checkins.docs).toHaveLength(0);
    });

    it('lets a member store failure through, never a 401 and never a grant', async () => {
      const h = harness();
      const down = new Error('the member store is down');
      const read = jest
        .spyOn(MongoDailyCheckinMemberAdapter.prototype, 'memberExists')
        .mockRejectedValue(down);
      try {
        await expect(h.service.claim(MEMBER, day(0))).rejects.toBe(down);
        await expect(h.service.getStatus(MEMBER, day(0))).rejects.toBe(down);
      } finally {
        read.mockRestore();
      }
      expect(h.points.docs).toHaveLength(0);
      expect(h.checkins.docs).toHaveLength(0);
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

    it('does not fail module init when Mongo is not ready yet, and the first claim retries the setup', async () => {
      const h = harness();
      const createCollection = jest
        .spyOn(h.checkinModel, 'createCollection')
        .mockRejectedValueOnce(new Error('buffering timed out'));
      expect(() => h.service.onModuleInit()).not.toThrow();
      await new Promise((resolve) => setImmediate(resolve));

      const first = await h.service.claim(MEMBER, day(0));
      expect(first.replayed).toBe(false);
      expect(createCollection).toHaveBeenCalledTimes(2);
    });

    // The API opens its port before Mongo connects (lazyConnection in
    // app.module) so Cloud Run's startup probe passes. Awaiting the
    // collection and index setup in onModuleInit would hold every boot on
    // Mongo, even with the feature dark.
    it('does not hold up boot while Mongo is connecting; the first claim waits for the setup instead', async () => {
      const h = harness();
      let release: () => void = () => {};
      jest.spyOn(h.checkinModel, 'createCollection').mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(undefined as never);
          }) as never,
      );

      expect(h.service.onModuleInit()).toBeUndefined();

      let settled = false;
      const claim = h.service.claim(MEMBER, day(0));
      void claim.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(h.points.docs).toHaveLength(0);

      release();
      await expect(claim).resolves.toMatchObject({ replayed: false });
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
