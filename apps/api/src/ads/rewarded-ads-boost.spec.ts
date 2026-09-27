import {
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { DailyCheckinService } from 'src/daily-checkin/daily-checkin.service';
import {
  FakeCollection,
  fakeModel,
  type FakeSession,
} from 'src/daily-checkin/testing/fake-mongo';
import { assertSamePointLedgerEffect } from 'src/point/point-ledger-idempotency';
import { DailyCheckinCouponIssuer } from 'src/withdraw/daily-checkin-coupon-issuer';

import {
  AD_REWARD_PLACEMENT_DAILY_BONUS,
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  DAILY_CHECKIN_BOOST_ACTION,
} from './rewarded-ads-enabled';
import { RewardedAdsSsvError } from './rewarded-ads-ssv';
import { RewardedAdsService } from './rewarded-ads.service';
import { RewardedAdPermitSchema } from './schemas/rewarded-ad-permit.schema';

/**
 * The Daily Rewards ad boost (plan 2026-09-27-v2-engagement, D4): after a
 * member claims today, one rewarded ad may add `min(base, 50 − base)` points,
 * so a Bangkok day never pays more than 50.
 *
 * These specs drive the REAL S11 claim service (on the fake Mongo it ships)
 * and a permit store that enforces the unique indexes declared on the REAL
 * `RewardedAdPermitSchema`, on inserts and on updates. The one-boost-per-day
 * fence is a partial unique index hit by the consume UPDATE, so a store that
 * only checked inserts could not prove it.
 */

const MEMBER = '64b000000000000000000001';
const OTHER_MEMBER = '64b000000000000000000002';
const APPROVED_SCHEDULE = '5,10,15,20,25,35,50';
const PERMIT_TTL_MS = 15 * 60 * 1000;

const ENV_KEYS = [
  'DAILY_CHECKIN_ENABLED',
  'DAILY_CHECKIN_COUPON_ENABLED',
  'DAILY_CHECKIN_SCHEDULE',
  'DAILY_CHECKIN_COUPON_TTL_DAYS',
  'REWARDED_ADS_ENABLED',
  'REWARDED_ADS_POINTS',
  'REWARDED_ADS_DAILY_CAP',
] as const;

/** Noon in Bangkok (05:00Z) `offset` days after 2026-09-01. */
function day(offset: number, minutes = 0): Date {
  return new Date(Date.UTC(2026, 8, 1 + offset, 5, minutes, 0));
}

function dayKeyOf(offset: number): string {
  return new Date(Date.UTC(2026, 8, 1 + offset)).toISOString().slice(0, 10);
}

type Doc = Record<string, unknown>;

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return a != null && b != null && String(a) === String(b);
  }
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (b === null) return a === null || a === undefined;
  return a === b;
}

function order(a: unknown, b: unknown): number | null {
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return null;
}

/** The query operators the permit paths send. Anything else fails loudly. */
function matches(doc: Doc, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = doc[key];
    const isOperators =
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId) &&
      !(condition instanceof Date) &&
      Object.keys(condition).every((k) => k.startsWith('$'));
    if (!isOperators) return sameValue(value, condition);
    return Object.entries(condition as Record<string, unknown>).every(
      ([op, arg]) => {
        const cmp = order(value, arg);
        switch (op) {
          case '$ne':
            return !sameValue(value, arg);
          case '$type':
            if (arg !== 'string') throw new Error(`unsupported $type ${arg}`);
            return typeof value === 'string';
          case '$gt':
            return cmp !== null && cmp > 0;
          case '$lte':
            return cmp !== null && cmp <= 0;
          default:
            throw new Error(`permit store: unsupported operator ${op}`);
        }
      },
    );
  });
}

/**
 * `rewarded_ad_permits` in memory. Unique indexes come from the real schema,
 * so deleting a fence there makes the matching spec here fail. Every
 * operation is atomic within one microtask, like a single Mongo write.
 */
class PermitStore {
  readonly docs: Doc[] = [];
  /** Runs inside findOneAndUpdate, before the write: simulates a racer. */
  beforeUpdate: (() => void) | null = null;
  /** Runs inside countDocuments, before counting: simulates a racer. */
  beforeCount: (() => void) | null = null;
  private readonly uniques = RewardedAdPermitSchema.indexes()
    .filter(([, options]) => (options as { unique?: boolean }).unique)
    .map(([fields, options]) => ({
      name: String((options as { name?: string }).name),
      fields: Object.keys(fields),
      partial: (options as { partialFilterExpression?: Doc })
        .partialFilterExpression,
    }));

  seed(doc: Doc): Doc {
    const row = {
      _id: new Types.ObjectId(),
      createdAt: new Date(0),
      updatedAt: new Date(0),
      ...doc,
    };
    this.assertUnique(row);
    this.docs.push(row);
    return row;
  }

  find(filter: Doc): Doc[] {
    return this.docs.filter((doc) => matches(doc, filter));
  }

  model() {
    const query = (compute: () => unknown) => {
      const run = () => Promise.resolve().then(compute);
      const chain = {
        sort: () => chain,
        lean: () => chain,
        session: () => chain,
        exec: run,
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => run().then(onFulfilled, onRejected),
      };
      return chain;
    };
    return {
      findOne: (filter: Doc) =>
        query(() => {
          const hits = this.find(filter).sort(
            (a, b) =>
              (order(b.updatedAt, a.updatedAt) ?? 0) ||
              (order(b.createdAt, a.createdAt) ?? 0),
          );
          return hits[0] ? { ...hits[0] } : null;
        }),
      findOneAndUpdate: (filter: Doc, update: { $set: Doc }) =>
        query(() => {
          this.beforeUpdate?.();
          const target = this.find(filter)[0];
          if (!target) return null;
          const next = { ...target, ...update.$set, updatedAt: new Date() };
          this.assertUnique(next, target);
          Object.assign(target, next);
          return { ...target };
        }),
      create: async (docs: Doc[]) => {
        await Promise.resolve();
        return docs.map((doc) =>
          this.seed({ createdAt: new Date(), updatedAt: new Date(), ...doc }),
        );
      },
      countDocuments: async (filter: Doc) => {
        await Promise.resolve();
        this.beforeCount?.();
        return this.find(filter).length;
      },
      updateMany: async (filter: Doc, update: { $set: Doc }) => {
        await Promise.resolve();
        const targets = this.find(filter);
        for (const target of targets) {
          const next = { ...target, ...update.$set, updatedAt: new Date() };
          this.assertUnique(next, target);
          Object.assign(target, next);
        }
        return { modifiedCount: targets.length };
      },
    };
  }

  private assertUnique(candidate: Doc, self?: Doc): void {
    for (const index of this.uniques) {
      if (index.partial && !matches(candidate, index.partial)) continue;
      const clash = this.docs.find(
        (other) =>
          other !== self &&
          (!index.partial || matches(other, index.partial)) &&
          index.fields.every((field) =>
            sameValue(other[field], candidate[field]),
          ),
      );
      if (clash) {
        throw Object.assign(new Error(`E11000 duplicate key ${index.name}`), {
          code: 11000,
        });
      }
    }
  }
}

function harness() {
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
  const activity = new FakeCollection('admin_activity_events');
  for (const id of [MEMBER, OTHER_MEMBER]) {
    users.insert({
      _id: new Types.ObjectId(id),
      market: 'TH',
      verified_phone_e164: `+6680000000${id.slice(-1)}`,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
    });
  }

  const permits = new PermitStore();
  const permitModel = permits.model();
  const issuer = new DailyCheckinCouponIssuer(
    fakeModel(coupons) as never,
    {
      appendRequired: async (input: Doc, session?: unknown) => {
        activity.insert(input, session as FakeSession | undefined);
      },
    } as never,
  );
  const checkin = new DailyCheckinService(
    fakeModel(checkins) as never,
    fakeModel(points) as never,
    fakeModel(users) as never,
    permitModel as never,
    issuer,
    { capture: jest.fn(async () => undefined) } as never,
    { recordIssued: jest.fn(async () => undefined) } as never,
  );

  // The ledger writer's contract, on the same points collection the claim
  // writes to: an idempotency key is written once, and a replay must carry
  // the same effect (the real `assertSamePointLedgerEffect`).
  const addPointsToUser = jest.fn(
    async (
      userId: string,
      point: number,
      conversionId: number,
      action: string,
      idempotencyKey: string,
      _analyticsSource?: string,
    ) => {
      await Promise.resolve();
      const effect = {
        user_id: new Types.ObjectId(userId),
        point,
        conversion_id: conversionId,
        type: 'add',
        action,
        idempotency_key: idempotencyKey,
      };
      const existing = points.committed({ idempotency_key: idempotencyKey })[0];
      if (existing) return assertSamePointLedgerEffect(existing, effect);
      return points.insert(effect);
    },
  );

  const verify = jest.fn(async (queryString: string) =>
    JSON.parse(queryString),
  );
  const service = new RewardedAdsService(
    permitModel as never,
    { addPointsToUser } as never,
    { verify } as never,
    checkin,
  );

  const ssv = (
    permitId: string,
    transactionId: string,
    now: Date,
    userId = MEMBER,
  ) =>
    service.handleSsv({
      queryString: JSON.stringify({
        custom_data: permitId,
        transaction_id: transactionId,
        user_id: userId,
        key_id: '1',
      }),
      now,
    });

  const boostRows = () =>
    points.committed({ action: DAILY_CHECKIN_BOOST_ACTION });

  return {
    service,
    checkin,
    permits,
    points,
    addPointsToUser,
    ssv,
    boostRows,
  };
}

function errorOf(promise: Promise<unknown>): Promise<HttpException> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error as HttpException,
  );
}

function codeOf(error: HttpException): unknown {
  return (error.getResponse() as { code?: unknown }).code;
}

describe('RewardedAdsService — Daily Rewards boost (D4)', () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

  beforeAll(() => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
  });

  beforeEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.DAILY_CHECKIN_ENABLED = '1';
    process.env.DAILY_CHECKIN_SCHEDULE = APPROVED_SCHEDULE;
    process.env.REWARDED_ADS_ENABLED = '1';
  });

  afterAll(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  describe('permit precondition', () => {
    it('refuses a boost permit with 403 DAILY_CHECKIN_BOOST_UNAVAILABLE until today is claimed', async () => {
      const h = harness();
      const error = await errorOf(
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(0),
        ),
      );
      expect(error).toBeInstanceOf(ForbiddenException);
      expect(codeOf(error)).toBe('DAILY_CHECKIN_BOOST_UNAVAILABLE');
      expect(h.permits.docs).toHaveLength(0);
    });

    it('refuses yesterday’s claim as today’s precondition', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const error = await errorOf(
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(1),
        ),
      );
      expect(codeOf(error)).toBe('DAILY_CHECKIN_BOOST_UNAVAILABLE');
      expect(h.permits.docs).toHaveLength(0);
    });

    it('refuses a day-D boost request that lost midnight to a day-D+1 claim with 403 DAILY_CHECKIN_BOOST_UNAVAILABLE, not 409 SUPERSEDED', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      await h.checkin.claim(MEMBER, day(1));
      // Day D's quote now throws 409 DAILY_CHECKIN_SUPERSEDED (the ledger is
      // on D+1); the boost contract stays on its own refusal code.
      await expect(
        h.checkin.todayBoostQuote(MEMBER, day(0, 5)),
      ).rejects.toThrow(ConflictException);
      const error = await errorOf(
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(0, 5),
        ),
      );
      expect(error).toBeInstanceOf(ForbiddenException);
      expect(error.getStatus()).toBe(403);
      expect(codeOf(error)).toBe('DAILY_CHECKIN_BOOST_UNAVAILABLE');
      expect(h.permits.docs).toHaveLength(0);
    });

    it('lets every other todayBoostQuote failure through unchanged, including other 409s', async () => {
      const h = harness();
      const other = new ConflictException({ code: 'SOMETHING_ELSE' });
      jest.spyOn(h.checkin, 'todayBoostQuote').mockRejectedValueOnce(other);
      const error = await errorOf(
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(0, 5),
        ),
      );
      expect(error).toBe(other);
      expect(h.permits.docs).toHaveLength(0);
    });

    it('issues a boost permit after today’s claim and snapshots day_key and boost_points', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const now = day(0, 5);
      const result = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        now,
      );
      expect(result).toEqual({
        permitId: expect.any(String),
        remainingToday: 0,
        expiresAt: new Date(now.getTime() + PERMIT_TTL_MS).toISOString(),
      });
      expect(h.permits.docs).toEqual([
        expect.objectContaining({
          permit_id: result.permitId,
          user_id: new Types.ObjectId(MEMBER),
          placement_id: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          status: 'issued',
          day_key: dayKeyOf(0),
          boost_points: 5,
        }),
      ]);
    });

    it('reuses the outstanding boost permit for a repeat or concurrent request', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const [a, b] = await Promise.all([
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(0, 1),
        ),
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(0, 1),
        ),
      ]);
      const c = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 2),
      );
      expect(b.permitId).toBe(a.permitId);
      expect(c.permitId).toBe(a.permitId);
      expect(h.permits.docs).toHaveLength(1);
    });

    it('refuses a Day-7 boost, which is worth 0 on a 50-point day', async () => {
      const h = harness();
      for (let offset = 0; offset < 7; offset += 1) {
        await h.checkin.claim(MEMBER, day(offset));
      }
      const error = await errorOf(
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(6, 5),
        ),
      );
      expect(codeOf(error)).toBe('DAILY_CHECKIN_BOOST_UNAVAILABLE');
      expect(h.permits.docs).toHaveLength(0);
    });

    it('refuses while DAILY_CHECKIN_ENABLED is not "1", read per request', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      for (const value of [undefined, '0', 'true']) {
        if (value === undefined) delete process.env.DAILY_CHECKIN_ENABLED;
        else process.env.DAILY_CHECKIN_ENABLED = value;
        const error = await errorOf(
          h.service.issuePermit(
            MEMBER,
            AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
            day(0, 5),
          ),
        );
        expect(error).toBeInstanceOf(ForbiddenException);
        expect(codeOf(error)).toBe('DAILY_CHECKIN_BOOST_UNAVAILABLE');
      }
      expect(h.permits.docs).toHaveLength(0);
    });

    it('does not need the legacy REWARDED_ADS_POINTS / DAILY_CAP settings', async () => {
      const h = harness();
      process.env.REWARDED_ADS_POINTS = 'abc';
      process.env.REWARDED_ADS_DAILY_CAP = '0';
      await h.checkin.claim(MEMBER, day(0));
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      await expect(h.ssv(permit.permitId, 'tx-1', day(0, 6))).resolves.toEqual({
        ok: true,
        minted: true,
      });
      expect(h.boostRows()).toEqual([expect.objectContaining({ point: 5 })]);
    });
  });

  describe('SSV mint', () => {
    it('keeps every Bangkok day at or under 50 across the approved schedule (+5/+10/+15/+20/+25/+15/0)', async () => {
      const h = harness();
      const totals: number[] = [];
      for (let offset = 0; offset < 7; offset += 1) {
        await h.checkin.claim(MEMBER, day(offset));
        let boost = 0;
        if (offset < 6) {
          const permit = await h.service.issuePermit(
            MEMBER,
            AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
            day(offset, 5),
          );
          await h.ssv(permit.permitId, `tx-${offset}`, day(offset, 6));
          boost = Number(
            h.points.committed({ idempotency_key: `ssv:tx-${offset}` })[0]
              ?.point,
          );
        }
        const base = Number(
          h.points.committed({
            idempotency_key: `daily_checkin:${MEMBER}:${dayKeyOf(offset)}`,
          })[0]?.point,
        );
        totals.push(base + boost);
      }
      expect(totals).toEqual([10, 20, 30, 40, 50, 50, 50]);
      expect(Math.max(...totals)).toBeLessThanOrEqual(50);
      expect(h.boostRows().map((row) => row.point)).toEqual([
        5, 10, 15, 20, 25, 15,
      ]);
    });

    it('mints the snapshotted amount as daily_checkin_boost, keyed ssv:{txn}, with analytics source daily_checkin', async () => {
      const h = harness();
      process.env.REWARDED_ADS_POINTS = '3';
      await h.checkin.claim(MEMBER, day(0));
      await h.checkin.claim(MEMBER, day(1));
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(1, 5),
      );
      await expect(
        h.ssv(permit.permitId, 'tx-boost', day(1, 6)),
      ).resolves.toEqual({
        ok: true,
        minted: true,
      });
      expect(h.addPointsToUser).toHaveBeenCalledTimes(1);
      expect(h.addPointsToUser).toHaveBeenCalledWith(
        MEMBER,
        10,
        0,
        'daily_checkin_boost',
        'ssv:tx-boost',
        'daily_checkin',
      );
      expect(h.permits.docs[0]).toMatchObject({
        status: 'consumed',
        ssv_transaction_id: 'tx-boost',
        point_idempotency_key: 'ssv:tx-boost',
      });
    });

    it('marks the boost claimed in the member’s Daily Rewards status and refuses a second permit that day', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const before = await h.checkin.getStatus(MEMBER, day(0, 4));
      expect(before.boost).toEqual({
        available: true,
        points: 5,
        claimed: false,
      });

      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      await h.ssv(permit.permitId, 'tx-1', day(0, 6));

      const after = await h.checkin.getStatus(MEMBER, day(0, 7));
      expect(after.boost).toEqual({
        available: false,
        points: 5,
        claimed: true,
      });
      const error = await errorOf(
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(0, 8),
        ),
      );
      expect(codeOf(error)).toBe('DAILY_CHECKIN_BOOST_UNAVAILABLE');
      expect(h.boostRows()).toHaveLength(1);
    });

    it('treats a duplicate and a concurrent duplicate SSV of one transaction as a replay: one ledger row', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      const results = await Promise.all([
        h.ssv(permit.permitId, 'tx-1', day(0, 6)),
        h.ssv(permit.permitId, 'tx-1', day(0, 6)),
      ]);
      const again = await h.ssv(permit.permitId, 'tx-1', day(0, 30));
      expect(results.every((result) => result.minted)).toBe(true);
      expect(again).toEqual({ ok: true, minted: true, replay: true });
      expect(h.boostRows()).toHaveLength(1);
    });

    it('answers a duplicate delivery that finds its own permit consumed as a replay, not daily_cap', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      // The first delivery consumes and mints after this one read the permit
      // as issued but before it counts today's consumed boosts.
      h.permits.beforeCount = () => {
        h.permits.beforeCount = null;
        Object.assign(h.permits.find({ permit_id: permit.permitId })[0], {
          status: 'consumed',
          ssv_transaction_id: 'tx-1',
          point_idempotency_key: 'ssv:tx-1',
        });
      };
      await expect(h.ssv(permit.permitId, 'tx-1', day(0, 6))).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(h.boostRows()).toEqual([
        expect.objectContaining({ point: 5, idempotency_key: 'ssv:tx-1' }),
      ]);
      expect(h.permits.docs[0]).toMatchObject({ status: 'consumed' });
    });

    it('allows at most one consumed boost per member per Bangkok day when a racer consumes first', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      // A competing boost for the same member and day lands between this
      // callback's pre-check and its consume: only the unique index sees it.
      h.permits.beforeUpdate = () => {
        h.permits.beforeUpdate = null;
        h.permits.seed({
          permit_id: 'racer',
          user_id: new Types.ObjectId(MEMBER),
          placement_id: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          status: 'consumed',
          day_key: dayKeyOf(0),
          boost_points: 5,
          expires_at: day(0, 20),
          ssv_transaction_id: 'tx-racer',
        });
      };
      await expect(h.ssv(permit.permitId, 'tx-1', day(0, 6))).resolves.toEqual({
        ok: true,
        minted: false,
        reason: 'daily_cap',
      });
      expect(h.addPointsToUser).not.toHaveBeenCalled();
      expect(h.permits.find({ permit_id: permit.permitId })[0]).toMatchObject({
        status: 'expired',
      });
    });

    it('refuses a second SSV permit for a day whose boost is already consumed', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      h.permits.seed({
        permit_id: 'first',
        user_id: new Types.ObjectId(MEMBER),
        placement_id: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        status: 'consumed',
        day_key: dayKeyOf(0),
        boost_points: 5,
        expires_at: day(0, 20),
        ssv_transaction_id: 'tx-first',
      });
      h.permits.seed({
        permit_id: 'second',
        user_id: new Types.ObjectId(MEMBER),
        placement_id: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        status: 'issued',
        day_key: dayKeyOf(0),
        boost_points: 5,
        expires_at: day(0, 20),
      });
      await expect(h.ssv('second', 'tx-second', day(0, 6))).resolves.toEqual({
        ok: true,
        minted: false,
        reason: 'daily_cap',
      });
      expect(h.addPointsToUser).not.toHaveBeenCalled();
      expect(h.permits.find({ permit_id: 'second' })[0]).toMatchObject({
        status: 'expired',
      });
    });

    it('mints the snapshotted day when the callback lands after Bangkok midnight', async () => {
      const h = harness();
      // 23:50 Bangkok on day 0 is 16:50Z; the SSV arrives at 00:05 Bangkok.
      const lateClaim = new Date(Date.UTC(2026, 8, 1, 16, 50));
      await h.checkin.claim(MEMBER, lateClaim);
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        new Date(Date.UTC(2026, 8, 1, 16, 55)),
      );
      await expect(
        h.ssv(
          permit.permitId,
          'tx-late',
          new Date(Date.UTC(2026, 8, 1, 17, 5)),
        ),
      ).resolves.toEqual({ ok: true, minted: true });
      expect(h.permits.docs[0]).toMatchObject({ day_key: dayKeyOf(0) });

      // The next Bangkok day has its own claim and its own boost.
      await h.checkin.claim(MEMBER, day(1));
      const next = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(1, 5),
      );
      await h.ssv(next.permitId, 'tx-next', day(1, 6));
      expect(h.boostRows().map((row) => row.point)).toEqual([5, 10]);
    });

    it('refuses today’s boost with 409 while yesterday’s boost permit is still in flight, then issues it', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, new Date(Date.UTC(2026, 8, 1, 16, 50)));
      const late = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        new Date(Date.UTC(2026, 8, 1, 16, 55)),
      );
      // 00:02 Bangkok on day 1: a new claim, but yesterday's ad is still out.
      await h.checkin.claim(MEMBER, new Date(Date.UTC(2026, 8, 1, 17, 2)));
      const busy = await errorOf(
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          new Date(Date.UTC(2026, 8, 1, 17, 3)),
        ),
      );
      expect(codeOf(busy)).toBe('REWARDED_ADS_PERMIT_BUSY');

      await h.ssv(
        late.permitId,
        'tx-late',
        new Date(Date.UTC(2026, 8, 1, 17, 4)),
      );
      const today = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        new Date(Date.UTC(2026, 8, 1, 17, 5)),
      );
      expect(h.permits.find({ permit_id: today.permitId })[0]).toMatchObject({
        day_key: dayKeyOf(1),
        boost_points: 10,
      });
    });

    it('does not mint an expired boost permit', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      await expect(h.ssv(permit.permitId, 'tx-1', day(0, 21))).resolves.toEqual(
        {
          ok: true,
          minted: false,
          reason: 'expired',
        },
      );
      expect(h.addPointsToUser).not.toHaveBeenCalled();
      expect(h.permits.docs[0]).toMatchObject({ status: 'expired' });
    });

    it('stops minting while DAILY_CHECKIN_ENABLED is off, without consuming the permit', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      process.env.DAILY_CHECKIN_ENABLED = '0';
      await expect(h.ssv(permit.permitId, 'tx-1', day(0, 6))).resolves.toEqual({
        ok: true,
        minted: false,
        reason: 'disabled',
      });
      expect(h.addPointsToUser).not.toHaveBeenCalled();
      expect(h.permits.docs[0]).toMatchObject({ status: 'issued' });
    });

    it.each([
      ['over half the cap', 30],
      ['zero', 0],
      ['a decimal', 2.5],
      ['missing', undefined],
    ])(
      'refuses to mint a boost permit whose snapshot is %s',
      async (_label, boostPoints) => {
        const h = harness();
        await h.checkin.claim(MEMBER, day(0));
        h.permits.seed({
          permit_id: 'corrupt',
          user_id: new Types.ObjectId(MEMBER),
          placement_id: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          status: 'issued',
          day_key: dayKeyOf(0),
          ...(boostPoints === undefined ? {} : { boost_points: boostPoints }),
          expires_at: day(0, 20),
        });
        await expect(h.ssv('corrupt', 'tx-1', day(0, 6))).resolves.toEqual({
          ok: true,
          minted: false,
          reason: 'misconfigured',
        });
        expect(h.addPointsToUser).not.toHaveBeenCalled();
        expect(h.permits.docs[0]).toMatchObject({ status: 'expired' });
      },
    );

    it('refuses a boost callback whose user does not own the permit', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      const permit = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      await expect(
        h.ssv(permit.permitId, 'tx-1', day(0, 6), OTHER_MEMBER),
      ).rejects.toBeInstanceOf(RewardedAdsSsvError);
      expect(h.addPointsToUser).not.toHaveBeenCalled();
    });
  });

  describe('legacy daily_bonus stays unchanged', () => {
    it('does not count a consumed boost against the legacy daily cap or status', async () => {
      const h = harness();
      process.env.REWARDED_ADS_DAILY_CAP = '1';
      await h.checkin.claim(MEMBER, day(0));
      const boost = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 5),
      );
      await h.ssv(boost.permitId, 'tx-boost', day(0, 6));

      await expect(h.service.getStatus(MEMBER, day(0, 7))).resolves.toEqual({
        remainingToday: 1,
        lastGrantAt: null,
        dailyCap: 1,
      });
      const legacy = await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_BONUS,
        day(0, 8),
      );
      expect(legacy.remainingToday).toBe(0);
      await expect(
        h.ssv(legacy.permitId, 'tx-legacy', day(0, 9)),
      ).resolves.toEqual({
        ok: true,
        minted: true,
      });
      expect(h.addPointsToUser).toHaveBeenLastCalledWith(
        MEMBER,
        1,
        0,
        'ad_reward',
        'ssv:tx-legacy',
        'ad_reward',
      );
    });

    it('never hands a boost request the outstanding legacy permit, or the reverse (409)', async () => {
      const h = harness();
      await h.checkin.claim(MEMBER, day(0));
      await h.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_BONUS,
        day(0, 1),
      );
      const boostError = await errorOf(
        h.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
          day(0, 2),
        ),
      );
      expect(boostError).toBeInstanceOf(ConflictException);
      expect(codeOf(boostError)).toBe('REWARDED_ADS_PERMIT_BUSY');
      expect(h.permits.docs).toHaveLength(1);

      const h2 = harness();
      await h2.checkin.claim(MEMBER, day(0));
      await h2.service.issuePermit(
        MEMBER,
        AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
        day(0, 1),
      );
      const legacyError = await errorOf(
        h2.service.issuePermit(
          MEMBER,
          AD_REWARD_PLACEMENT_DAILY_BONUS,
          day(0, 2),
        ),
      );
      expect(legacyError).toBeInstanceOf(ConflictException);
      expect(codeOf(legacyError)).toBe('REWARDED_ADS_PERMIT_BUSY');
      expect(h2.permits.docs).toHaveLength(1);
    });
  });
});
