import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import { RewardedAdsDoubleService } from './rewarded-ads-double.service';
import { RewardedAdsSsvError } from './rewarded-ads-ssv';
import { RewardedAdsService } from './rewarded-ads.service';
import {
  createFakeAdsStore,
  type FakeAdsStore,
} from './testing/fake-ads-store';

/*
 * "Watch an ad to double your reward", end to end over the in-memory store
 * (permit -> Google SSV -> mint). The store enforces the same unique indexes
 * as the schemas, so the one-double-per-grant and concurrency cases exercise
 * the real fences, not a mocked return value.
 */

const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const QUEST = '65c000000000000000000003';
const REFEREE = '64b000000000000000000009';
const OUR_UNIT = 'ca-app-pub-1111/2222';
// 2026-10-24 17:00 Bangkok.
const NOW = new Date('2026-10-24T10:00:00.000Z');
const DAY = '2026-10-24';
const YESTERDAY_NOON = new Date('2026-10-23T05:00:00.000Z');

const CHECKIN_KEY = `daily_checkin:${USER}:${DAY}`;
const QUEST_IDENTITY = `quest:${QUEST}:task:task_alpha:user:${USER}`;
const QUEST_KEY = `${QUEST_IDENTITY}:epoch:0`;

type Harness = {
  store: FakeAdsStore;
  service: RewardedAdsService;
  double: RewardedAdsDoubleService;
  clock: { now: Date };
  ssv: (input: {
    permitId: string;
    tx: string;
    userId?: string;
    adUnit?: string;
    now?: Date;
  }) => ReturnType<RewardedAdsService['handleSsv']>;
};

function makeHarness(): Harness {
  const clock = { now: NOW };
  const store = createFakeAdsStore(() => clock.now);
  const verify = jest.fn(async (queryString: string) =>
    JSON.parse(queryString),
  );
  const permits = new MongoRewardedAdPermitAdapter(store.permitModel as never);
  const double = new RewardedAdsDoubleService(
    new MongoAdDoubleLedgerAdapter(store.pointModel as never),
    permits,
  );
  const service = new RewardedAdsService(
    permits,
    store.pointService as never,
    { verify } as never,
    double,
  );
  return {
    store,
    service,
    double,
    clock,
    ssv: ({
      permitId,
      tx,
      userId = USER,
      adUnit = OUR_UNIT,
      now = clock.now,
    }) =>
      service.handleSsv({
        queryString: JSON.stringify({
          custom_data: permitId,
          transaction_id: tx,
          user_id: userId,
          ad_unit: adUnit,
        }),
        now,
      }),
  };
}

function seedPoint(
  store: FakeAdsStore,
  row: {
    key: string;
    point: number;
    action: string;
    userId?: string;
    type?: 'add' | 'remove';
    createdAt?: Date;
  },
) {
  return store.points.insert({
    user_id: new Types.ObjectId(row.userId ?? USER),
    point: row.point,
    conversion_id: 0,
    type: row.type ?? 'add',
    action: row.action,
    idempotency_key: row.key,
    ...(row.createdAt
      ? { createdAt: row.createdAt, updatedAt: row.createdAt }
      : {}),
  });
}

function seedCheckin(store: FakeAdsStore, point = 20) {
  return seedPoint(store, { key: CHECKIN_KEY, point, action: 'daily_checkin' });
}

function seedQuestTask(store: FakeAdsStore, point = 30, createdAt?: Date) {
  return seedPoint(store, {
    key: QUEST_KEY,
    point,
    action: 'quest_task_v2',
    createdAt,
  });
}

function doubles(store: FakeAdsStore) {
  return store.points.docs.filter((row) =>
    String(row.idempotency_key).startsWith('ad_double:'),
  );
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return {
      type: (error as object).constructor,
      body: (error as { getResponse?: () => unknown }).getResponse?.(),
    };
  }
  throw new Error('expected a refusal');
}

/**
 * The quest reversal commits between resolve and mint: the next double mint
 * finds the award already reversed (a test-only hook on the fake point service).
 */
function reverseAwardBeforeNextMint(
  store: FakeAdsStore,
  compensationKey: string,
) {
  const mint = store.pointService.addPointsUnderMemberLock;
  let armed = true;
  store.pointService.addPointsUnderMemberLock = jest.fn(
    async (...args: Parameters<typeof mint>) => {
      if (armed) {
        armed = false;
        seedPoint(store, {
          key: compensationKey,
          point: 30,
          action: 'quest_task_v2',
          type: 'remove',
        });
      }
      return mint(...args);
    },
  );
}

/** Net points across one quest task and its double: adds minus removes. */
function netForTask(store: FakeAdsStore) {
  return store.points.docs
    .filter((row) => String(row.idempotency_key).includes(QUEST_IDENTITY))
    .reduce(
      (sum, row) => sum + (row.type === 'add' ? 1 : -1) * Number(row.point),
      0,
    );
}

const CHECKIN_REF = { source: 'daily_checkin' };
const QUEST_REF = {
  source: 'quest_task',
  questId: QUEST,
  taskKey: 'task_alpha',
};

describe('rewarded-ad double reward', () => {
  const previous = { ...process.env };

  beforeEach(() => {
    process.env.REWARDED_ADS_ENABLED = '1';
    process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
    process.env.ADMOB_REWARDED_AD_UNIT_IDS = OUR_UNIT;
    delete process.env.REWARDED_ADS_DOUBLE_MAX_POINTS;
    delete process.env.REWARDED_ADS_DAILY_CAP;
    delete process.env.REWARDED_ADS_POINTS;
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  });

  describe('a valid double', () => {
    it("doubles today's check-in once, as a daily_checkin_boost row worth the original points", async () => {
      const h = makeHarness();
      seedCheckin(h.store, 20);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      expect(permit).toMatchObject({ rewardPoints: 20, remainingToday: 4 });

      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({
        ok: true,
        minted: true,
      });
      expect(doubles(h.store)).toEqual([
        expect.objectContaining({
          idempotency_key: `ad_double:v1:${CHECKIN_KEY}`,
          point: 20,
          action: 'daily_checkin_boost',
          conversion_id: 0,
          type: 'add',
        }),
      ]);
      expect(String(doubles(h.store)[0].user_id)).toBe(USER);
    });

    it("accepts the Daily Rewards card's daily_checkin_boost placement as a double of today's check-in", async () => {
      const h = makeHarness();
      seedCheckin(h.store, 15);
      const permit = await h.service.issuePermit(
        USER,
        'daily_checkin_boost',
        NOW,
      );
      expect(permit.rewardPoints).toBe(15);
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      expect(doubles(h.store)).toHaveLength(1);
    });

    it('keeps a check-in day inside its 50-point ceiling (35 doubles to +15)', async () => {
      const h = makeHarness();
      seedCheckin(h.store, 35);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      expect(permit.rewardPoints).toBe(15);
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      expect(doubles(h.store)[0].point).toBe(15);
    });

    it('doubles a quest task reward under a non-quest key and action', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      const [row] = doubles(h.store);
      expect(row).toMatchObject({
        idempotency_key: `ad_double:v1:${QUEST_IDENTITY}`,
        point: 30,
        action: 'quest_task_ad_double',
      });
      // The v2 leaderboard counts every key under quest:{id}:task:.
      expect(String(row.idempotency_key).startsWith('quest:')).toBe(false);
    });

    it('caps the double at REWARDED_ADS_DOUBLE_MAX_POINTS (default 50)', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 80);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      expect(permit.rewardPoints).toBe(50);
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      expect(doubles(h.store)[0].point).toBe(50);

      process.env.REWARDED_ADS_DOUBLE_MAX_POINTS = '12';
      const h2 = makeHarness();
      seedQuestTask(h2.store, 80);
      const second = await h2.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      expect(second.rewardPoints).toBe(12);
      await h2.ssv({ permitId: second.permitId, tx: 'tx-2' });
      expect(doubles(h2.store)[0].point).toBe(12);
    });

    it('refuses with 503 when the max is misconfigured', async () => {
      process.env.REWARDED_ADS_DOUBLE_MAX_POINTS = 'lots';
      const h = makeHarness();
      seedCheckin(h.store);
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, CHECKIN_REF),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('ownership', () => {
    it("cannot name another member's grant: the lookup is keyed by the session member", async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30); // USER's grant
      const refused = await refusal(
        h.service.issuePermit(OTHER, 'double_reward', NOW, QUEST_REF),
      );
      expect(refused.type).toBe(ForbiddenException);
      expect(refused.body).toMatchObject({
        code: 'REWARDED_ADS_DOUBLE_UNAVAILABLE',
      });
    });

    it('refuses a ledger row whose owner does not match its key', async () => {
      const h = makeHarness();
      seedPoint(h.store, {
        key: CHECKIN_KEY,
        point: 20,
        action: 'daily_checkin',
        userId: OTHER,
      });
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, CHECKIN_REF),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("refuses an SSV whose user is not the permit's member", async () => {
      const h = makeHarness();
      seedCheckin(h.store);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1', userId: OTHER }),
      ).rejects.toBeInstanceOf(RewardedAdsSsvError);
      expect(doubles(h.store)).toHaveLength(0);
    });
  });

  describe('source allowlist', () => {
    it.each([
      ['a referral', { source: 'referral' }],
      ['an admin grant', { source: 'admin_grant' }],
      ['cashback', { source: 'purchase' }],
      ['an ad reward', { source: 'ad_reward' }],
      ['no reference', undefined],
    ])('rejects %s as a grant reference (400)', async (_label, grant) => {
      const h = makeHarness();
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, grant),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a grant reference on the daily_bonus placement', async () => {
      const h = makeHarness();
      await expect(
        h.service.issuePermit(USER, 'daily_bonus', NOW, CHECKIN_REF),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      [
        'an admin grant booked under the check-in key',
        CHECKIN_KEY,
        'admin_grant:bonus',
        CHECKIN_REF,
      ],
      [
        'a GoGoPass quest bonus',
        QUEST_KEY,
        'quest_task_v2_gogopass_bonus',
        QUEST_REF,
      ],
      ['a purchase row', QUEST_KEY, 'purchase', QUEST_REF],
    ])('refuses %s (403)', async (_label, key, action, ref) => {
      const h = makeHarness();
      seedPoint(h.store, { key, point: 20, action });
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, ref),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('never finds a referral quest task, whose key has a referrer and referee', async () => {
      const h = makeHarness();
      seedPoint(h.store, {
        key: `quest:${QUEST}:task:task_alpha:referrer:${USER}:referee:${REFEREE}:epoch:0`,
        point: 30,
        action: 'quest_task_v2',
      });
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, QUEST_REF),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses a quest task reward that was reversed', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      seedPoint(h.store, {
        key: `${QUEST_KEY}:compensation`,
        point: 30,
        action: 'quest_task_v2',
        type: 'remove',
      });
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, QUEST_REF),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses a 50-point check-in day: there is nothing left under the ceiling', async () => {
      const h = makeHarness();
      seedCheckin(h.store, 50);
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, CHECKIN_REF),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('same Bangkok day', () => {
    it('refuses a quest task reward granted yesterday', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30, YESTERDAY_NOON);
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, QUEST_REF),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("refuses when only yesterday's check-in exists", async () => {
      const h = makeHarness();
      seedPoint(h.store, {
        key: `daily_checkin:${USER}:2026-10-23`,
        point: 20,
        action: 'daily_checkin',
      });
      await expect(
        h.service.issuePermit(USER, 'double_reward', NOW, CHECKIN_REF),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("mints a permit issued before midnight whose SSV lands just after, on the permit's day", async () => {
      const h = makeHarness();
      const beforeMidnight = new Date('2026-10-24T16:55:00.000Z'); // 23:55 Bangkok
      h.clock.now = beforeMidnight;
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        beforeMidnight,
        QUEST_REF,
      );
      const afterMidnight = new Date('2026-10-24T17:05:00.000Z'); // 00:05 next day
      h.clock.now = afterMidnight;
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1', now: afterMidnight }),
      ).resolves.toEqual({ ok: true, minted: true });
      const stored = h.store.permits.docs.find(
        (doc) => doc.permit_id === permit.permitId,
      );
      expect(stored?.day_key).toBe(DAY);
    });
  });

  describe('re-checked at mint time', () => {
    it('mints nothing when the quest reward was reversed after the permit', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      seedPoint(h.store, {
        key: `${QUEST_KEY}:compensation`,
        point: 30,
        action: 'quest_task_v2',
        type: 'remove',
      });
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({
        ok: true,
        minted: false,
        reason: 'grant_ineligible',
      });
      expect(doubles(h.store)).toHaveLength(0);
    });

    it('mints nothing when REWARDED_ADS_DOUBLE_ENABLED is switched off after the permit', async () => {
      const h = makeHarness();
      seedCheckin(h.store);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      process.env.REWARDED_ADS_DOUBLE_ENABLED = '0';
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({
        ok: true,
        minted: false,
        reason: 'disabled',
      });
      expect(doubles(h.store)).toHaveLength(0);
    });

    it('still enforces the SSV ad-unit allowlist on a double', async () => {
      const h = makeHarness();
      seedCheckin(h.store);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      await expect(
        h.ssv({
          permitId: permit.permitId,
          tx: 'tx-1',
          adUnit: 'ca-app-pub-9999/0000',
        }),
      ).rejects.toBeInstanceOf(RewardedAdsSsvError);
      expect(doubles(h.store)).toHaveLength(0);
    });
  });

  describe('one double per grant', () => {
    it('refuses a second permit once the grant is doubled', async () => {
      const h = makeHarness();
      seedCheckin(h.store);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      const refused = await refusal(
        h.service.issuePermit(USER, 'double_reward', NOW, CHECKIN_REF),
      );
      expect(refused.type).toBe(ForbiddenException);
      expect(refused.body).toMatchObject({
        code: 'REWARDED_ADS_DOUBLE_UNAVAILABLE',
      });
      // The card's own placement answers with the code the app already handles.
      const aliased = await refusal(
        h.service.issuePermit(USER, 'daily_checkin_boost', NOW),
      );
      expect(aliased.body).toMatchObject({
        code: 'DAILY_CHECKIN_BOOST_UNAVAILABLE',
      });
    });

    it('answers a replayed SSV transaction with the same single row', async () => {
      const h = makeHarness();
      seedCheckin(h.store);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(doubles(h.store)).toHaveLength(1);
    });

    it('mints once when two concurrent callbacks carry different transactions for one permit', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      const results = await Promise.all([
        h.ssv({ permitId: permit.permitId, tx: 'tx-a' }),
        h.ssv({ permitId: permit.permitId, tx: 'tx-b' }),
      ]);
      expect(results.filter((result) => result.minted)).toHaveLength(1);
      expect(doubles(h.store)).toHaveLength(1);
      expect(doubles(h.store)[0].point).toBe(30);
    });

    it('mints once when two permits for the same grant are redeemed concurrently', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      // Two issued permits for one grant cannot come from issuePermit (one
      // issued permit per member); seed them to prove the fences behind it.
      for (const [permitId, userId] of [
        ['permit-a', USER],
        ['permit-b', USER],
      ] as const) {
        h.store.permits.docs.push({
          _id: new Types.ObjectId(),
          permit_id: permitId,
          user_id: new Types.ObjectId(userId),
          placement_id: 'double_reward',
          status: 'issued',
          day_key: DAY,
          expires_at: new Date(NOW.getTime() + 60_000),
          grant_source: 'quest_task',
          grant_key: QUEST_IDENTITY,
          reward_points: 30,
        });
      }
      const results = await Promise.all([
        h.ssv({ permitId: 'permit-a', tx: 'tx-a' }),
        h.ssv({ permitId: 'permit-b', tx: 'tx-b' }),
      ]);
      expect(results.filter((result) => result.minted)).toHaveLength(1);
      expect(results.find((result) => !result.minted)).toMatchObject({
        reason: 'already_doubled',
      });
      expect(doubles(h.store)).toHaveLength(1);
      expect(
        h.store.permits.docs.filter((doc) => doc.status === 'consumed'),
      ).toHaveLength(1);
    });
  });

  describe('shared daily cap', () => {
    it('counts doubles and daily bonuses against the same Bangkok-day cap', async () => {
      process.env.REWARDED_ADS_DAILY_CAP = '2';
      const h = makeHarness();
      seedCheckin(h.store);
      seedQuestTask(h.store, 30);

      const bonus = await h.service.issuePermit(USER, 'daily_bonus', NOW);
      await h.ssv({ permitId: bonus.permitId, tx: 'tx-bonus' });
      const double = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      expect(double.remainingToday).toBe(0);
      await h.ssv({ permitId: double.permitId, tx: 'tx-double' });

      for (const attempt of [
        h.service.issuePermit(USER, 'daily_bonus', NOW),
        h.service.issuePermit(USER, 'double_reward', NOW, QUEST_REF),
      ]) {
        const refused = await refusal(attempt);
        expect(refused.type).toBe(ForbiddenException);
        expect(refused.body).toMatchObject({ code: 'REWARDED_ADS_DAILY_CAP' });
      }
      await expect(h.service.getStatus(USER, NOW)).resolves.toMatchObject({
        remainingToday: 0,
        dailyCap: 2,
      });
    });

    it('mints nothing for a double whose SSV arrives after the cap filled', async () => {
      process.env.REWARDED_ADS_DAILY_CAP = '1';
      const h = makeHarness();
      seedCheckin(h.store);
      const double = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      // A daily bonus consumed the only slot in the meantime.
      h.store.permits.docs.push({
        _id: new Types.ObjectId(),
        permit_id: 'bonus-elsewhere',
        user_id: new Types.ObjectId(USER),
        placement_id: 'daily_bonus',
        status: 'consumed',
        day_key: DAY,
        expires_at: NOW,
        ssv_transaction_id: 'tx-elsewhere',
      });
      await expect(
        h.ssv({ permitId: double.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({
        ok: true,
        minted: false,
        reason: 'daily_cap',
      });
      expect(doubles(h.store)).toHaveLength(0);
    });
  });

  describe('outstanding permits', () => {
    it('returns the same outstanding permit for a repeated request for the same grant', async () => {
      const h = makeHarness();
      seedCheckin(h.store);
      const first = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      const again = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      expect(again.permitId).toBe(first.permitId);
      expect(again.rewardPoints).toBe(20);
    });

    it('supersedes an outstanding permit for something else instead of reusing it', async () => {
      const h = makeHarness();
      seedCheckin(h.store);
      const bonus = await h.service.issuePermit(USER, 'daily_bonus', NOW);
      const double = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      expect(double.permitId).not.toBe(bonus.permitId);
      expect(
        h.store.permits.docs.find((doc) => doc.permit_id === bonus.permitId)
          ?.status,
      ).toBe('expired');
      // The superseded daily-bonus permit can no longer mint anything.
      await expect(
        h.ssv({ permitId: bonus.permitId, tx: 'tx-old' }),
      ).resolves.toEqual({
        ok: true,
        minted: false,
        reason: 'expired',
      });
      expect(
        h.store.pointService.addPointsUnderMemberLock,
      ).not.toHaveBeenCalled();
    });
  });

  describe('a quest reward reversed after its double was granted (#4012)', () => {
    it('reverses a double minted just after its reward was reversed, in the same callback', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      reverseAwardBeforeNextMint(h.store, `${QUEST_KEY}:compensation`);

      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true });

      expect(doubles(h.store)).toEqual([
        expect.objectContaining({
          idempotency_key: `ad_double:v1:${QUEST_IDENTITY}`,
          type: 'add',
          point: 30,
          action: 'quest_task_ad_double',
        }),
        expect.objectContaining({
          idempotency_key: `ad_double:v1:${QUEST_IDENTITY}:compensation`,
          type: 'remove',
          point: 30,
          action: 'quest_task_ad_double',
          conversion_id: 0,
        }),
      ]);
      expect(netForTask(h.store)).toBe(0);
    });

    it('leaves the double reversed when Google retries the callback, and adds nothing', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      reverseAwardBeforeNextMint(h.store, `${QUEST_KEY}:compensation`);
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      expect(doubles(h.store)).toHaveLength(2);
      const rowsBefore = h.store.points.docs.length;

      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true, replay: true });

      expect(h.store.points.docs).toHaveLength(rowsBefore);
      expect(doubles(h.store)).toHaveLength(2);
      expect(netForTask(h.store)).toBe(0);
    });

    it('refuses a task re-earned after its reversal, and a later reversal writes no second double reversal', async () => {
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      reverseAwardBeforeNextMint(h.store, `${QUEST_KEY}:compensation`);
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      expect(doubles(h.store)).toHaveLength(2);

      // Re-earned at epoch 1: the same identity, so its one double is already there.
      seedPoint(h.store, {
        key: `${QUEST_IDENTITY}:epoch:1`,
        point: 30,
        action: 'quest_task_v2',
      });
      await expect(
        h.double.resolve(
          new Types.ObjectId(USER),
          { source: 'quest_task', questId: QUEST, taskKey: 'task_alpha' },
          DAY,
          50,
        ),
      ).resolves.toEqual({ ok: false, reason: 'already_doubled' });
      const refused = await refusal(
        h.service.issuePermit(USER, 'double_reward', NOW, QUEST_REF),
      );
      expect(refused.body).toMatchObject({
        code: 'REWARDED_ADS_DOUBLE_UNAVAILABLE',
      });

      // The epoch-1 reward is reversed as well. A Google retry of the first
      // callback re-checks the award and writes no second double reversal.
      seedPoint(h.store, {
        key: `${QUEST_IDENTITY}:epoch:1:compensation`,
        point: 30,
        action: 'quest_task_v2',
        type: 'remove',
      });
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true, replay: true });
      expect(doubles(h.store)).toHaveLength(2);
      expect(netForTask(h.store)).toBe(0);
    });
  });

  describe('after-mint reversal on retries and epochs (#4012)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('reverses a double on a Google retry when its reward was reversed after the mint', async () => {
      // Pins existing behaviour: replayDouble re-checks the award after its mint.
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      expect(doubles(h.store)).toHaveLength(1);
      seedPoint(h.store, {
        key: `${QUEST_KEY}:compensation`,
        point: 30,
        action: 'quest_task_v2',
        type: 'remove',
      });

      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true, replay: true });

      expect(doubles(h.store)).toHaveLength(2);
      expect(doubles(h.store)[1]).toMatchObject({
        idempotency_key: `ad_double:v1:${QUEST_IDENTITY}:compensation`,
        type: 'remove',
        point: 30,
      });
      expect(netForTask(h.store)).toBe(0);
    });

    it('does not reverse a double minted for a later epoch when only an earlier epoch was reversed', async () => {
      // Pins existing behaviour: the re-check reads the current epoch only.
      const h = makeHarness();
      // Epoch 0: awarded, then reversed, never doubled.
      seedQuestTask(h.store, 30);
      seedPoint(h.store, {
        key: `${QUEST_KEY}:compensation`,
        point: 30,
        action: 'quest_task_v2',
        type: 'remove',
      });
      // Epoch 1: awarded today.
      seedPoint(h.store, {
        key: `${QUEST_IDENTITY}:epoch:1`,
        point: 30,
        action: 'quest_task_v2',
      });
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );

      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true });

      expect(doubles(h.store)).toHaveLength(1);
      expect(doubles(h.store)[0]).toMatchObject({
        idempotency_key: `ad_double:v1:${QUEST_IDENTITY}`,
        type: 'add',
        point: 30,
      });
    });

    it('logs the after-mint reversal once, when its row is first written, however many retries re-check it', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      reverseAwardBeforeNextMint(h.store, `${QUEST_KEY}:compensation`);
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      for (let retry = 0; retry < 3; retry += 1) {
        await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      }

      expect(
        warn.mock.calls.filter(
          ([message]) => message === 'rewarded_ads_double_reversed_after_mint',
        ),
      ).toHaveLength(1);
    });
  });

  describe('a member merged before the reversal check could be trusted (#9046 review)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Every line a spy logged, as text, to check no id reached the log. */
    const logged = (spy: jest.SpyInstance) =>
      spy.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    const permitRow = (store: FakeAdsStore, id: string) =>
      store.permits.docs.find((doc) => doc.permit_id === id);
    const QUEST_DOUBLE = expect.objectContaining({
      idempotency_key: `ad_double:v1:${QUEST_IDENTITY}`,
      type: 'add',
      point: 30,
    });

    it('keeps a double paid just before its member was merged, and logs it for review without ids', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      // The member is open when the double pays; the merge lands once the
      // reversal check has started (#9046 round 4), so a merge state read
      // before the check would still find the member open.
      const check = h.double.reverseDoubleIfAwardReversed.bind(h.double);
      jest
        .spyOn(h.double, 'reverseDoubleIfAwardReversed')
        .mockImplementation(async (...args) => {
          h.store.members.merged.add(USER);
          return check(...args);
        });

      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true });

      expect(doubles(h.store)).toEqual([QUEST_DOUBLE]);
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_double_reversal_unverified',
      );
      expect(logged(error)).not.toMatch(
        new RegExp(`${USER}|${permit.permitId}`),
      );
      // Stored with the mark, so an operator can find it (#9046 review).
      expect(permitRow(h.store, permit.permitId)).toMatchObject({
        points_settled_at: NOW,
        points_settled_reason: 'double_reversal_unverified',
      });
    });

    it('logs it again on a Google retry once the member is merged, and answers the replay', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true });
      expect(error).not.toHaveBeenCalled();

      h.store.members.merged.add(USER);
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true, replay: true });

      expect(doubles(h.store)).toEqual([QUEST_DOUBLE]);
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_double_reversal_unverified',
      );
      // The first callback's check was trusted and its mark stays: the
      // retry's log is the only trace, and no reason is stored.
      expect(permitRow(h.store, permit.permitId)?.points_settled_at).toEqual(
        NOW,
      );
      expect(permitRow(h.store, permit.permitId)).not.toHaveProperty(
        'points_settled_reason',
      );
    });

    it('stores the reason when a Google retry is the first to mark a double whose reversal check it cannot trust', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      // The first callback pays, but its settle mark fails.
      const mark = jest
        .spyOn(h.store.permitModel, 'updateOne')
        .mockImplementation(() => {
          throw new Error('mark failed');
        });
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true });
      expect(
        permitRow(h.store, permit.permitId)?.points_settled_at,
      ).toBeUndefined();
      mark.mockRestore();

      h.store.members.merged.add(USER);
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).resolves.toEqual({ ok: true, minted: true, replay: true });

      expect(doubles(h.store)).toEqual([QUEST_DOUBLE]);
      expect(permitRow(h.store, permit.permitId)).toMatchObject({
        points_settled_at: NOW,
        points_settled_reason: 'double_reversal_unverified',
      });
    });

    it('marks a sweep repayment final when the member was merged before its check, and keeps the double', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const h = makeHarness();
      seedQuestTask(h.store, 30);
      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      h.store.pointService.addPointsUnderMemberLock.mockRejectedValueOnce(
        new Error('write failed'),
      );
      await expect(
        h.ssv({ permitId: permit.permitId, tx: 'tx-1' }),
      ).rejects.toThrow('write failed');
      expect(doubles(h.store)).toEqual([]);

      const later = new Date(NOW.getTime() + 30 * 60_000);
      h.store.pointService.memberMergeState.mockResolvedValueOnce('merged');
      await expect(h.service.settleUnsettledPermits(later)).resolves.toEqual({
        scanned: 1,
        settled: 0,
        final: 1,
        failed: 0,
        deferred: 0,
      });

      expect(doubles(h.store)).toEqual([QUEST_DOUBLE]);
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_settlement_final reason=double_reversal_unverified',
      );
      expect(permitRow(h.store, permit.permitId)).toMatchObject({
        points_settled_at: later,
        points_settled_reason: 'double_reversal_unverified',
      });
    });
  });

  describe('kill switch', () => {
    it('answers a double permit with 404 while REWARDED_ADS_DOUBLE_ENABLED is off', async () => {
      delete process.env.REWARDED_ADS_DOUBLE_ENABLED;
      const h = makeHarness();
      seedCheckin(h.store);
      for (const attempt of [
        h.service.issuePermit(USER, 'double_reward', NOW, CHECKIN_REF),
        h.service.issuePermit(USER, 'daily_checkin_boost', NOW),
      ]) {
        const refused = await refusal(attempt);
        expect(refused.type).toBe(NotFoundException);
        expect(refused.body).toMatchObject({ code: 'REWARDED_ADS_DISABLED' });
      }
      // The daily bonus is untouched.
      await expect(
        h.service.issuePermit(USER, 'daily_bonus', NOW),
      ).resolves.toMatchObject({
        remainingToday: 4,
      });
    });
  });

  describe('status', () => {
    it("counts the member's daily-bonus ad points as earnedPoints, never a double or another member's ad", async () => {
      process.env.REWARDED_ADS_POINTS = '10';
      const h = makeHarness();
      seedCheckin(h.store, 20);
      const bonus = await h.service.issuePermit(USER, 'daily_bonus', NOW);
      await expect(
        h.ssv({ permitId: bonus.permitId, tx: 'tx-bonus' }),
      ).resolves.toEqual({ ok: true, minted: true });
      const double = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        CHECKIN_REF,
      );
      await expect(
        h.ssv({ permitId: double.permitId, tx: 'tx-double' }),
      ).resolves.toEqual({ ok: true, minted: true });
      seedPoint(h.store, {
        key: 'ssv:tx-other-member',
        point: 10,
        action: 'ad_reward',
        userId: OTHER,
      });

      await expect(h.service.getStatus(USER, NOW)).resolves.toMatchObject({
        pointsPerAd: 10,
        earnedPoints: 10,
      });
    });

    it('reports no double block while the switch is off', async () => {
      delete process.env.REWARDED_ADS_DOUBLE_ENABLED;
      const h = makeHarness();
      seedCheckin(h.store);
      await expect(h.service.getStatus(USER, NOW)).resolves.toMatchObject({
        double: null,
      });
    });

    it('does not list a quest task grant whose reward was reversed, and keeps the check-in', async () => {
      const h = makeHarness();
      seedCheckin(h.store, 20);
      seedQuestTask(h.store, 30);
      seedPoint(h.store, {
        key: `${QUEST_KEY}:compensation`,
        point: 30,
        action: 'quest_task_v2',
        type: 'remove',
      });
      const status = await h.service.getStatus(USER, NOW);
      expect(status.double?.offers).toEqual([
        { source: 'daily_checkin', points: 20 },
      ]);
    });

    it('does not list a grant whose double row is already booked, even with no permit consumed for it', async () => {
      const h = makeHarness();
      seedCheckin(h.store, 20);
      seedQuestTask(h.store, 30);
      seedPoint(h.store, {
        key: `ad_double:v1:${QUEST_IDENTITY}`,
        point: 30,
        action: 'quest_task_ad_double',
      });
      const status = await h.service.getStatus(USER, NOW);
      expect(status.double?.offers).toEqual([
        { source: 'daily_checkin', points: 20 },
      ]);
    });

    it("lists today's doubleable grants and drops each once it is doubled", async () => {
      const h = makeHarness();
      seedCheckin(h.store, 20);
      seedQuestTask(h.store, 30);
      const before = await h.service.getStatus(USER, NOW);
      expect(before.double).toEqual({
        maxPoints: 50,
        offers: expect.arrayContaining([
          { source: 'daily_checkin', points: 20 },
          {
            source: 'quest_task',
            questId: QUEST,
            taskKey: 'task_alpha',
            points: 30,
          },
        ]),
      });
      expect(before.double?.offers).toHaveLength(2);

      const permit = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        QUEST_REF,
      );
      await h.ssv({ permitId: permit.permitId, tx: 'tx-1' });
      const after = await h.service.getStatus(USER, NOW);
      expect(after.double?.offers).toEqual([
        { source: 'daily_checkin', points: 20 },
      ]);
    });
  });
});
