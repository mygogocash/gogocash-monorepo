import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { UNSETTLED_READ_MAX_MS } from './rewarded-ad-permit.port';
import { RewardedAdsDoubleService } from './rewarded-ads-double.service';
import { RewardedAdsService } from './rewarded-ads.service';
import {
  createFakeAdsStore,
  type FakeAdsStore,
} from './testing/fake-ads-store';

/*
 * C1 (CodeRabbit on #9007): the SSV callback consumes its permit, then writes
 * the points. A crash or a failed write between the two left a consumed permit
 * with no points, and nothing ever finished it. These cases pin the fix over
 * the in-memory store: the callback fixes the amount on the permit and marks
 * it settled once the points are written, and a sweep finishes every consumed
 * permit left unmarked for 10 minutes, under its own key and amount.
 */

const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const OUR_UNIT = 'ca-app-pub-1111/2222';
// 2026-10-24 17:00 Bangkok.
const NOW = new Date('2026-10-24T10:00:00.000Z');
const DAY = '2026-10-24';
const MINUTE = 60_000;
const CHECKIN_KEY = `daily_checkin:${USER}:${DAY}`;
const DOUBLE_KEY = `ad_double:v1:${CHECKIN_KEY}`;

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);

function makeHarness() {
  const clock = { now: NOW };
  const store = createFakeAdsStore(() => clock.now);
  const permits = new MongoRewardedAdPermitAdapter(store.permitModel as never);
  const double = new RewardedAdsDoubleService(
    new MongoAdDoubleLedgerAdapter(store.pointModel as never),
    permits,
  );
  const service = new RewardedAdsService(
    permits,
    store.pointService as never,
    { verify: jest.fn(async (query: string) => JSON.parse(query)) } as never,
    double,
  );
  const ssv = (permitId: string, tx: string) =>
    service.handleSsv({
      queryString: JSON.stringify({
        custom_data: permitId,
        transaction_id: tx,
        user_id: USER,
        ad_unit: OUR_UNIT,
      }),
      now: clock.now,
    });
  return { store, permits, service, ssv, clock };
}

/** A daily-bonus permit the callback consumed `at`, with or without its amount. */
function seedConsumedDaily(
  store: FakeAdsStore,
  row: {
    id: string;
    tx: string;
    at: Date;
    points?: number;
    userId?: string;
    settledAt?: Date;
    key?: string;
  },
) {
  return store.permits.insert({
    permit_id: row.id,
    user_id: new Types.ObjectId(row.userId ?? USER),
    placement_id: 'daily_bonus',
    status: 'consumed',
    day_key: DAY,
    expires_at: new Date(row.at.getTime() + 15 * MINUTE),
    ssv_transaction_id: row.tx,
    point_idempotency_key: row.key ?? `ssv:${row.tx}`,
    reward_points: row.points,
    points_settled_at: row.settledAt,
    createdAt: new Date(row.at.getTime() - MINUTE),
    updatedAt: row.at,
  });
}

/** A consumed double of today's check-in. */
function seedConsumedDouble(
  store: FakeAdsStore,
  row: { at: Date; points?: number },
) {
  return store.permits.insert({
    permit_id: 'double-1',
    user_id: new Types.ObjectId(USER),
    placement_id: 'double_reward',
    status: 'consumed',
    day_key: DAY,
    expires_at: new Date(row.at.getTime() + 15 * MINUTE),
    ssv_transaction_id: 'tx-double',
    point_idempotency_key: DOUBLE_KEY,
    grant_source: 'daily_checkin',
    grant_key: CHECKIN_KEY,
    reward_points: row.points,
    createdAt: new Date(row.at.getTime() - MINUTE),
    updatedAt: row.at,
  });
}

/** Today's check-in, the reward a double doubles. */
function seedCheckinPoints(store: FakeAdsStore) {
  return store.points.insert({
    user_id: new Types.ObjectId(USER),
    point: 20,
    conversion_id: 0,
    type: 'add',
    action: 'daily_checkin',
    idempotency_key: CHECKIN_KEY,
  });
}

/** The points of one daily-bonus ad already written. */
function seedAdPoints(store: FakeAdsStore, tx: string, point: number) {
  return store.points.insert({
    user_id: new Types.ObjectId(USER),
    point,
    conversion_id: 0,
    type: 'add',
    action: 'ad_reward',
    idempotency_key: `ssv:${tx}`,
  });
}

const permitRow = (store: FakeAdsStore, id: string) =>
  store.permits.docs.find((doc) => doc.permit_id === id);
const adRows = (store: FakeAdsStore) =>
  store.points.docs.filter((doc) => doc.action === 'ad_reward');
const doubleRows = (store: FakeAdsStore) =>
  store.points.docs.filter((doc) => doc.action === 'daily_checkin_boost');

/** Every line a spy logged, as text, to check no id reached the log. */
const logged = (spy: jest.SpyInstance) =>
  spy.mock.calls.map((call) => call.map(String).join(' ')).join('\n');

const NONE = { scanned: 0, settled: 0, final: 0, failed: 0, deferred: 0 };

describe('rewarded-ad points settlement (C1)', () => {
  const previous = { ...process.env };

  beforeEach(() => {
    process.env.REWARDED_ADS_ENABLED = '1';
    process.env.ADMOB_REWARDED_AD_UNIT_IDS = OUR_UNIT;
    delete process.env.REWARDED_ADS_POINTS;
    delete process.env.REWARDED_ADS_DAILY_CAP;
    delete process.env.REWARDED_ADS_DOUBLE_ENABLED;
    delete process.env.REWARDED_ADS_DOUBLE_MAX_POINTS;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  });

  describe('the callback', () => {
    it('fixes the amount on the permit it consumes, writes the points, then marks the permit settled', async () => {
      process.env.REWARDED_ADS_POINTS = '3';
      const h = makeHarness();
      const { permitId } = await h.service.issuePermit(
        USER,
        'daily_bonus',
        NOW,
      );

      await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
        ok: true,
        minted: true,
      });
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
      ]);
      expect(permitRow(h.store, permitId)).toMatchObject({
        status: 'consumed',
        reward_points: 3,
        points_settled_at: NOW,
      });
    });

    it('pays a retried callback the amount fixed at consume, not a changed rate, in one ledger row', async () => {
      process.env.REWARDED_ADS_POINTS = '3';
      const h = makeHarness();
      const { permitId } = await h.service.issuePermit(
        USER,
        'daily_bonus',
        NOW,
      );
      await h.ssv(permitId, 'tx-1');

      process.env.REWARDED_ADS_POINTS = '5';
      await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
      ]);
    });

    it('lets a retried callback finish a permit whose points write failed, and mark it', async () => {
      process.env.REWARDED_ADS_POINTS = '3';
      const h = makeHarness();
      const { permitId } = await h.service.issuePermit(
        USER,
        'daily_bonus',
        NOW,
      );
      h.store.pointService.addPointsUnderMemberLock.mockRejectedValueOnce(
        new Error('write failed'),
      );
      await expect(h.ssv(permitId, 'tx-1')).rejects.toThrow('write failed');
      expect(adRows(h.store)).toEqual([]);
      expect(permitRow(h.store, permitId)).toMatchObject({
        status: 'consumed',
        reward_points: 3,
      });
      expect(permitRow(h.store, permitId)?.points_settled_at).toBeUndefined();

      await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
      ]);
      expect(permitRow(h.store, permitId)?.points_settled_at).toEqual(NOW);
    });

    it("replays a permit consumed before amounts were stored at today's rate", async () => {
      process.env.REWARDED_ADS_POINTS = '4';
      const h = makeHarness();
      seedConsumedDaily(h.store, { id: 'old', tx: 'tx-old', at: ago(2) });

      await expect(h.ssv('old', 'tx-old')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ point: 4, idempotency_key: 'ssv:tx-old' }),
      ]);
      expect(permitRow(h.store, 'old')?.points_settled_at).toEqual(NOW);
    });

    // CodeRabbit on #9095: a paid ad read as no grant until its mark landed.
    // The mark is written with the points now, so the two land together.
    it('writes the paid mark with the points, or neither: a mark that fails pays nothing and answers an error, and the retry pays with its mark (#9095 follow-up)', async () => {
      const h = makeHarness();
      const { permitId } = await h.service.issuePermit(
        USER,
        'daily_bonus',
        NOW,
      );
      jest
        .spyOn(h.store.permitModel, 'updateOne')
        .mockImplementationOnce(() => {
          throw new Error('mark failed');
        });

      await expect(h.ssv(permitId, 'tx-1')).rejects.toThrow('mark failed');
      expect(adRows(h.store)).toEqual([]);
      expect(h.store.members.lockSeq.get(USER)).toBeUndefined();
      expect(permitRow(h.store, permitId)).toMatchObject({
        status: 'consumed',
      });
      expect(permitRow(h.store, permitId)?.points_settled_at).toBeUndefined();

      // Google's retry pays, and the ad reads as granted at once.
      await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(adRows(h.store)).toHaveLength(1);
      expect(h.store.members.lockSeq.get(USER)).toBe(1);
      expect(permitRow(h.store, permitId)?.points_settled_at).toEqual(NOW);
      expect(permitRow(h.store, permitId)).not.toHaveProperty(
        'points_settled_reason',
      );
      // The consume time stays the permit's time, the member's last grant.
      expect(permitRow(h.store, permitId)?.updatedAt).toEqual(NOW);
      await expect(h.service.getStatus(USER, NOW)).resolves.toMatchObject({
        lastGrantAt: NOW.toISOString(),
      });
    });

    it('still answers a replay of points already written as paid when its mark fails, and logs the event without ids', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const h = makeHarness();
      // Paid by a release that wrote the mark after the points, and the mark
      // never landed: the points are there, the permit has no mark.
      seedConsumedDaily(h.store, {
        id: 'p1',
        tx: 'tx-1',
        at: ago(2),
        points: 3,
      });
      seedAdPoints(h.store, 'tx-1', 3);
      jest.spyOn(h.store.permitModel, 'updateOne').mockImplementation(() => {
        throw new Error('mark failed');
      });

      await expect(h.ssv('p1', 'tx-1')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(adRows(h.store)).toHaveLength(1);
      expect(permitRow(h.store, 'p1')?.points_settled_at).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        'rewarded_ads_settle_mark_failed name=Error',
      );
      expect(logged(warn)).not.toMatch(new RegExp(`${USER}|p1|tx-1`));
    });

    it('lets a callback that lost the consume race finish the points the winner never wrote, and mark the permit', async () => {
      process.env.REWARDED_ADS_POINTS = '3';
      const h = makeHarness();
      const { permitId } = await h.service.issuePermit(
        USER,
        'daily_bonus',
        NOW,
      );
      // Another delivery of the same callback consumes the permit first, at
      // the 5 points the rate was then, and stops before its points write.
      // This delivery reads the rate as 3: it must pay the winner's 5.
      const consume = h.permits.consumeDailyBonus.bind(h.permits);
      jest
        .spyOn(h.permits, 'consumeDailyBonus')
        .mockImplementationOnce(async (permitId, at, fields) => {
          await consume(permitId, at, { ...fields, rewardPoints: 5 });
          return null;
        });

      await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ point: 5, idempotency_key: 'ssv:tx-1' }),
      ]);
      expect(permitRow(h.store, permitId)?.points_settled_at).toEqual(NOW);
    });

    it('marks a double permit settled once its points are written', async () => {
      process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
      const h = makeHarness();
      seedCheckinPoints(h.store);
      const { permitId } = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        { source: 'daily_checkin' },
      );

      await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
        ok: true,
        minted: true,
      });
      expect(doubleRows(h.store)).toHaveLength(1);
      expect(permitRow(h.store, permitId)?.points_settled_at).toEqual(NOW);
    });

    it('lets a retried double callback finish a double whose points write failed, and mark it', async () => {
      process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
      const h = makeHarness();
      seedCheckinPoints(h.store);
      const { permitId } = await h.service.issuePermit(
        USER,
        'double_reward',
        NOW,
        { source: 'daily_checkin' },
      );
      h.store.pointService.addPointsUnderMemberLock.mockRejectedValueOnce(
        new Error('write failed'),
      );
      await expect(h.ssv(permitId, 'tx-1')).rejects.toThrow('write failed');
      expect(doubleRows(h.store)).toEqual([]);
      expect(permitRow(h.store, permitId)?.points_settled_at).toBeUndefined();

      await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(doubleRows(h.store)).toEqual([
        expect.objectContaining({ point: 20, idempotency_key: DOUBLE_KEY }),
      ]);
      expect(permitRow(h.store, permitId)?.points_settled_at).toEqual(NOW);
    });

    describe('a member the locked write refuses (#9046 review)', () => {
      it('pays a member merged into another account nothing: answers unminted, marks the permit, and logs without ids', async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.merged.add(USER);

        const unpaid = { ok: true, minted: false, reason: 'member_merged' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        expect(adRows(h.store)).toEqual([]);
        expect(h.store.members.lockSeq.get(USER)).toBeUndefined();
        expect(permitRow(h.store, permitId)).toMatchObject({
          status: 'consumed',
          points_settled_at: NOW,
          points_settled_reason: 'member_merged',
        });
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_ssv_unpaid reason=member_merged',
        );
        expect(logged(error)).not.toContain(USER);
        expect(logged(error)).not.toContain(permitId);

        // Google's retry gets the same answer, and the sweep leaves the permit.
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        await expect(
          h.service.settleUnsettledPermits(
            new Date(NOW.getTime() + 30 * MINUTE),
          ),
        ).resolves.toEqual(NONE);
        expect(adRows(h.store)).toEqual([]);
      });

      it('pays a member who no longer exists nothing, and marks the permit', async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.missing.add(USER);

        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
          ok: true,
          minted: false,
          reason: 'member_missing',
        });
        expect(adRows(h.store)).toEqual([]);
        expect(permitRow(h.store, permitId)).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_missing',
        });
      });

      it('pays a member whose account is closed nothing, as the sweep does: answers unminted, stores the refusal under one lock, marks the permit, and logs without ids', async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.closed.add(USER);

        const unpaid = { ok: true, minted: false, reason: 'member_closed' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        expect(adRows(h.store)).toEqual([]);
        // One lock, taken with the refusal it stored (#9095 follow-up).
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        expect(permitRow(h.store, permitId)).toMatchObject({
          status: 'consumed',
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_ssv_unpaid reason=member_closed',
        );
        expect(logged(error)).not.toContain(USER);
        expect(logged(error)).not.toContain(permitId);

        // Google's retry gets the same answer, and the sweep leaves the permit.
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        await expect(
          h.service.settleUnsettledPermits(
            new Date(NOW.getTime() + 30 * MINUTE),
          ),
        ).resolves.toEqual(NONE);
        expect(adRows(h.store)).toEqual([]);
      });

      it('answers a key paid before the member was closed as paid: the replay comes before the closed refusal', async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
          ok: true,
          minted: true,
        });
        h.store.members.closed.add(USER);

        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
          ok: true,
          minted: true,
          replay: true,
        });
        expect(adRows(h.store)).toEqual([
          expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
        ]);
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        // Paid in full: no reason is stored.
        expect(permitRow(h.store, permitId)).not.toHaveProperty(
          'points_settled_reason',
        );
      });

      it('pays a double to a closed member nothing, on the first callback and on its retry, and marks the permit', async () => {
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedCheckinPoints(h.store);
        const { permitId } = await h.service.issuePermit(
          USER,
          'double_reward',
          NOW,
          { source: 'daily_checkin' },
        );
        h.store.members.closed.add(USER);

        const unpaid = { ok: true, minted: false, reason: 'member_closed' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        expect(doubleRows(h.store)).toEqual([]);
        // One lock, taken with the refusal it stored; the retry takes none.
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        expect(permitRow(h.store, permitId)).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
      });

      it('pays a double to a merged member nothing, on the first callback and on its retry, and marks the permit', async () => {
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedCheckinPoints(h.store);
        const { permitId } = await h.service.issuePermit(
          USER,
          'double_reward',
          NOW,
          { source: 'daily_checkin' },
        );
        h.store.members.merged.add(USER);

        const unpaid = { ok: true, minted: false, reason: 'member_merged' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        expect(doubleRows(h.store)).toEqual([]);
        expect(h.store.members.lockSeq.get(USER)).toBeUndefined();
        expect(permitRow(h.store, permitId)).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_merged',
        });
      });
    });

    // The founder's two rules for #9095 (12 Dec 2026): "Yes, a refusal is
    // final" and "Yes, server-only fix" (the server reports an ad as granted
    // only when its points were written).
    describe('a refusal is final, and only an ad whose points were written reads as granted (#9095)', () => {
      it('pays nothing on a later delivery of a refused ad, even after the member cancels the deletion, and logs without ids', async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.closed.add(USER);
        const unpaid = { ok: true, minted: false, reason: 'member_closed' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);

        // The member cancels the deletion: open again, yet the refusal stands.
        h.store.members.closed.delete(USER);
        h.clock.now = new Date(NOW.getTime() + 5 * MINUTE);
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        expect(adRows(h.store)).toEqual([]);
        // The first delivery's lock only, taken with the refusal it stored.
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        expect(permitRow(h.store, permitId)).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_ssv_refusal_stands reason=member_closed',
        );
        expect(logged(warn)).not.toContain(USER);
        expect(logged(warn)).not.toContain(permitId);
        // Nor does the sweep pay it, and the status shows no grant.
        await expect(
          h.service.settleUnsettledPermits(
            new Date(NOW.getTime() + 30 * MINUTE),
          ),
        ).resolves.toEqual(NONE);
        expect(adRows(h.store)).toEqual([]);
        await expect(
          h.service.getStatus(USER, h.clock.now),
        ).resolves.toMatchObject({ lastGrantAt: null });
      });

      it('keeps a merged or missing refusal too, without asking the member again', async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.merged.add(USER);
        const unpaid = { ok: true, minted: false, reason: 'member_merged' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        const writes =
          h.store.pointService.addPointsUnderMemberLock.mock.calls.length;
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        // The retry answers from the stored refusal: no second locked write.
        expect(
          h.store.pointService.addPointsUnderMemberLock.mock.calls.length,
        ).toBe(writes);
      });

      it('still answers a key whose points were written as paid, though a refusal is stored: the paid key replays first', async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.closed.add(USER);
        await expect(h.ssv(permitId, 'tx-1')).resolves.toMatchObject({
          minted: false,
          reason: 'member_closed',
        });
        // A concurrent delivery wrote the points before the refusal's mark
        // landed (the member had cancelled the deletion meanwhile).
        seedAdPoints(h.store, 'tx-1', 3);

        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
          ok: true,
          minted: true,
          replay: true,
        });
        expect(adRows(h.store)).toHaveLength(1);
      });

      it('pays nothing on a later delivery of a refused double, and keeps its offer listed and its boost unclaimed, so the app shows its "points are being checked"', async () => {
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedCheckinPoints(h.store);
        const { permitId } = await h.service.issuePermit(
          USER,
          'double_reward',
          NOW,
          { source: 'daily_checkin' },
        );
        h.store.members.closed.add(USER);
        const unpaid = { ok: true, minted: false, reason: 'member_closed' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        h.store.members.closed.delete(USER);
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        expect(doubleRows(h.store)).toEqual([]);

        const status = await h.service.getStatus(USER, NOW);
        expect(status.lastGrantAt).toBeNull();
        expect(status.double?.offers).toEqual([
          expect.objectContaining({ source: 'daily_checkin' }),
        ]);
        // Taking it again is still refused: the grant's permit is consumed.
        await expect(
          h.service.issuePermit(USER, 'double_reward', NOW, {
            source: 'daily_checkin',
          }),
        ).rejects.toMatchObject({
          response: { code: 'REWARDED_ADS_DOUBLE_UNAVAILABLE' },
        });
      });

      it('reports as the last grant the last ad whose points were written, not a later refused one', async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const paid = await h.service.issuePermit(USER, 'daily_bonus', NOW);
        await expect(h.ssv(paid.permitId, 'tx-1')).resolves.toEqual({
          ok: true,
          minted: true,
        });
        await expect(h.service.getStatus(USER, NOW)).resolves.toMatchObject({
          lastGrantAt: NOW.toISOString(),
        });

        const later = new Date(NOW.getTime() + 5 * MINUTE);
        h.clock.now = later;
        h.store.members.closed.add(USER);
        const refused = await h.service.issuePermit(USER, 'daily_bonus', later);
        await expect(h.ssv(refused.permitId, 'tx-2')).resolves.toMatchObject({
          minted: false,
          reason: 'member_closed',
        });
        expect(permitRow(h.store, refused.permitId)?.updatedAt).toEqual(later);
        await expect(h.service.getStatus(USER, later)).resolves.toMatchObject({
          lastGrantAt: NOW.toISOString(),
        });
      });
    });

    // CodeRabbit on #9095 (review of 73a0aca0e): a closure can be undone, so
    // a closed refusal is answered as final only once its mark is stored.
    describe('a closed refusal it cannot store (#9095 review)', () => {
      /** The settle store fails once, with a message that names the permit. */
      const failMarkOnce = (h: ReturnType<typeof makeHarness>, id: string) =>
        jest.spyOn(h.permits, 'markSettled').mockRejectedValueOnce(
          Object.assign(new Error(`settle store down for ${id}`), {
            code: 'ECONNRESET',
          }),
        );
      const answerOf = (attempt: Promise<unknown>) =>
        attempt.then(
          () => {
            throw new Error('the callback answered');
          },
          (error: unknown) => error,
        );

      it('answers an error, not a refusal, writes nothing, and logs without ids; the retry that stores the refusal is final, so neither a later retry nor the sweep pays the member after the deletion is cancelled', async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.closed.add(USER);
        failMarkOnce(h, permitId);

        const failure = await answerOf(h.ssv(permitId, 'tx-1'));
        expect(failure).toBeInstanceOf(ServiceUnavailableException);
        expect(failure).toMatchObject({
          response: { code: 'REWARDED_ADS_REFUSAL_UNRECORDED' },
        });
        expect(adRows(h.store)).toEqual([]);
        expect(h.store.members.lockSeq.get(USER)).toBeUndefined();
        expect(permitRow(h.store, permitId)?.status).toBe('consumed');
        expect(permitRow(h.store, permitId)?.points_settled_at ?? null).toBe(
          null,
        );
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_ssv_refusal_unrecorded reason=member_closed name=Error code=ECONNRESET',
        );
        expect(error).not.toHaveBeenCalledWith(
          'rewarded_ads_ssv_unpaid reason=member_closed',
        );
        expect(logged(error)).not.toContain(USER);
        expect(logged(error)).not.toContain(permitId);

        // Google retries; the member is still closed: refused, and stored.
        const unpaid = { ok: true, minted: false, reason: 'member_closed' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        expect(permitRow(h.store, permitId)).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });

        // The member cancels the deletion: the stored refusal stands.
        h.store.members.closed.delete(USER);
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        await expect(
          h.service.settleUnsettledPermits(
            new Date(NOW.getTime() + 30 * MINUTE),
          ),
        ).resolves.toEqual(NONE);
        expect(adRows(h.store)).toEqual([]);
        await expect(h.service.getStatus(USER, NOW)).resolves.toMatchObject({
          lastGrantAt: null,
        });
      });

      it('made no refusal when it could not store one: once the member cancels the deletion, the next delivery decides again and pays, as a first delivery arriving then would, and the sweep adds nothing', async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.closed.add(USER);
        failMarkOnce(h, permitId);
        await expect(answerOf(h.ssv(permitId, 'tx-1'))).resolves.toBeInstanceOf(
          ServiceUnavailableException,
        );

        // A consumed permit with no mark and no points: the state a callback
        // that stopped before its write leaves, which C1 pays.
        h.store.members.closed.delete(USER);
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual({
          ok: true,
          minted: true,
          replay: true,
        });
        await expect(
          h.service.settleUnsettledPermits(
            new Date(NOW.getTime() + 30 * MINUTE),
          ),
        ).resolves.toEqual(NONE);
        expect(adRows(h.store)).toEqual([
          expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
        ]);
      });

      it('answers a refused double an error too while its refusal cannot be stored, and pays nothing', async () => {
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedCheckinPoints(h.store);
        const { permitId } = await h.service.issuePermit(
          USER,
          'double_reward',
          NOW,
          { source: 'daily_checkin' },
        );
        h.store.members.closed.add(USER);
        failMarkOnce(h, permitId);

        await expect(answerOf(h.ssv(permitId, 'tx-1'))).resolves.toMatchObject({
          response: { code: 'REWARDED_ADS_REFUSAL_UNRECORDED' },
        });
        expect(doubleRows(h.store)).toEqual([]);
        // The replay, still closed: refused, stored, and final from then on.
        const unpaid = { ok: true, minted: false, reason: 'member_closed' };
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        h.store.members.closed.delete(USER);
        await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
        expect(doubleRows(h.store)).toEqual([]);
      });

      it('keeps the mark of a merged or missing refusal best effort: neither can be undone, so the callback still answers it, and the retry refuses it again', async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        for (const [reason, refuse] of [
          [
            'member_merged',
            (h: ReturnType<typeof makeHarness>) =>
              h.store.members.merged.add(USER),
          ],
          [
            'member_missing',
            (h: ReturnType<typeof makeHarness>) =>
              h.store.members.missing.add(USER),
          ],
        ] as const) {
          const h = makeHarness();
          const { permitId } = await h.service.issuePermit(
            USER,
            'daily_bonus',
            NOW,
          );
          refuse(h);
          failMarkOnce(h, permitId);
          const unpaid = { ok: true, minted: false, reason };
          await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
          expect(permitRow(h.store, permitId)?.points_settled_at ?? null).toBe(
            null,
          );
          await expect(h.ssv(permitId, 'tx-1')).resolves.toEqual(unpaid);
          expect(permitRow(h.store, permitId)).toMatchObject({
            points_settled_reason: reason,
          });
          expect(adRows(h.store)).toEqual([]);
        }
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settle_mark_failed name=Error code=ECONNRESET',
        );
      });
    });

    // #9095 follow-up: the locked write reads the permit's stored refusal
    // again under the member lock, so a refusal and another delivery of the
    // same ad take the lock one at a time and cannot pass each other.
    describe('a refusal and another delivery of the same ad, one at a time under the member lock (#9095 follow-up)', () => {
      const UNPAID = { ok: true, minted: false, reason: 'member_closed' };

      /** A promise a test settles by hand, to hold one step until another ran. */
      const deferred = () => {
        let resolve: () => void = () => undefined;
        const promise = new Promise<void>((settle) => {
          resolve = settle;
        });
        return { promise, resolve };
      };

      const quietLogs = () => ({
        error: jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined),
        warn: jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined),
      });

      /**
       * Google's retry reads no stored refusal. Before it writes, the first
       * delivery (held after its consume until `goOn`) refuses the closed
       * member and answers, and then the member cancels the deletion.
       */
      const retryPastTheFirst = async (
        h: ReturnType<typeof makeHarness>,
        first: Promise<unknown>,
        goOn: () => void,
        permitId: string,
        tx: string,
      ) => {
        let firstAnswer: unknown;
        const read = h.permits.findSettledReason.bind(h.permits);
        jest
          .spyOn(h.permits, 'findSettledReason')
          .mockImplementationOnce(async (...args) => {
            const before = await read(...args);
            goOn();
            firstAnswer = await first;
            h.store.members.closed.delete(USER);
            return before;
          });
        const retry = await h.ssv(permitId, tx);
        return { firstAnswer, retry };
      };

      it("pays no daily bonus on Google's retry that read no refusal before the first delivery stored one, though the member cancelled the deletion before the retry wrote", async () => {
        process.env.REWARDED_ADS_POINTS = '3';
        const { error, warn } = quietLogs();
        const h = makeHarness();
        const { permitId } = await h.service.issuePermit(
          USER,
          'daily_bonus',
          NOW,
        );
        h.store.members.closed.add(USER);
        const consumed = deferred();
        const goOn = deferred();
        const consume = h.permits.consumeDailyBonus.bind(h.permits);
        jest
          .spyOn(h.permits, 'consumeDailyBonus')
          .mockImplementationOnce(async (...args) => {
            const claimed = await consume(...args);
            consumed.resolve();
            await goOn.promise;
            return claimed;
          });
        const first = h.ssv(permitId, 'tx-1');
        await consumed.promise;

        const { firstAnswer, retry } = await retryPastTheFirst(
          h,
          first,
          goOn.resolve,
          permitId,
          'tx-1',
        );

        expect(firstAnswer).toEqual(UNPAID);
        expect(retry).toEqual(UNPAID);
        expect(adRows(h.store)).toEqual([]);
        // The first delivery's refusal took the lock once; the retry wrote
        // nothing under it.
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        expect(permitRow(h.store, permitId)).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_ssv_unpaid reason=member_closed',
        );
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_ssv_refusal_stands reason=member_closed',
        );
        expect(logged(error)).not.toMatch(new RegExp(`${USER}|${permitId}`));
        expect(logged(warn)).not.toMatch(new RegExp(`${USER}|${permitId}`));
        await expect(h.service.getStatus(USER, NOW)).resolves.toMatchObject({
          lastGrantAt: null,
        });
        await expect(
          h.service.settleUnsettledPermits(
            new Date(NOW.getTime() + 30 * MINUTE),
          ),
        ).resolves.toEqual(NONE);
      });

      it("pays no double on Google's retry that read no refusal before the first delivery stored one, though the member cancelled the deletion before the retry wrote", async () => {
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        const { error, warn } = quietLogs();
        const h = makeHarness();
        seedCheckinPoints(h.store);
        const { permitId } = await h.service.issuePermit(
          USER,
          'double_reward',
          NOW,
          { source: 'daily_checkin' },
        );
        h.store.members.closed.add(USER);
        const consumed = deferred();
        const goOn = deferred();
        const consume = h.permits.consumeDouble.bind(h.permits);
        jest
          .spyOn(h.permits, 'consumeDouble')
          .mockImplementationOnce(async (...args) => {
            const claimed = await consume(...args);
            consumed.resolve();
            await goOn.promise;
            return claimed;
          });
        const first = h.ssv(permitId, 'tx-1');
        await consumed.promise;

        const { firstAnswer, retry } = await retryPastTheFirst(
          h,
          first,
          goOn.resolve,
          permitId,
          'tx-1',
        );

        expect(firstAnswer).toEqual(UNPAID);
        expect(retry).toEqual(UNPAID);
        expect(doubleRows(h.store)).toEqual([]);
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        expect(permitRow(h.store, permitId)).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_ssv_unpaid reason=member_closed',
        );
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_ssv_refusal_stands reason=member_closed',
        );
        expect(logged(warn)).not.toMatch(new RegExp(`${USER}|${permitId}`));
      });
    });
  });

  describe('the settlement sweep', () => {
    it('pays a consumed permit whose points never landed, under its own key and amount, then marks it', async () => {
      process.env.REWARDED_ADS_POINTS = '5';
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'p1',
        tx: 'tx-1',
        at: ago(30),
        points: 3,
      });

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        settled: 1,
      });
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({
          point: 3,
          action: 'ad_reward',
          idempotency_key: 'ssv:tx-1',
        }),
      ]);
      expect(String(adRows(h.store)[0].user_id)).toBe(USER);
      expect(permitRow(h.store, 'p1')).toMatchObject({
        points_settled_at: NOW,
        updatedAt: ago(30),
      });
    });

    it('only marks a permit whose points landed: no second ledger row', async () => {
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'p1',
        tx: 'tx-1',
        at: ago(30),
        points: 3,
      });
      seedAdPoints(h.store, 'tx-1', 3);

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        settled: 1,
      });
      expect(adRows(h.store)).toHaveLength(1);
      expect(permitRow(h.store, 'p1')?.points_settled_at).toEqual(NOW);
    });

    it('leaves a permit consumed in the last 10 minutes to its own callback', async () => {
      const h = makeHarness();
      seedConsumedDaily(h.store, { id: 'p9', tx: 'tx-9', at: ago(9) });
      seedConsumedDaily(h.store, { id: 'p10', tx: 'tx-10', at: ago(10) });
      seedConsumedDaily(h.store, { id: 'p11', tx: 'tx-11', at: ago(11) });

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        settled: 1,
      });
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ idempotency_key: 'ssv:tx-11' }),
      ]);
      expect(permitRow(h.store, 'p9')?.points_settled_at).toBeUndefined();
      expect(permitRow(h.store, 'p10')?.points_settled_at).toBeUndefined();
    });

    it('touches no settled, issued, expired or keyless permit', async () => {
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'settled',
        tx: 'tx-s',
        at: ago(30),
        settledAt: ago(29),
      });
      seedConsumedDaily(h.store, {
        id: 'keyless',
        tx: 'tx-k',
        at: ago(30),
        key: '',
      });
      // Each carries a ledger key of its own, so only the status filter can
      // keep it out of the sweep (#9046 review).
      for (const status of ['issued', 'expired']) {
        h.store.permits.insert({
          permit_id: status,
          user_id: new Types.ObjectId(USER),
          placement_id: 'daily_bonus',
          status,
          day_key: DAY,
          expires_at: ago(15),
          point_idempotency_key: `ssv:tx-${status}`,
          createdAt: ago(31),
          updatedAt: ago(30),
        });
      }

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual(
        NONE,
      );
      expect(adRows(h.store)).toEqual([]);
      expect(permitRow(h.store, 'settled')?.points_settled_at).toEqual(ago(29));
    });

    it("pays a permit consumed before amounts were stored at today's rate", async () => {
      process.env.REWARDED_ADS_POINTS = '4';
      const h = makeHarness();
      seedConsumedDaily(h.store, { id: 'p1', tx: 'tx-1', at: ago(30) });

      await h.service.settleUnsettledPermits(NOW);
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ point: 4, idempotency_key: 'ssv:tx-1' }),
      ]);
    });

    it("pays today's rate for a stored amount that is not a whole number of at least 1", async () => {
      process.env.REWARDED_ADS_POINTS = '4';
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'p1',
        tx: 'tx-1',
        at: ago(40),
        points: 0,
      });
      seedConsumedDaily(h.store, {
        id: 'p2',
        tx: 'tx-2',
        at: ago(30),
        points: 2.5,
      });

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 2,
        settled: 2,
      });
      expect(
        adRows(h.store).map((row) => [row.idempotency_key, row.point]),
      ).toEqual([
        ['ssv:tx-1', 4],
        ['ssv:tx-2', 4],
      ]);
    });

    it('treats a key bound to another amount as final: marked, logged without ids, never retried', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      process.env.REWARDED_ADS_POINTS = '4';
      const h = makeHarness();
      seedConsumedDaily(h.store, { id: 'p1', tx: 'tx-1', at: ago(30) });
      seedAdPoints(h.store, 'tx-1', 1);

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        final: 1,
      });
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ point: 1, idempotency_key: 'ssv:tx-1' }),
      ]);
      expect(permitRow(h.store, 'p1')).toMatchObject({
        points_settled_at: NOW,
        points_settled_reason: 'key_conflict',
      });
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_settlement_final reason=key_conflict',
      );
      expect(logged(error)).not.toMatch(new RegExp(`${USER}|p1|tx-1`));

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual(
        NONE,
      );
    });

    it('leaves a permit whose write failed for the next run, and goes on with the rest', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'p1',
        tx: 'tx-1',
        at: ago(40),
        points: 3,
      });
      seedConsumedDaily(h.store, {
        id: 'p2',
        tx: 'tx-2',
        at: ago(30),
        points: 3,
      });
      h.store.pointService.addPointsUnderMemberLock.mockRejectedValueOnce(
        Object.assign(new Error('operation exceeded time limit'), {
          name: 'MongoServerError',
          code: 50,
        }),
      );

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 2,
        settled: 1,
        failed: 1,
      });
      expect(permitRow(h.store, 'p1')?.points_settled_at).toBeUndefined();
      expect(permitRow(h.store, 'p2')?.points_settled_at).toEqual(NOW);
      expect(warn).toHaveBeenCalledWith(
        'rewarded_ads_settlement_failed name=MongoServerError code=50',
      );
      expect(logged(warn)).not.toMatch(new RegExp(`${USER}|p1|tx-1`));

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        settled: 1,
      });
      expect(adRows(h.store)).toHaveLength(2);
    });

    it('stops waiting on a permit whose write gives no answer within its bound, and goes on with the rest (#9046 review)', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'p1',
        tx: 'tx-1',
        at: ago(40),
        points: 3,
      });
      seedConsumedDaily(h.store, {
        id: 'p2',
        tx: 'tx-2',
        at: ago(30),
        points: 3,
      });
      // The first write never answers, as a lock wait with no bound would.
      h.store.pointService.addPointsUnderMemberLock.mockImplementationOnce(
        () => new Promise<never>(() => undefined),
      );

      // Without the bound the run would never end: give it 2 s.
      let sentinel: NodeJS.Timeout | undefined;
      const run = await Promise.race([
        h.service.settleUnsettledPermits(NOW, { permitMaxMs: 20 }),
        new Promise<'hung'>((resolve) => {
          sentinel = setTimeout(() => resolve('hung'), 2_000);
        }),
      ]).finally(() => clearTimeout(sentinel));

      expect(run).toEqual({ ...NONE, scanned: 2, settled: 1, failed: 1 });
      expect(permitRow(h.store, 'p1')?.points_settled_at).toBeUndefined();
      expect(permitRow(h.store, 'p2')?.points_settled_at).toEqual(NOW);
      expect(adRows(h.store)).toEqual([
        expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-2' }),
      ]);
      expect(warn).toHaveBeenCalledWith(
        'rewarded_ads_settlement_failed name=SettlePermitTimedOutError',
      );
      expect(logged(warn)).not.toMatch(new RegExp(`${USER}|p1|tx-1`));

      // The next run finishes it under its own key.
      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        settled: 1,
      });
      expect(adRows(h.store)).toHaveLength(2);
    });

    it('mints nothing while rewarded ads are off or their amounts are misconfigured', async () => {
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'p1',
        tx: 'tx-1',
        at: ago(30),
        points: 3,
      });

      delete process.env.REWARDED_ADS_ENABLED;
      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        skipped: 'disabled',
      });
      process.env.REWARDED_ADS_ENABLED = '1';
      process.env.REWARDED_ADS_DAILY_CAP = 'many';
      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        skipped: 'misconfigured',
      });
      expect(adRows(h.store)).toEqual([]);
      expect(permitRow(h.store, 'p1')?.points_settled_at).toBeUndefined();
    });

    it('leaves doubles alone while the double is off, and pays them under their own key once it is on', async () => {
      const h = makeHarness();
      seedConsumedDouble(h.store, { at: ago(30), points: 20 });

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        deferred: 1,
      });
      expect(doubleRows(h.store)).toEqual([]);
      expect(permitRow(h.store, 'double-1')?.points_settled_at).toBeUndefined();

      process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        settled: 1,
      });
      expect(doubleRows(h.store)).toEqual([
        expect.objectContaining({ point: 20, idempotency_key: DOUBLE_KEY }),
      ]);
      expect(permitRow(h.store, 'double-1')?.points_settled_at).toEqual(NOW);
    });

    it('treats a double permit with no amount as final', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
      const h = makeHarness();
      seedConsumedDouble(h.store, { at: ago(30) });

      await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        final: 1,
      });
      expect(doubleRows(h.store)).toEqual([]);
      expect(permitRow(h.store, 'double-1')).toMatchObject({
        points_settled_at: NOW,
        points_settled_reason: 'double_incomplete',
      });
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_settlement_final reason=double_incomplete',
      );
    });

    describe('an attempt whose permit bound passed (#9046 review)', () => {
      /** Delays the write under this key, which then lands as it would. */
      function answerLate(
        h: ReturnType<typeof makeHarness>,
        key: string,
        ms: number,
      ) {
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        let landed: Promise<unknown> = Promise.resolve();
        write.mockImplementation(async (...args) => {
          if (args[4] !== key) return ledger(...args);
          const late = new Promise((resolve) => setTimeout(resolve, ms)).then(
            () => ledger(...args),
          );
          landed = late;
          return late;
        });
        return () => landed;
      }

      it('starts no step after a write that answered late: its paid mark came with the points, so the next run finds nothing to do (#9095 follow-up)', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        const landed = answerLate(h, 'ssv:tx-1', 60);
        const markSettled = jest.spyOn(h.permits, 'markSettled');

        await expect(
          h.service.settleUnsettledPermits(NOW, { permitMaxMs: 20 }),
        ).resolves.toEqual({ ...NONE, scanned: 1, failed: 1 });
        await landed();
        // Let the attempt's own steps after the write run, if it had any.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(adRows(h.store)).toEqual([
          expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
        ]);
        // One mark, written inside the write (the fake store's transaction
        // token is null); the attempt started none after it.
        expect(markSettled.mock.calls).toEqual([['p1', NOW, null, null]]);
        expect(permitRow(h.store, 'p1')?.points_settled_at).toEqual(NOW);
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_failed name=SettlePermitTimedOutError',
        );
        // Paid, late or not: nothing is final to log.
        expect(error).not.toHaveBeenCalled();

        // The next run reads no unsettled permit: no second row.
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual(
          NONE,
        );
        expect(adRows(h.store)).toHaveLength(1);
      });

      it('starts no reversal check of a quest double whose write answered late, and leaves it for the next run', async () => {
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        const identity = `quest_task_v2:6550bb000000000000000001:task-1:${USER}`;
        const key = `ad_double:v1:${identity}`;
        h.store.permits.insert({
          permit_id: 'quest-double',
          user_id: new Types.ObjectId(USER),
          placement_id: 'double_reward',
          status: 'consumed',
          day_key: DAY,
          expires_at: new Date(ago(40).getTime() + 15 * MINUTE),
          ssv_transaction_id: 'tx-quest',
          point_idempotency_key: key,
          grant_source: 'quest_task',
          grant_key: identity,
          reward_points: 20,
          createdAt: ago(41),
          updatedAt: ago(40),
        });
        const landed = answerLate(h, key, 60);
        const reversal = jest.spyOn(
          RewardedAdsDoubleService.prototype,
          'reverseDoubleIfAwardReversed',
        );

        await expect(
          h.service.settleUnsettledPermits(NOW, { permitMaxMs: 20 }),
        ).resolves.toEqual({ ...NONE, scanned: 1, failed: 1 });
        await landed();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(
          h.store.points.docs.filter((doc) => doc.idempotency_key === key),
        ).toHaveLength(1);
        expect(reversal).not.toHaveBeenCalled();
        expect(
          permitRow(h.store, 'quest-double')?.points_settled_at,
        ).toBeUndefined();

        // The next run replays the paid key, runs the reversal check, marks it.
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          settled: 1,
        });
        expect(reversal).toHaveBeenCalledTimes(1);
        expect(permitRow(h.store, 'quest-double')?.points_settled_at).toEqual(
          NOW,
        );
      });

      it('starts no write after its refusal read answered late: it stores no closed refusal, so a member who cancels the deletion is paid by the next run (#9164 review)', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.closed.add(USER);
        const read = h.permits.findSettledReason.bind(h.permits);
        let landed: Promise<unknown> = Promise.resolve();
        jest
          .spyOn(h.permits, 'findSettledReason')
          .mockImplementationOnce((...args) => {
            const late = new Promise((resolve) => setTimeout(resolve, 60)).then(
              () => read(...args),
            );
            landed = late;
            return late;
          });

        await expect(
          h.service.settleUnsettledPermits(NOW, { permitMaxMs: 20 }),
        ).resolves.toEqual({ ...NONE, scanned: 1, failed: 1 });
        await landed;
        // Let the attempt's own steps after the read run, if it had any.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(
          h.store.pointService.addPointsUnderMemberLock,
        ).not.toHaveBeenCalled();
        expect(h.store.members.lockSeq.get(USER)).toBeUndefined();
        expect(permitRow(h.store, 'p1')?.points_settled_at).toBeUndefined();
        expect(permitRow(h.store, 'p1')).not.toHaveProperty(
          'points_settled_reason',
        );
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_failed name=SettlePermitTimedOutError',
        );

        // The run counted it failed and stored no refusal: once the member
        // cancels the deletion, the next run decides again and pays.
        h.store.members.closed.delete(USER);
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          settled: 1,
        });
        expect(adRows(h.store)).toEqual([
          expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
        ]);
      });

      it("logs as final a closed member's refusal its write stored after the permit's bound passed, keeps the permit counted failed, and starts nothing after the write (#9164 review)", async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.closed.add(USER);
        const landed = answerLate(h, 'ssv:tx-1', 60);
        const markSettled = jest.spyOn(h.permits, 'markSettled');

        await expect(
          h.service.settleUnsettledPermits(NOW, { permitMaxMs: 20 }),
        ).resolves.toEqual({ ...NONE, scanned: 1, failed: 1 });
        expect(error).not.toHaveBeenCalled();
        await landed();
        // Let the attempt's own steps after the write run, if it had any.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(adRows(h.store)).toEqual([]);
        // The refusal, stored by the write itself; no mark after it.
        expect(markSettled.mock.calls).toEqual([
          ['p1', NOW, 'member_closed', null],
        ]);
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_failed name=SettlePermitTimedOutError',
        );
        // Final once it committed, though the run counted it failed: logged
        // for a person to look at, as a refusal decided in time is.
        expect(error.mock.calls).toEqual([
          ['rewarded_ads_settlement_final reason=member_closed late=true'],
        ]);

        // No later run reads the permit again.
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual(
          NONE,
        );
        expect(error).toHaveBeenCalledTimes(1);
      });

      it("logs nothing as final for a merged member's write that answered after the permit's bound passed: it stored nothing, so the next run marks the permit final and logs it once (#9164 review)", async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.merged.add(USER);
        const landed = answerLate(h, 'ssv:tx-1', 60);

        await expect(
          h.service.settleUnsettledPermits(NOW, { permitMaxMs: 20 }),
        ).resolves.toEqual({ ...NONE, scanned: 1, failed: 1 });
        await landed();
        // Let the attempt's own steps after the write run, if it had any.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(adRows(h.store)).toEqual([]);
        expect(permitRow(h.store, 'p1')?.points_settled_at).toBeUndefined();
        expect(error).not.toHaveBeenCalled();

        // The next run decides it in time: final, logged once.
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          final: 1,
        });
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_merged',
        });
        expect(error.mock.calls).toEqual([
          ['rewarded_ads_settlement_final reason=member_merged'],
        ]);
      });
    });

    describe('a write whose answer was lost after it committed (#9164 review)', () => {
      const lostReply = () =>
        Object.assign(new Error('connection closed'), {
          name: 'MongoNetworkError',
        });

      /**
       * Runs the write under this key, `ms` late when given, then throws as
       * a write whose COMMIT reply never came back does: what it stored
       * stays, unless `rolledBack` (a COMMIT the database never took).
       */
      function loseTheAnswer(
        h: ReturnType<typeof makeHarness>,
        key: string,
        options: { ms?: number; rolledBack?: boolean } = {},
      ) {
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        let landed: Promise<unknown> = Promise.resolve();
        write.mockImplementation(async (...args) => {
          if (args[4] !== key) return ledger(...args);
          const lost = (async () => {
            if (options.ms) {
              await new Promise((resolve) => setTimeout(resolve, options.ms));
            }
            await ledger(...args);
            const row = permitRow(h.store, 'p1');
            if (options.rolledBack && row) {
              delete row.points_settled_at;
              delete row.points_settled_reason;
            }
            throw lostReply();
          })();
          landed = lost.catch(() => undefined);
          return lost;
        });
        return {
          landed: () => landed,
          restore: () => write.mockImplementation(ledger),
        };
      }

      it("logs as final a closed member's refusal that committed though its write's answer was lost, read back from the store, and keeps the permit counted failed", async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.closed.add(USER);
        loseTheAnswer(h, 'ssv:tx-1');
        const markSettled = jest.spyOn(h.permits, 'markSettled');

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          failed: 1,
        });
        expect(adRows(h.store)).toEqual([]);
        // The refusal, stored by the write itself; nothing written after it.
        expect(markSettled.mock.calls).toEqual([
          ['p1', NOW, 'member_closed', null],
        ]);
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_failed name=MongoNetworkError',
        );
        expect(error.mock.calls).toEqual([
          ['rewarded_ads_settlement_final reason=member_closed'],
        ]);

        // No later run reads the permit again.
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual(
          NONE,
        );
        expect(error).toHaveBeenCalledTimes(1);
      });

      it("logs it with late=true when the answer was lost after the permit's bound passed", async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.closed.add(USER);
        const { landed } = loseTheAnswer(h, 'ssv:tx-1', { ms: 60 });

        await expect(
          h.service.settleUnsettledPermits(NOW, { permitMaxMs: 20 }),
        ).resolves.toEqual({ ...NONE, scanned: 1, failed: 1 });
        expect(error).not.toHaveBeenCalled();
        await landed();
        // Let the attempt's own steps after the write run.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_failed name=SettlePermitTimedOutError',
        );
        expect(error.mock.calls).toEqual([
          ['rewarded_ads_settlement_final reason=member_closed late=true'],
        ]);
      });

      it('logs nothing as final when the refusal the write stored rolled back: the permit stays unmarked, and the next run decides it and logs it once', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.closed.add(USER);
        const { restore } = loseTheAnswer(h, 'ssv:tx-1', { rolledBack: true });

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          failed: 1,
        });
        expect(permitRow(h.store, 'p1')?.points_settled_at).toBeUndefined();
        expect(error).not.toHaveBeenCalled();

        restore();
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          final: 1,
        });
        expect(error.mock.calls).toEqual([
          ['rewarded_ads_settlement_final reason=member_closed'],
        ]);
      });

      it('logs a read back that fails too without ids, and leaves the failure as it was', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.closed.add(USER);
        loseTheAnswer(h, 'ssv:tx-1');
        const read = h.permits.findSettledReason.bind(h.permits);
        jest
          .spyOn(h.permits, 'findSettledReason')
          .mockImplementationOnce(read)
          .mockRejectedValueOnce(lostReply());

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          failed: 1,
        });
        expect(warn.mock.calls).toEqual([
          ['rewarded_ads_settlement_state_unread name=MongoNetworkError'],
          ['rewarded_ads_settlement_failed name=MongoNetworkError'],
        ]);
        expect(error).not.toHaveBeenCalled();
      });

      it('reads nothing back after a paid write whose answer was lost: its points and paid mark committed, nothing is final, and the next run finds nothing to do', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        loseTheAnswer(h, 'ssv:tx-1');
        const read = jest.spyOn(h.permits, 'findSettledReason');

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          failed: 1,
        });
        // Only the attempt's own first read.
        expect(read).toHaveBeenCalledTimes(1);
        expect(adRows(h.store)).toEqual([
          expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
        ]);
        expect(permitRow(h.store, 'p1')?.points_settled_at).toEqual(NOW);
        expect(error).not.toHaveBeenCalled();

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual(
          NONE,
        );
        expect(adRows(h.store)).toHaveLength(1);
      });
    });

    describe('a permit its own write settled (#9164 review)', () => {
      /**
       * Fails every permit mark made outside the locked write, as a mark
       * store that goes down once the write has committed; a mark the write
       * makes in its own transaction still lands. Returns the marks tried
       * outside.
       */
      function failMarksOutsideTheWrite(h: ReturnType<typeof makeHarness>) {
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        let writing = 0;
        write.mockImplementation(async (...args) => {
          writing += 1;
          try {
            return await ledger(...args);
          } finally {
            writing -= 1;
          }
        });
        const mark = h.permits.markSettled.bind(h.permits);
        const outside: unknown[][] = [];
        jest
          .spyOn(h.permits, 'markSettled')
          .mockImplementation(async (...args) => {
            if (writing > 0) return mark(...args);
            outside.push(args);
            throw Object.assign(new Error('connection closed'), {
              name: 'MongoNetworkError',
            });
          });
        return outside;
      }

      it('counts a permit whose points committed with their paid mark as settled, and tries no second mark that could count it failed', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        const outside = failMarksOutsideTheWrite(h);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          settled: 1,
        });
        expect(adRows(h.store)).toEqual([
          expect.objectContaining({ point: 3, idempotency_key: 'ssv:tx-1' }),
        ]);
        expect(permitRow(h.store, 'p1')?.points_settled_at).toEqual(NOW);
        expect(outside).toEqual([]);
        expect(warn).not.toHaveBeenCalled();
      });

      it("counts a closed member's refusal its write stored as final, logged, and tries no second mark", async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.closed.add(USER);
        const outside = failMarksOutsideTheWrite(h);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          final: 1,
        });
        expect(adRows(h.store)).toEqual([]);
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(outside).toEqual([]);
        // Logged once, and not as late: the write answered in time.
        expect(error.mock.calls).toEqual([
          ['rewarded_ads_settlement_final reason=member_closed'],
        ]);
        expect(warn).not.toHaveBeenCalled();
      });

      it('still marks a key paid before the run itself, and leaves it for the next run when that mark fails', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        // Paid by a release that wrote no mark with the points.
        seedAdPoints(h.store, 'tx-1', 3);
        const outside = failMarksOutsideTheWrite(h);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          failed: 1,
        });
        expect(outside).toEqual([['p1', NOW, null, null]]);
        expect(permitRow(h.store, 'p1')?.points_settled_at).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_failed name=MongoNetworkError',
        );

        jest.mocked(h.permits.markSettled).mockRestore();
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          settled: 1,
        });
        expect(adRows(h.store)).toHaveLength(1);
        expect(permitRow(h.store, 'p1')?.points_settled_at).toEqual(NOW);
      });

      it('counts only the mark of the attempt that committed: an attempt run again that replays a key paid meanwhile leaves the first attempt its mark, which rolled back, and the sweep writes its own (MongoDB, on a commit that fails as transient)', async () => {
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        const marks = jest.spyOn(h.permits, 'markSettled');
        h.store.pointService.addPointsUnderMemberLock.mockImplementationOnce(
          async (_userId, _points, _conversionId, _action, _key, refusals) => {
            const record = refusals.record!;
            // The first attempt writes its paid mark, then rolls back: the
            // mark never lands.
            marks.mockImplementationOnce(async () => undefined);
            await record.refusedBefore(null);
            await record.markPaid(null);
            // A writer of an older release pays the key, with no mark,
            // before the attempt runs again. That attempt answers the replay
            // before it reads or writes the record, as both stores do
            // (#9164 review).
            seedAdPoints(h.store, 'tx-1', 3);
            return 'replayed';
          },
        );

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          settled: 1,
        });
        expect(adRows(h.store)).toHaveLength(1);
        expect(permitRow(h.store, 'p1')?.points_settled_at).toEqual(NOW);
        // The first attempt's mark, rolled back, then the sweep's own.
        expect(marks.mock.calls).toEqual([
          ['p1', NOW, null, null],
          ['p1', NOW, null, null],
        ]);
      });
    });

    describe('a page read that fails (#9046 review)', () => {
      /** Fails the page reads numbered in `failing` (1 is the run's first). */
      function failReads(h: ReturnType<typeof makeHarness>, failing: number[]) {
        const read = h.permits.findUnsettled.bind(h.permits);
        let reads = 0;
        jest.spyOn(h.permits, 'findUnsettled').mockImplementation((...args) => {
          reads += 1;
          if (failing.includes(reads)) {
            return Promise.reject(
              Object.assign(new Error('read timed out'), { code: 50 }),
            );
          }
          return read(...args);
        });
      }

      it('keeps its place after the pages it finished, so the next run goes on after them instead of trying their unpaid permits again', async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        for (const [id, minutes] of [
          ['a', 50],
          ['b', 40],
          ['c', 30],
        ] as const) {
          seedConsumedDaily(h.store, {
            id,
            tx: `tx-${id}`,
            at: ago(minutes),
            points: 1,
          });
        }
        // a's write keeps failing, so a stays unpaid; the second page read fails.
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        write.mockImplementation(async (...args) => {
          if (args[4] === 'ssv:tx-a') throw new Error('write failed');
          return ledger(...args);
        });
        failReads(h, [2]);

        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 1 }),
        ).rejects.toMatchObject({ code: 50 });

        // The next run goes on after a, and pays b and c; a waits for the
        // retry from the oldest.
        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 1, maxPages: 2 }),
        ).resolves.toEqual({ ...NONE, scanned: 2, settled: 2 });
        expect(permitRow(h.store, 'b')?.points_settled_at).toEqual(NOW);
        expect(permitRow(h.store, 'c')?.points_settled_at).toEqual(NOW);
        expect(permitRow(h.store, 'a')?.points_settled_at).toBeUndefined();
      });

      it("leaves the walk's place as it was when the run's first page read fails", async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        for (const [id, minutes] of [
          ['a', 50],
          ['b', 40],
          ['c', 30],
        ] as const) {
          seedConsumedDaily(h.store, {
            id,
            tx: `tx-${id}`,
            at: ago(minutes),
            points: 1,
          });
        }
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        // Every write fails, so nothing is ever marked and the walk's place
        // alone decides what each run reads first.
        write.mockImplementation(async () => {
          throw new Error('write failed');
        });
        const firstRead = () => {
          const calls = (h.permits.findUnsettled as jest.Mock).mock.calls;
          return calls[calls.length - 1]?.[0];
        };
        // A run that spends its budget after a: the place is after a.
        failReads(h, [2]);
        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 1, maxPages: 1 }),
        ).resolves.toMatchObject({ failed: 1 });
        // The next run's first read fails: the place stays after a.
        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 1, maxPages: 1 }),
        ).rejects.toMatchObject({ code: 50 });
        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 1, maxPages: 1 }),
        ).resolves.toMatchObject({ failed: 1 });
        expect(firstRead()).toMatchObject({ permitId: 'a' });
      });
    });

    describe('a member merged, closed or gone since the consume (#9046 review)', () => {
      const adRowsByMember = (store: FakeAdsStore) =>
        adRows(store).map((row) => ({
          user: String(row.user_id),
          point: row.point,
          key: row.idempotency_key,
        }));

      it('pays a merged member nothing, marks the permit final once, and still pays the others in the run', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        seedConsumedDaily(h.store, {
          id: 'p2',
          tx: 'tx-2',
          at: ago(30),
          points: 3,
          userId: OTHER,
        });
        h.store.members.merged.add(USER);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 2,
          settled: 1,
          final: 1,
        });
        expect(adRowsByMember(h.store)).toEqual([
          { user: OTHER, point: 3, key: 'ssv:tx-2' },
        ]);
        // The merged member's row was never locked; the open one's was.
        expect(h.store.members.lockSeq.get(USER)).toBeUndefined();
        expect(h.store.members.lockSeq.get(OTHER)).toBe(1);
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_merged',
        });
        expect(permitRow(h.store, 'p2')?.points_settled_at).toEqual(NOW);
        expect(permitRow(h.store, 'p2')).not.toHaveProperty(
          'points_settled_reason',
        );
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_settlement_final reason=member_merged',
        );
        expect(logged(error)).not.toMatch(
          new RegExp(`${USER}|${OTHER}|p1|tx-1`),
        );

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual(
          NONE,
        );
        expect(adRows(h.store)).toHaveLength(1);
      });

      it('pays a closed member nothing, stores the refusal under one lock, marks the permit final, and still pays the others', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        seedConsumedDaily(h.store, {
          id: 'p2',
          tx: 'tx-2',
          at: ago(30),
          points: 3,
          userId: OTHER,
        });
        h.store.members.closed.add(USER);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 2,
          settled: 1,
          final: 1,
        });
        expect(adRowsByMember(h.store)).toEqual([
          { user: OTHER, point: 3, key: 'ssv:tx-2' },
        ]);
        // The refusal is stored with the lock bump, in one transaction.
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        expect(h.store.members.lockSeq.get(OTHER)).toBe(1);
        // The reason is stored with the mark: operators find the permit by it.
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_settlement_final reason=member_closed',
        );
        expect(logged(error)).not.toMatch(
          new RegExp(`${USER}|${OTHER}|p1|tx-1`),
        );
      });

      it('pays no double to a closed member, and stores the refusal under one lock as the double final', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        const h = makeHarness();
        seedConsumedDouble(h.store, { at: ago(30), points: 20 });
        h.store.members.closed.add(USER);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          final: 1,
        });
        expect(doubleRows(h.store)).toEqual([]);
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        // The reason is stored with the mark: operators find the permit by it.
        expect(permitRow(h.store, 'double-1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_settlement_final reason=member_closed',
        );
      });

      it('writes nothing over a refusal a retried callback stored after the run read its page, though the member cancelled the deletion before the write (#9095 review)', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        seedConsumedDouble(h.store, { at: ago(30), points: 20 });
        h.store.members.closed.add(USER);
        const readPage = h.permits.findUnsettled.bind(h.permits);
        jest
          .spyOn(h.permits, 'findUnsettled')
          .mockImplementationOnce(async (...args) => {
            const page = await readPage(...args);
            // Google's retries of both ads land while the run works: the
            // member is closed, so each refusal is stored. Then the member
            // cancels the deletion, before the run takes the member lock.
            const unpaid = { ok: true, minted: false, reason: 'member_closed' };
            await expect(h.ssv('p1', 'tx-1')).resolves.toEqual(unpaid);
            await expect(h.ssv('double-1', 'tx-double')).resolves.toEqual(
              unpaid,
            );
            h.store.members.closed.delete(USER);
            return page;
          });

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 2,
          final: 2,
        });
        expect(adRows(h.store)).toEqual([]);
        expect(doubleRows(h.store)).toEqual([]);
        // Each callback stored its refusal under one lock; the run took none.
        expect(h.store.members.lockSeq.get(USER)).toBe(2);
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_refusal_stands reason=member_closed',
        );
        // The callback logged each refusal already: no second final line.
        expect(error).not.toHaveBeenCalledWith(
          'rewarded_ads_settlement_final reason=member_closed',
        );
        expect(logged(warn)).not.toMatch(new RegExp(`${USER}|p1|double-1`));
      });

      it('writes nothing over a refusal a retried callback stored after the run read none for the permit, though the member cancelled the deletion before the write (#9095 follow-up)', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 3,
        });
        h.store.members.closed.add(USER);
        // The run reads no refusal for p1. Before it writes, Google's retry
        // refuses the closed member and answers, and then the member cancels
        // the deletion: the run's write reads the refusal under the lock.
        let retryAnswer: unknown;
        const read = h.permits.findSettledReason.bind(h.permits);
        jest
          .spyOn(h.permits, 'findSettledReason')
          .mockImplementationOnce(async (...args) => {
            const before = await read(...args);
            retryAnswer = await h.ssv('p1', 'tx-1');
            h.store.members.closed.delete(USER);
            return before;
          });

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          final: 1,
        });
        expect(retryAnswer).toEqual({
          ok: true,
          minted: false,
          reason: 'member_closed',
        });
        expect(adRows(h.store)).toEqual([]);
        // The callback's refusal took the lock once; the run wrote nothing.
        expect(h.store.members.lockSeq.get(USER)).toBe(1);
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        });
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_refusal_stands reason=member_closed',
        );
        expect(error).not.toHaveBeenCalledWith(
          'rewarded_ads_settlement_final reason=member_closed',
        );
        expect(logged(warn)).not.toMatch(new RegExp(`${USER}|p1|tx-1`));
      });

      it('pays a member who no longer exists nothing, and marks the permit final', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(30),
          points: 3,
        });
        h.store.members.missing.add(USER);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          final: 1,
        });
        expect(adRows(h.store)).toEqual([]);
        // The reason is stored with the mark: operators find the permit by it.
        expect(permitRow(h.store, 'p1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_missing',
        });
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_settlement_final reason=member_missing',
        );
      });

      it('pays no double to a merged member, and marks the double final', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
        const h = makeHarness();
        seedConsumedDouble(h.store, { at: ago(30), points: 20 });
        h.store.members.merged.add(USER);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          final: 1,
        });
        expect(doubleRows(h.store)).toEqual([]);
        expect(h.store.members.lockSeq.get(USER)).toBeUndefined();
        // The reason is stored with the mark: operators find the permit by it.
        expect(permitRow(h.store, 'double-1')).toMatchObject({
          points_settled_at: NOW,
          points_settled_reason: 'member_merged',
        });
        expect(error).toHaveBeenCalledWith(
          'rewarded_ads_settlement_final reason=member_merged',
        );
      });

      it('marks a permit whose points landed before the merge: the paid key replays first, no second row, no final', async () => {
        const error = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(30),
          points: 3,
        });
        seedAdPoints(h.store, 'tx-1', 3);
        h.store.members.merged.add(USER);

        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 1,
          settled: 1,
        });
        expect(adRows(h.store)).toHaveLength(1);
        expect(h.store.members.lockSeq.get(USER)).toBeUndefined();
        expect(permitRow(h.store, 'p1')?.points_settled_at).toEqual(NOW);
        expect(error).not.toHaveBeenCalled();
      });
    });

    it('walks oldest first in pages, any member, up to its page budget per run', async () => {
      const h = makeHarness();
      const ages = [50, 40, 30, 20, 15];
      ages.forEach((minutes, i) =>
        seedConsumedDaily(h.store, {
          id: `p${i + 1}`,
          tx: `tx-${i + 1}`,
          at: ago(minutes),
          points: 1,
          userId: i % 2 === 0 ? USER : OTHER,
        }),
      );
      const limits = { pageSize: 2, maxPages: 2 };

      await expect(
        h.service.settleUnsettledPermits(NOW, limits),
      ).resolves.toEqual({ ...NONE, scanned: 4, settled: 4 });
      expect(
        ['p1', 'p2', 'p3', 'p4', 'p5'].map(
          (id) => permitRow(h.store, id)?.points_settled_at !== undefined,
        ),
      ).toEqual([true, true, true, true, false]);
      expect(
        adRows(h.store).map((row) => [
          row.idempotency_key,
          String(row.user_id),
        ]),
      ).toEqual([
        ['ssv:tx-1', USER],
        ['ssv:tx-2', OTHER],
        ['ssv:tx-3', USER],
        ['ssv:tx-4', OTHER],
      ]);

      await expect(
        h.service.settleUnsettledPermits(NOW, limits),
      ).resolves.toEqual({ ...NONE, scanned: 1, settled: 1 });
      expect(permitRow(h.store, 'p5')?.points_settled_at).toEqual(NOW);
    });

    it('moves past the permits it leaves unsettled, and retries none of them in the same run', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const h = makeHarness();
      [40, 30, 20, 15].forEach((minutes, i) =>
        seedConsumedDaily(h.store, {
          id: `p${i + 1}`,
          tx: `tx-${i + 1}`,
          at: ago(minutes),
          points: 1,
        }),
      );
      h.store.pointService.addPointsUnderMemberLock
        .mockRejectedValueOnce(new Error('write failed'))
        .mockRejectedValueOnce(new Error('write failed'));

      await expect(
        h.service.settleUnsettledPermits(NOW, { pageSize: 2, maxPages: 2 }),
      ).resolves.toEqual({ ...NONE, scanned: 4, settled: 2, failed: 2 });
      expect(
        ['p1', 'p2', 'p3', 'p4'].map(
          (id) => permitRow(h.store, id)?.points_settled_at !== undefined,
        ),
      ).toEqual([false, false, true, true]);
    });

    it('never skips a permit that shares its consumed time with the last one on a page', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const h = makeHarness();
      for (const id of ['t2', 't3', 't1']) {
        seedConsumedDaily(h.store, {
          id,
          tx: `tx-${id}`,
          at: ago(30),
          points: 1,
        });
      }
      h.store.pointService.addPointsUnderMemberLock
        .mockRejectedValueOnce(new Error('write failed'))
        .mockRejectedValueOnce(new Error('write failed'));

      await expect(
        h.service.settleUnsettledPermits(NOW, { pageSize: 2, maxPages: 3 }),
      ).resolves.toEqual({ ...NONE, scanned: 3, settled: 1, failed: 2 });
      expect(
        ['t1', 't2', 't3'].map(
          (id) => permitRow(h.store, id)?.points_settled_at !== undefined,
        ),
      ).toEqual([false, false, true]);
    });

    it('reaches the permits past a run budget that older unpaid ones fill, then retries those from the oldest', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const h = makeHarness();
      seedConsumedDouble(h.store, { at: ago(50), points: 20 });
      seedConsumedDaily(h.store, {
        id: 'p2',
        tx: 'tx-2',
        at: ago(40),
        points: 1,
      });
      seedConsumedDaily(h.store, {
        id: 'p3',
        tx: 'tx-3',
        at: ago(30),
        points: 1,
      });
      const write = h.store.pointService.addPointsUnderMemberLock;
      const ledger = write.getMockImplementation();
      if (!ledger) throw new Error('the fake ledger writes for itself');
      write.mockImplementation(async (...args) => {
        if (args[4] === 'ssv:tx-2') throw new Error('write failed');
        return ledger(...args);
      });
      const limits = { pageSize: 2, maxPages: 1 };

      // A double while the double is off and a write that keeps failing
      // fill the whole budget...
      await expect(
        h.service.settleUnsettledPermits(NOW, limits),
      ).resolves.toEqual({ ...NONE, scanned: 2, deferred: 1, failed: 1 });
      // ...so the next run resumes after them and pays the newer permit.
      await expect(
        h.service.settleUnsettledPermits(NOW, limits),
      ).resolves.toEqual({ ...NONE, scanned: 1, settled: 1 });
      expect(permitRow(h.store, 'p3')?.points_settled_at).toEqual(NOW);
      expect(permitRow(h.store, 'p2')?.points_settled_at).toBeUndefined();

      // Having reached the end, the next run starts from the oldest again.
      process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
      write.mockImplementation(ledger);
      await expect(
        h.service.settleUnsettledPermits(NOW, limits),
      ).resolves.toEqual({ ...NONE, scanned: 2, settled: 2 });
      expect(doubleRows(h.store)).toEqual([
        expect.objectContaining({ point: 20, idempotency_key: DOUBLE_KEY }),
      ]);
      expect(permitRow(h.store, 'p2')?.points_settled_at).toEqual(NOW);
    });

    it('retries an unpaid permit from the oldest at least every sixth run, even while newer permits fill every run', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'stuck',
        tx: 'tx-stuck',
        at: ago(60),
        points: 1,
      });
      const write = h.store.pointService.addPointsUnderMemberLock;
      const ledger = write.getMockImplementation();
      if (!ledger) throw new Error('the fake ledger writes for itself');
      write.mockImplementation(async (...args) => {
        if (args[4] === 'ssv:tx-stuck') throw new Error('write failed');
        return ledger(...args);
      });
      const stuckTries = () =>
        write.mock.calls.filter((call) => call[4] === 'ssv:tx-stuck').length;
      const results: unknown[] = [];
      const tries: number[] = [];

      // Before every run two newer permits fall due, so each run fills its
      // budget of two and never reaches the end.
      for (let run = 1; run <= 7; run += 1) {
        for (const n of [1, 2]) {
          seedConsumedDaily(h.store, {
            id: `r${run}-${n}`,
            tx: `tx-r${run}-${n}`,
            at: ago(51 - 4 * run - n),
            points: 1,
          });
        }
        results.push(
          await h.service.settleUnsettledPermits(NOW, {
            pageSize: 2,
            maxPages: 1,
          }),
        );
        tries.push(stuckTries());
      }

      // Runs 2 to 6 resume and pay newer permits; run 7 starts from the
      // oldest and tries the unpaid one again.
      expect(tries).toEqual([1, 1, 1, 1, 1, 1, 2]);
      expect(results).toEqual([
        { ...NONE, scanned: 2, settled: 1, failed: 1 },
        { ...NONE, scanned: 2, settled: 2 },
        { ...NONE, scanned: 2, settled: 2 },
        { ...NONE, scanned: 2, settled: 2 },
        { ...NONE, scanned: 2, settled: 2 },
        { ...NONE, scanned: 2, settled: 2 },
        { ...NONE, scanned: 2, settled: 1, failed: 1 },
      ]);
      expect(
        h.store.permits.docs
          .filter((doc) => doc.points_settled_at === undefined)
          .map((doc) => doc.permit_id)
          .sort(),
      ).toEqual(['r7-1', 'r7-2', 'stuck']);
    });

    it('keeps the walk going through a retry run, so newer permits are reached however many stay unpaid', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const h = makeHarness();
      // Thirteen permits whose writes always fail: more than six runs of two
      // can read.
      for (let n = 1; n <= 13; n += 1) {
        seedConsumedDaily(h.store, {
          id: `s${String(n).padStart(2, '0')}`,
          tx: `tx-s${n}`,
          at: ago(90 - n),
          points: 1,
        });
      }
      seedConsumedDaily(h.store, {
        id: 'fresh',
        tx: 'tx-fresh',
        at: ago(20),
        points: 1,
      });
      const write = h.store.pointService.addPointsUnderMemberLock;
      const ledger = write.getMockImplementation();
      if (!ledger) throw new Error('the fake ledger writes for itself');
      write.mockImplementation(async (...args) => {
        if (String(args[4]).startsWith('ssv:tx-s')) {
          throw new Error('write failed');
        }
        return ledger(...args);
      });
      const tries = (key: string) =>
        write.mock.calls.filter((call) => call[4] === key).length;
      const results: unknown[] = [];
      for (let run = 1; run <= 8; run += 1) {
        results.push(
          await h.service.settleUnsettledPermits(NOW, {
            pageSize: 2,
            maxPages: 1,
          }),
        );
      }

      // Runs 1 to 6 walk s01 to s12, run 7 retries s01 and s02 from the
      // oldest, and run 8 goes on after s12 to the newer permit.
      expect(results).toEqual([
        ...Array.from({ length: 7 }, () => ({
          ...NONE,
          scanned: 2,
          failed: 2,
        })),
        { ...NONE, scanned: 2, settled: 1, failed: 1 },
      ]);
      expect(permitRow(h.store, 'fresh')?.points_settled_at).toEqual(NOW);
      expect([
        tries('ssv:tx-s1'),
        tries('ssv:tx-s3'),
        tries('ssv:tx-s13'),
      ]).toEqual([2, 1, 1]);
    });

    it('starts a new walk from the oldest after one reaches the end, not a retry run, and keeps the new walk going', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const h = makeHarness();
      seedConsumedDaily(h.store, {
        id: 'stuck',
        tx: 'tx-stuck',
        at: ago(80),
        points: 1,
      });
      for (let n = 1; n <= 10; n += 1) {
        seedConsumedDaily(h.store, {
          id: `a${String(n).padStart(2, '0')}`,
          tx: `tx-a${n}`,
          at: ago(80 - n),
          points: 1,
        });
      }
      const write = h.store.pointService.addPointsUnderMemberLock;
      const ledger = write.getMockImplementation();
      if (!ledger) throw new Error('the fake ledger writes for itself');
      write.mockImplementation(async (...args) => {
        if (args[4] === 'ssv:tx-stuck') throw new Error('write failed');
        return ledger(...args);
      });
      const run = () =>
        h.service.settleUnsettledPermits(NOW, { pageSize: 2, maxPages: 1 });
      const results: unknown[] = [];

      // Run 1 reads stuck and a01; runs 2 to 6 resume, and run 6 reaches the
      // end with a10 after five resumed runs.
      for (let n = 1; n <= 6; n += 1) results.push(await run());
      for (let n = 1; n <= 3; n += 1) {
        seedConsumedDaily(h.store, {
          id: `b${n}`,
          tx: `tx-b${n}`,
          at: ago(31 - n),
          points: 1,
        });
      }
      results.push(await run());
      results.push(await run());

      expect(results).toEqual([
        { ...NONE, scanned: 2, settled: 1, failed: 1 },
        ...Array.from({ length: 4 }, () => ({
          ...NONE,
          scanned: 2,
          settled: 2,
        })),
        { ...NONE, scanned: 1, settled: 1 },
        // Run 7 starts the new walk from the oldest; run 8 goes on after b1.
        { ...NONE, scanned: 2, settled: 1, failed: 1 },
        { ...NONE, scanned: 2, settled: 2 },
      ]);
    });

    describe('a run told to stop (#9046 review)', () => {
      /** Aborts `stop` while the write for `key` runs; every write for `failKey` fails. */
      function abortDuring(
        h: ReturnType<typeof makeHarness>,
        stop: AbortController,
        key: string,
        failKey?: string,
      ) {
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        write.mockImplementation(async (...args) => {
          if (args[4] === key) stop.abort();
          if (args[4] === failKey) throw new Error('write failed');
          return ledger(...args);
        });
      }

      it('reads nothing once its signal is aborted, and says it stopped, in counts only', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 1,
        });

        await expect(
          h.service.settleUnsettledPermits(NOW, {
            signal: AbortSignal.abort(),
          }),
        ).resolves.toEqual({ ...NONE, stopped: 'deadline' });
        expect(h.store.permits.readBounds).toEqual([]);
        expect(adRows(h.store)).toEqual([]);
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_stopped scanned=0 settled=0 final=0 failed=0 deferred=0',
        );
      });

      it('lets the write under way finish with its paid mark but starts no step after it and no other permit, and stops (#9046 review, #9095 follow-up)', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        for (const n of [1, 2, 3]) {
          seedConsumedDaily(h.store, {
            id: `p${n}`,
            tx: `tx-${n}`,
            at: ago(50 - n),
            points: 1,
          });
        }
        const stop = new AbortController();
        abortDuring(h, stop, 'ssv:tx-1');
        const markSettled = jest.spyOn(h.permits, 'markSettled');

        await expect(
          h.service.settleUnsettledPermits(NOW, {
            pageSize: 3,
            signal: stop.signal,
          }),
        ).resolves.toEqual({
          ...NONE,
          scanned: 1,
          failed: 1,
          stopped: 'deadline',
        });
        // The write that was sent landed with its paid mark (#9095
        // follow-up); the attempt started nothing after it.
        expect(adRows(h.store)).toEqual([
          expect.objectContaining({ idempotency_key: 'ssv:tx-1' }),
        ]);
        expect(markSettled.mock.calls).toEqual([['p1', NOW, null, null]]);
        expect(permitRow(h.store, 'p1')?.points_settled_at).toEqual(NOW);
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_failed name=SettleAttemptStoppedError',
        );
        expect(h.store.permits.readBounds).toEqual([UNSETTLED_READ_MAX_MS]);

        // A later run pays the two permits the stopped run never reached;
        // the run after it finds nothing, and p1 keeps one row.
        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 3 }),
        ).resolves.toMatchObject({ scanned: 2, settled: 2 });
        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 3 }),
        ).resolves.toMatchObject({ scanned: 0, settled: 0 });
        expect(
          adRows(h.store).filter((row) => row.idempotency_key === 'ssv:tx-1'),
        ).toHaveLength(1);
      });

      it('stops even when the write under way was the last of the walk', async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'p1',
          tx: 'tx-1',
          at: ago(40),
          points: 1,
        });
        const stop = new AbortController();
        abortDuring(h, stop, 'ssv:tx-1');

        await expect(
          h.service.settleUnsettledPermits(NOW, { signal: stop.signal }),
        ).resolves.toEqual({
          ...NONE,
          scanned: 1,
          failed: 1,
          stopped: 'deadline',
        });
      });

      it("saves the walk's place through the last permit it tried, so the next run goes on after it (#9046 round 4)", async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'a',
          tx: 'tx-a',
          at: ago(50),
          points: 1,
        });
        seedConsumedDaily(h.store, {
          id: 'b',
          tx: 'tx-b',
          at: ago(40),
          points: 1,
        });
        seedConsumedDaily(h.store, {
          id: 'c',
          tx: 'tx-c',
          at: ago(30),
          points: 1,
        });
        const stop = new AbortController();
        // a's write keeps failing; the stop comes while b's runs.
        abortDuring(h, stop, 'ssv:tx-b', 'ssv:tx-a');

        await expect(
          h.service.settleUnsettledPermits(NOW, {
            pageSize: 1,
            signal: stop.signal,
          }),
        ).resolves.toEqual({
          ...NONE,
          scanned: 2,
          // a's write failed; b's landed after the stop, so it is not marked.
          failed: 2,
          stopped: 'deadline',
        });
        // Two page reads, each bounded on the database, and no third.
        expect(h.store.permits.readBounds).toEqual([
          UNSETTLED_READ_MAX_MS,
          UNSETTLED_READ_MAX_MS,
        ]);

        // The next run goes on after b, the last permit the stopped run
        // tried, and pays c; a waits for the retry from the oldest.
        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 1, maxPages: 1 }),
        ).resolves.toEqual({ ...NONE, scanned: 1, settled: 1 });
        expect(permitRow(h.store, 'c')?.points_settled_at).toEqual(NOW);
        expect(permitRow(h.store, 'a')?.points_settled_at).toBeUndefined();
      });

      it('goes on past a slow stretch it was stopped in, so the next run reaches the permits after it (#9046 round 4)', async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        for (const [id, minutes] of [
          ['s1', 50],
          ['s2', 45],
          ['p', 40],
        ] as const) {
          seedConsumedDaily(h.store, {
            id,
            tx: `tx-${id}`,
            at: ago(minutes),
            points: 1,
          });
        }
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        let stop = new AbortController();
        // The writes for s1 and s2 never answer, as lock waits with no bound
        // would, and each run's bound passes while s2's write waits.
        write.mockImplementation(async (...args) => {
          if (args[4] === 'ssv:tx-s2') stop.abort();
          if (args[4] === 'ssv:tx-s1' || args[4] === 'ssv:tx-s2') {
            return new Promise<never>(() => undefined);
          }
          return ledger(...args);
        });
        const tick = () => {
          stop = new AbortController();
          return h.service.settleUnsettledPermits(NOW, {
            permitMaxMs: 20,
            signal: stop.signal,
          });
        };

        await expect(tick()).resolves.toEqual({
          ...NONE,
          scanned: 2,
          failed: 2,
          stopped: 'deadline',
        });
        // The second tick goes on after s2 and pays p, instead of waiting on
        // s1 and s2 again until its own bound passes.
        await expect(tick()).resolves.toEqual({
          ...NONE,
          scanned: 1,
          settled: 1,
        });
        expect(permitRow(h.store, 'p')?.points_settled_at).toEqual(NOW);
        expect(adRows(h.store)).toEqual([
          expect.objectContaining({ idempotency_key: 'ssv:tx-p' }),
        ]);
      });

      it("counts a stopped run among the resumed ones, and a stopped retry from the oldest keeps the walk's place (#9046 round 4)", async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        // Two old permits whose writes keep failing, then six that pay.
        for (const [id, minutes] of [
          ['o1', 60],
          ['o2', 59],
          ['n1', 50],
          ['n2', 49],
          ['n3', 48],
          ['n4', 47],
          ['n5', 46],
          ['n6', 45],
        ] as const) {
          seedConsumedDaily(h.store, {
            id,
            tx: `tx-${id}`,
            at: ago(minutes),
            points: 1,
          });
        }
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        let stop = new AbortController();
        // Every run's bound passes during its write.
        write.mockImplementation(async (...args) => {
          stop.abort();
          if (args[4] === 'ssv:tx-o1' || args[4] === 'ssv:tx-o2') {
            throw new Error('write failed');
          }
          return ledger(...args);
        });
        const tried: string[] = [];

        for (let run = 1; run <= 8; run += 1) {
          stop = new AbortController();
          const earlier = write.mock.calls.length;
          const result = await h.service.settleUnsettledPermits(NOW, {
            pageSize: 1,
            maxPages: 1,
            signal: stop.signal,
          });
          expect(result.stopped).toBe('deadline');
          tried.push(
            ...write.mock.calls
              .slice(earlier)
              .map((call) => String(call[4]).replace('ssv:tx-', '')),
          );
        }

        // Each stopped run goes on after the one before. Run 7, the sixth
        // since the walk began at the oldest, retries from the oldest; run 8
        // goes on from where run 6 stopped, not from the retry's place.
        expect(tried).toEqual(['o1', 'o2', 'n1', 'n2', 'n3', 'n4', 'o1', 'n5']);
      });

      it("leaves the walk's place alone when a later run started before it stopped: that run owns it (#9046 round 4)", async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const h = makeHarness();
        seedConsumedDaily(h.store, {
          id: 'a',
          tx: 'tx-a',
          at: ago(50),
          points: 1,
        });
        seedConsumedDaily(h.store, {
          id: 'b',
          tx: 'tx-b',
          at: ago(40),
          points: 1,
        });
        const write = h.store.pointService.addPointsUnderMemberLock;
        const ledger = write.getMockImplementation();
        if (!ledger) throw new Error('the fake ledger writes for itself');
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
          release = () => resolve();
        });
        let entered: () => void = () => undefined;
        const writing = new Promise<void>((resolve) => {
          entered = () => resolve();
        });
        let aWrites = 0;
        // a's write keeps failing; the first one waits until released.
        write.mockImplementation(async (...args) => {
          if (args[4] !== 'ssv:tx-a') return ledger(...args);
          aWrites += 1;
          if (aWrites === 1) {
            entered();
            await held;
          }
          throw new Error('write failed');
        });
        const stop = new AbortController();
        const stopping = h.service.settleUnsettledPermits(NOW, {
          pageSize: 1,
          signal: stop.signal,
        });
        await writing;

        // The bound passes while a's write waits, and the next tick's run
        // starts and reaches the end of the walk, which sends the walk back
        // to the oldest.
        stop.abort();
        await expect(h.service.settleUnsettledPermits(NOW)).resolves.toEqual({
          ...NONE,
          scanned: 2,
          settled: 1,
          failed: 1,
        });
        release();
        await expect(stopping).resolves.toEqual({
          ...NONE,
          scanned: 1,
          failed: 1,
          stopped: 'deadline',
        });

        // The stopped run left that place alone: the next run starts from
        // the oldest, at a, not after it.
        await expect(
          h.service.settleUnsettledPermits(NOW, { pageSize: 1, maxPages: 1 }),
        ).resolves.toEqual({ ...NONE, scanned: 1, failed: 1 });
        expect(aWrites).toBe(3);
      });
    });
  });
});
