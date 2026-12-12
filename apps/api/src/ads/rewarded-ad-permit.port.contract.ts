import { Types } from 'mongoose';

import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type {
  NewRewardedAdPermit,
  RewardedAdPermitPort,
  StoredRewardedAdPermit,
  UnsettledCursor,
} from './rewarded-ad-permit.port';

/**
 * The contract every `RewardedAdPermitPort` adapter keeps (#6395 Part 5).
 * The MongoDB adapter runs it now; the Postgres adapter runs the same suite,
 * so the two cannot drift. It pins what the rewarded-ad money path relies on
 * and a recording cannot see: the expiry boundary, a retried callback that
 * changes nothing, the per-day count and the fences as named results.
 */
export interface RewardedAdPermitContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): RewardedAdPermitPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /**
   * Every stored permit, read outside the port, without store-only fields
   * (for MongoDB, `_id`, `__v` and the schema's timestamps), in insertion
   * order.
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Stores these permits as given, outside the port, timestamps included. */
  store(...permits: Array<Record<string, unknown>>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): RewardedAdPermitPort;
}

const MEMBER = new Types.ObjectId('6550cc000000000000000001');
const OTHER = new Types.ObjectId('6550cc000000000000000002');
const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY = '2026-11-15';
const LATER = (ms: number) => new Date(NOW.getTime() + ms);
const GRANT = `daily_checkin:${MEMBER.toHexString()}:${DAY}`;
const DAY_MS = 24 * 60 * 60_000;
const MINUTE = 60_000;
/** `findUnsettled` from the oldest permit. */
const FROM_OLDEST: UnsettledCursor = { updatedAt: new Date(0), permitId: '' };
const idsOf = (permits: StoredRewardedAdPermit[]) =>
  permits.map((permit) => permit.permit_id);
/** The cursor after this permit, as the sweep builds it. */
const cursorAfter = (permit: StoredRewardedAdPermit | undefined) => ({
  updatedAt: permit?.updatedAt as Date,
  permitId: String(permit?.permit_id),
});

function issued(
  overrides: Partial<NewRewardedAdPermit> = {},
): NewRewardedAdPermit {
  return {
    permit_id: 'permit-a',
    user_id: MEMBER,
    placement_id: 'daily_bonus',
    status: 'issued',
    day_key: DAY,
    expires_at: LATER(15 * 60_000),
    ...overrides,
  };
}

function doubleIssued(
  overrides: Partial<NewRewardedAdPermit> = {},
): NewRewardedAdPermit {
  return issued({
    placement_id: 'double_reward',
    grant_source: 'daily_checkin',
    grant_key: GRANT,
    reward_points: 10,
    ...overrides,
  });
}

/** A permit stored outside the port, in any status. */
function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    permit_id: 'permit-row',
    user_id: MEMBER,
    placement_id: 'daily_bonus',
    status: 'consumed',
    day_key: DAY,
    expires_at: LATER(15 * 60_000),
    ...overrides,
  };
}

const statusOf = async (
  h: RewardedAdPermitContractHarness,
  permitId: string,
) => {
  const permit = await h.port().findByPermitId(permitId);
  if (permit !== null) expectPlainRow(permit);
  return permit?.status;
};

export function describeRewardedAdPermitPortContract(
  name: string,
  harness: () => RewardedAdPermitContractHarness,
): void {
  describe(`RewardedAdPermitPort contract: ${name}`, () => {
    let h: RewardedAdPermitContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('finds nothing in an empty store, and counts zero', async () => {
      const port = h.port();
      await expect(port.findOutstanding(MEMBER, NOW)).resolves.toBeNull();
      await expect(port.findByPermitId('permit-a')).resolves.toBeNull();
      await expect(port.findLastGranted(MEMBER)).resolves.toBeNull();
      await expect(port.countConsumedOnDay(MEMBER, DAY)).resolves.toBe(0);
      await expect(port.isGrantConsumed(GRANT)).resolves.toBe(false);
      await expect(port.findSettledReason('permit-a')).resolves.toBeNull();
      await expect(
        port.findUnsettled(FROM_OLDEST, LATER(DAY_MS), 10),
      ).resolves.toEqual([]);
    });

    it('issue stores the permit as given and finds it back as the member outstanding permit', async () => {
      const port = h.port();
      await expect(port.issue(doubleIssued())).resolves.toBe('issued');
      expect(await h.stored()).toEqual([
        {
          permit_id: 'permit-a',
          user_id: MEMBER,
          placement_id: 'double_reward',
          status: 'issued',
          day_key: DAY,
          expires_at: LATER(15 * 60_000),
          grant_source: 'daily_checkin',
          grant_key: GRANT,
          reward_points: 10,
        },
      ]);
      const outstanding = await port.findOutstanding(MEMBER, NOW);
      expectPlainRow(outstanding);
      expect(outstanding).toEqual(
        expect.objectContaining({
          permit_id: 'permit-a',
          placement_id: 'double_reward',
          status: 'issued',
          day_key: DAY,
          grant_key: GRANT,
        }),
      );
      expect(outstanding?.expires_at).toBeInstanceOf(Date);
      expect(outstanding?.expires_at.getTime()).toBe(
        LATER(15 * 60_000).getTime(),
      );
      expect(String(outstanding?.user_id)).toBe(MEMBER.toHexString());
    });

    it('duplicate: a second issued permit for the same member is a named duplicate result that changes nothing', async () => {
      const port = h.port();
      await port.issue(issued());
      await expect(
        port.issue(
          issued({ permit_id: 'permit-b', placement_id: 'double_reward' }),
        ),
      ).resolves.toBe('duplicate');
      expect((await h.stored()).map((permit) => permit.permit_id)).toEqual([
        'permit-a',
      ]);
    });

    it('duplicate: a permit id already stored is a named duplicate result, whoever holds it', async () => {
      const port = h.port();
      await h.store(row({ permit_id: 'permit-a', user_id: OTHER }));
      await expect(port.issue(issued())).resolves.toBe('duplicate');
      expect(await h.stored()).toHaveLength(1);
    });

    it('issues beside another member issued permit, and beside the member own consumed or expired ones', async () => {
      const port = h.port();
      await h.store(
        row({ permit_id: 'permit-other', user_id: OTHER, status: 'issued' }),
        row({ permit_id: 'permit-used', status: 'consumed' }),
        row({ permit_id: 'permit-old', status: 'expired' }),
      );
      await expect(port.issue(issued())).resolves.toBe('issued');
      await expect(statusOf(h, 'permit-a')).resolves.toBe('issued');
    });

    it('expiry boundary: a permit whose expires_at equals now is not outstanding, and expireStale expires it', async () => {
      const port = h.port();
      await port.issue(issued({ expires_at: NOW }));
      await expect(port.findOutstanding(MEMBER, NOW)).resolves.toBeNull();
      await port.expireStale(MEMBER, NOW);
      await expect(statusOf(h, 'permit-a')).resolves.toBe('expired');
    });

    it('expiry boundary: a permit one millisecond from expiry is outstanding, and expireStale leaves it issued', async () => {
      const port = h.port();
      await port.issue(issued({ expires_at: LATER(1) }));
      const outstanding = await port.findOutstanding(MEMBER, NOW);
      expectPlainRow(outstanding);
      expect(outstanding?.permit_id).toBe('permit-a');
      await port.expireStale(MEMBER, NOW);
      await expect(statusOf(h, 'permit-a')).resolves.toBe('issued');
      // A millisecond later it is past: no longer outstanding.
      await expect(port.findOutstanding(MEMBER, LATER(1))).resolves.toBeNull();
    });

    it('expireStale expires only this member issued permits, never consumed ones or another member', async () => {
      await h.store(
        row({
          permit_id: 'mine-stale',
          status: 'issued',
          expires_at: LATER(-1),
        }),
        row({
          permit_id: 'mine-used',
          status: 'consumed',
          expires_at: LATER(-1),
        }),
        row({
          permit_id: 'other-stale',
          user_id: OTHER,
          status: 'issued',
          expires_at: LATER(-1),
        }),
      );
      await h.port().expireStale(MEMBER, NOW);
      await expect(statusOf(h, 'mine-stale')).resolves.toBe('expired');
      await expect(statusOf(h, 'mine-used')).resolves.toBe('consumed');
      await expect(statusOf(h, 'other-stale')).resolves.toBe('issued');
    });

    it('findOutstanding reads only issued permits of this member', async () => {
      await h.store(
        row({ permit_id: 'mine-used', status: 'consumed' }),
        row({ permit_id: 'mine-old', status: 'expired' }),
        row({ permit_id: 'other-live', user_id: OTHER, status: 'issued' }),
      );
      await expect(h.port().findOutstanding(MEMBER, NOW)).resolves.toBeNull();
    });

    it('expire marks an issued permit expired and leaves a consumed one consumed', async () => {
      await h.store(
        row({ permit_id: 'live', status: 'issued' }),
        row({ permit_id: 'used', user_id: OTHER, status: 'consumed' }),
      );
      const port = h.port();
      await port.expire('live');
      await port.expire('used');
      await port.expire('missing');
      await expect(statusOf(h, 'live')).resolves.toBe('expired');
      await expect(statusOf(h, 'used')).resolves.toBe('consumed');
      expect(await h.stored()).toHaveLength(2);
    });

    it('the day_key count: only this member consumed permits on that Bangkok day', async () => {
      await h.store(
        row({ permit_id: 'today-1' }),
        row({ permit_id: 'today-2' }),
        row({ permit_id: 'yesterday', day_key: '2026-11-14' }),
        row({ permit_id: 'today-live', status: 'issued' }),
        row({ permit_id: 'today-expired', status: 'expired' }),
        row({ permit_id: 'today-other', user_id: OTHER }),
      );
      const port = h.port();
      await expect(port.countConsumedOnDay(MEMBER, DAY)).resolves.toBe(2);
      await expect(port.countConsumedOnDay(MEMBER, '2026-11-14')).resolves.toBe(
        1,
      );
      await expect(port.countConsumedOnDay(OTHER, DAY)).resolves.toBe(1);
      await expect(port.countConsumedOnDay(MEMBER, '2026-11-16')).resolves.toBe(
        0,
      );
    });

    it('consumeDailyBonus consumes a live issued permit, stores the transaction, ledger key and amount, and returns it as stored after', async () => {
      const port = h.port();
      await port.issue(issued());
      const consumed = await port.consumeDailyBonus('permit-a', NOW, {
        ssvTransactionId: 'tx-1',
        pointIdempotencyKey: 'ssv:tx-1',
        rewardPoints: 5,
      });
      expectPlainRow(consumed);
      expect(consumed).toEqual(
        expect.objectContaining({
          permit_id: 'permit-a',
          status: 'consumed',
          ssv_transaction_id: 'tx-1',
          point_idempotency_key: 'ssv:tx-1',
        }),
      );
      expect(consumed?.reward_points).toBe(5);
      expect(await h.stored()).toEqual([
        {
          permit_id: 'permit-a',
          user_id: MEMBER,
          placement_id: 'daily_bonus',
          status: 'consumed',
          day_key: DAY,
          expires_at: LATER(15 * 60_000),
          ssv_transaction_id: 'tx-1',
          point_idempotency_key: 'ssv:tx-1',
          reward_points: 5,
        },
      ]);
    });

    it('expiry boundary: a permit whose expires_at equals now is not consumed, by either callback', async () => {
      const port = h.port();
      await port.issue(doubleIssued({ expires_at: NOW }));
      await expect(
        port.consumeDailyBonus('permit-a', NOW, {
          ssvTransactionId: 'tx-1',
          pointIdempotencyKey: 'ssv:tx-1',
          rewardPoints: 5,
        }),
      ).resolves.toBeNull();
      await expect(
        port.consumeDouble('permit-a', NOW, {
          ssvTransactionId: 'tx-1',
          pointIdempotencyKey: `ad_double:${GRANT}`,
          rewardPoints: 10,
        }),
      ).resolves.toEqual({ outcome: 'not_issued' });
      await expect(statusOf(h, 'permit-a')).resolves.toBe('issued');
      // A millisecond before expiry it still is.
      const consumed = await port.consumeDailyBonus('permit-a', LATER(-1), {
        ssvTransactionId: 'tx-1',
        pointIdempotencyKey: 'ssv:tx-1',
        rewardPoints: 5,
      });
      expectPlainRow(consumed);
      expect(consumed).toEqual(expect.objectContaining({ status: 'consumed' }));
    });

    it('consume is idempotent on a retried callback: the retry consumes nothing and the first receipt stays', async () => {
      const port = h.port();
      await port.issue(issued());
      const receipt = {
        ssvTransactionId: 'tx-1',
        pointIdempotencyKey: 'ssv:tx-1',
        rewardPoints: 5,
      };
      const consumed = await port.consumeDailyBonus('permit-a', NOW, receipt);
      expectPlainRow(consumed);
      const first = await h.stored();
      await expect(
        port.consumeDailyBonus('permit-a', NOW, receipt),
      ).resolves.toBeNull();
      await expect(
        port.consumeDailyBonus('permit-a', NOW, {
          ssvTransactionId: 'tx-2',
          pointIdempotencyKey: 'ssv:tx-2',
          rewardPoints: 5,
        }),
      ).resolves.toBeNull();
      expect(await h.stored()).toEqual(first);
      await expect(port.countConsumedOnDay(MEMBER, DAY)).resolves.toBe(1);
    });

    it('consume is idempotent on a retried callback: a double retried consumes nothing and keeps its first amount and key', async () => {
      const port = h.port();
      await port.issue(doubleIssued());
      const receipt = {
        ssvTransactionId: 'tx-1',
        pointIdempotencyKey: `ad_double:${GRANT}`,
        rewardPoints: 10,
      };
      const firstResult = await port.consumeDouble('permit-a', NOW, receipt);
      expect(firstResult).toEqual(
        expect.objectContaining({ outcome: 'consumed' }),
      );
      if (firstResult.outcome === 'consumed') {
        expectPlainRow(firstResult.permit);
      }
      const first = await h.stored();
      await expect(
        port.consumeDouble('permit-a', NOW, receipt),
      ).resolves.toEqual({
        outcome: 'not_issued',
      });
      await expect(
        port.consumeDouble('permit-a', NOW, { ...receipt, rewardPoints: 99 }),
      ).resolves.toEqual({ outcome: 'not_issued' });
      expect(await h.stored()).toEqual(first);
    });

    it('consumeDouble stores the double point_idempotency_key and reward_points, and returns the permit as stored after', async () => {
      const port = h.port();
      await port.issue(doubleIssued({ reward_points: undefined }));
      const result = await port.consumeDouble('permit-a', NOW, {
        ssvTransactionId: 'tx-1',
        pointIdempotencyKey: `ad_double:${GRANT}`,
        rewardPoints: 12,
      });
      expect(result).toEqual({
        outcome: 'consumed',
        permit: expect.objectContaining({
          permit_id: 'permit-a',
          status: 'consumed',
          ssv_transaction_id: 'tx-1',
          point_idempotency_key: `ad_double:${GRANT}`,
          reward_points: 12,
          grant_source: 'daily_checkin',
          grant_key: GRANT,
        }),
      });
      if (result.outcome === 'consumed') {
        expectPlainRow(result.permit);
      }
      const [stored] = await h.stored();
      expect(stored).toEqual(
        expect.objectContaining({
          status: 'consumed',
          ssv_transaction_id: 'tx-1',
          point_idempotency_key: `ad_double:${GRANT}`,
          reward_points: 12,
        }),
      );
      const found = await port.findByPermitId('permit-a');
      expectPlainRow(found);
      expect(found?.point_idempotency_key).toBe(`ad_double:${GRANT}`);
      expect(found?.reward_points).toBe(12);
      expect(found?.grant_source).toBe('daily_checkin');
    });

    it('duplicate: a double for a grant another permit already consumed is a named duplicate result, and the permit stays issued', async () => {
      await h.store(
        row({
          permit_id: 'permit-first',
          user_id: MEMBER,
          placement_id: 'double_reward',
          grant_source: 'daily_checkin',
          grant_key: GRANT,
          ssv_transaction_id: 'tx-first',
        }),
      );
      const port = h.port();
      await port.issue(doubleIssued());
      await expect(
        port.consumeDouble('permit-a', NOW, {
          ssvTransactionId: 'tx-1',
          pointIdempotencyKey: `ad_double:${GRANT}`,
          rewardPoints: 10,
        }),
      ).resolves.toEqual({ outcome: 'duplicate' });
      await expect(statusOf(h, 'permit-a')).resolves.toBe('issued');
      const found = await port.findByPermitId('permit-a');
      expectPlainRow(found);
      expect(found?.ssv_transaction_id).toBe(undefined);
    });

    it('duplicate: a double whose SSV transaction another permit holds is a named duplicate result', async () => {
      await h.store(
        row({
          permit_id: 'permit-first',
          user_id: OTHER,
          ssv_transaction_id: 'tx-1',
        }),
      );
      const port = h.port();
      await port.issue(doubleIssued());
      await expect(
        port.consumeDouble('permit-a', NOW, {
          ssvTransactionId: 'tx-1',
          pointIdempotencyKey: `ad_double:${GRANT}`,
          rewardPoints: 10,
        }),
      ).resolves.toEqual({ outcome: 'duplicate' });
      await expect(statusOf(h, 'permit-a')).resolves.toBe('issued');
    });

    it('consumeDailyBonus throws when another permit holds the SSV transaction, never a silent null, and the permit stays issued', async () => {
      await h.store(
        row({
          permit_id: 'permit-first',
          user_id: OTHER,
          ssv_transaction_id: 'tx-1',
        }),
      );
      const port = h.port();
      await port.issue(issued());
      await expect(
        port.consumeDailyBonus('permit-a', NOW, {
          ssvTransactionId: 'tx-1',
          pointIdempotencyKey: 'ssv:tx-1',
          rewardPoints: 5,
        }),
      ).rejects.toThrow();
      await expect(statusOf(h, 'permit-a')).resolves.toBe('issued');
      // The refusal was the transaction id's: its own one consumes.
      const consumed = await port.consumeDailyBonus('permit-a', NOW, {
        ssvTransactionId: 'tx-2',
        pointIdempotencyKey: 'ssv:tx-2',
        rewardPoints: 5,
      });
      expectPlainRow(consumed);
      expect(consumed).toEqual(expect.objectContaining({ status: 'consumed' }));
    });

    it('findByPermitId reads the whole permit by its exact id, in any status', async () => {
      await h.store(
        row({
          permit_id: 'used',
          ssv_transaction_id: 'tx-9',
          point_idempotency_key: 'ssv:tx-9',
        }),
        row({ permit_id: 'old', status: 'expired' }),
      );
      const port = h.port();
      const used = await port.findByPermitId('used');
      expectPlainRow(used);
      expect(used).toEqual(
        expect.objectContaining({
          permit_id: 'used',
          status: 'consumed',
          ssv_transaction_id: 'tx-9',
          point_idempotency_key: 'ssv:tx-9',
          day_key: DAY,
        }),
      );
      const old = await port.findByPermitId('old');
      expectPlainRow(old);
      expect(old?.status).toBe('expired');
      await expect(port.findByPermitId('USED')).resolves.toBeNull();
    });

    it('findLastGranted is the member consumed permit updated last whose points were written, with its updatedAt', async () => {
      const settled = { points_settled_at: NOW };
      await h.store(
        row({ permit_id: 'early', updatedAt: LATER(-6 * 60_000), ...settled }),
        row({ permit_id: 'latest', updatedAt: LATER(-4 * 60_000), ...settled }),
        row({ permit_id: 'middle', updatedAt: LATER(-5 * 60_000), ...settled }),
        // Newer, but not paid: refused, never written, or still writing.
        row({
          permit_id: 'refused',
          updatedAt: LATER(-3 * 60_000),
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        }),
        row({
          permit_id: 'conflict',
          updatedAt: LATER(-2 * 60_000),
          points_settled_at: NOW,
          points_settled_reason: 'key_conflict',
        }),
        row({ permit_id: 'writing', updatedAt: LATER(-1 * 60_000) }),
        row({ permit_id: 'live', status: 'issued', updatedAt: NOW }),
        row({ permit_id: 'other', user_id: OTHER, updatedAt: NOW, ...settled }),
      );
      const last = await h.port().findLastGranted(MEMBER);
      expectPlainRow(last);
      expect(last?.permit_id).toBe('latest');
      expect(last?.updatedAt?.toISOString()).toBe(
        LATER(-4 * 60_000).toISOString(),
      );
    });

    it('findLastGranted counts a double paid with a reversal still to check', async () => {
      await h.store(
        row({
          permit_id: 'paid',
          updatedAt: LATER(-2 * 60_000),
          points_settled_at: NOW,
        }),
        row({
          permit_id: 'unverified',
          updatedAt: LATER(-1 * 60_000),
          points_settled_at: NOW,
          points_settled_reason: 'double_reversal_unverified',
        }),
      );
      const last = await h.port().findLastGranted(MEMBER);
      expect(last?.permit_id).toBe('unverified');
    });

    it('isGrantConsumed is true only for a consumed permit of that grant', async () => {
      await h.store(
        row({ permit_id: 'live', status: 'issued', grant_key: 'grant-live' }),
        row({ permit_id: 'old', status: 'expired', grant_key: 'grant-old' }),
        row({ permit_id: 'used', grant_key: 'grant-used' }),
      );
      const port = h.port();
      await expect(port.isGrantConsumed('grant-used')).resolves.toBe(true);
      await expect(port.isGrantConsumed('grant-live')).resolves.toBe(false);
      await expect(port.isGrantConsumed('grant-old')).resolves.toBe(false);
      await expect(port.isGrantConsumed('grant-none')).resolves.toBe(false);
    });

    it('findSettledReason reads the reason stored with the settle mark, and null without one', async () => {
      await h.store(
        row({
          permit_id: 'refused',
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        }),
        row({ permit_id: 'paid', points_settled_at: NOW }),
        row({ permit_id: 'unsettled' }),
      );
      const port = h.port();
      await expect(port.findSettledReason('refused')).resolves.toBe(
        'member_closed',
      );
      await expect(port.findSettledReason('paid')).resolves.toBeNull();
      await expect(port.findSettledReason('unsettled')).resolves.toBeNull();
      await expect(port.findSettledReason('none')).resolves.toBeNull();
      // markSettled's reason reads back.
      await port.markSettled('unsettled', NOW, 'member_merged', null);
      await expect(port.findSettledReason('unsettled')).resolves.toBe(
        'member_merged',
      );
    });

    it('findSettleMark reads the stored reason, and whether the store holds a settle mark, outside a transaction (#9095 follow-up)', async () => {
      await h.store(
        row({
          permit_id: 'refused',
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        }),
        row({ permit_id: 'paid', points_settled_at: NOW }),
        row({ permit_id: 'unsettled' }),
      );
      const port = h.port();
      await expect(port.findSettleMark('refused', null)).resolves.toEqual({
        reason: 'member_closed',
        markable: true,
      });
      await expect(port.findSettleMark('paid', null)).resolves.toEqual({
        reason: null,
        markable: true,
      });
      await expect(port.findSettleMark('unsettled', null)).resolves.toEqual({
        reason: null,
        markable: true,
      });
      // No such permit: nothing to mark.
      await expect(port.findSettleMark('none', null)).resolves.toEqual({
        reason: null,
        markable: false,
      });
    });

    it('markSettled records the settle time on a consumed permit and keeps its updatedAt, the member last grant time', async () => {
      await h.store(
        row({
          permit_id: 'used',
          ssv_transaction_id: 'tx-9',
          point_idempotency_key: 'ssv:tx-9',
          createdAt: LATER(-6 * MINUTE),
          updatedAt: LATER(-5 * MINUTE),
        }),
      );
      const port = h.port();
      await port.markSettled('used', NOW, null, null);
      const [stored] = await h.stored();
      expect(stored?.points_settled_at).toEqual(NOW);
      const settled = await port.findByPermitId('used');
      expectPlainRow(settled);
      expect(settled?.updatedAt?.toISOString()).toBe(
        LATER(-5 * MINUTE).toISOString(),
      );
      // Its points are written and marked: the member's last grant, at the
      // consume time.
      const last = await port.findLastGranted(MEMBER);
      expect(last?.updatedAt?.toISOString()).toBe(
        LATER(-5 * MINUTE).toISOString(),
      );
    });

    it('markSettled keeps the first settle time: a later mark changes nothing', async () => {
      await h.store(
        row({
          permit_id: 'used',
          point_idempotency_key: 'ssv:tx-9',
          updatedAt: LATER(-5 * MINUTE),
        }),
      );
      const port = h.port();
      await port.markSettled('used', NOW, null, null);
      const first = await h.stored();
      expect(first[0]?.points_settled_at).toEqual(NOW);
      await port.markSettled('used', LATER(MINUTE), null, null);
      expect(await h.stored()).toEqual(first);
    });

    it("markSettled stores a final's reason with the first mark, keeps it, and stores none for a paid permit", async () => {
      await h.store(
        row({
          permit_id: 'refused',
          point_idempotency_key: 'ssv:tx-8',
          updatedAt: LATER(-5 * MINUTE),
        }),
        row({
          permit_id: 'paid',
          point_idempotency_key: 'ssv:tx-9',
          updatedAt: LATER(-5 * MINUTE),
        }),
      );
      const port = h.port();
      await port.markSettled('refused', NOW, 'member_merged', null);
      await port.markSettled('paid', NOW, null, null);
      const first = await h.stored();
      expect(first.map((stored) => stored.points_settled_reason)).toEqual([
        'member_merged',
        undefined,
      ]);
      expect(first.map((stored) => stored.points_settled_at)).toEqual([
        NOW,
        NOW,
      ]);
      // A later mark, with or without a reason, changes neither.
      await port.markSettled('refused', LATER(MINUTE), 'key_conflict', null);
      await port.markSettled('paid', LATER(MINUTE), 'double_incomplete', null);
      expect(await h.stored()).toEqual(first);
    });

    it('markSettled changes nothing on an issued, an expired or an unknown permit', async () => {
      await h.store(
        row({ permit_id: 'live', status: 'issued' }),
        row({ permit_id: 'old', status: 'expired' }),
      );
      const port = h.port();
      const before = await h.stored();
      await port.markSettled('live', NOW, null, null);
      await port.markSettled('old', NOW, null, null);
      await port.markSettled('none', NOW, null, null);
      expect(await h.stored()).toEqual(before);
    });

    it('findUnsettled lists consumed permits with a ledger key and no settle time, strictly after the cursor permit and before the end, oldest first, any member', async () => {
      const after = LATER(-60 * MINUTE);
      const before = LATER(-10 * MINUTE);
      await h.store(
        row({
          permit_id: 'second',
          point_idempotency_key: 'ssv:2',
          updatedAt: LATER(-30 * MINUTE),
        }),
        row({
          permit_id: 'first',
          user_id: OTHER,
          placement_id: 'double_reward',
          grant_source: 'daily_checkin',
          grant_key: GRANT,
          reward_points: 7,
          point_idempotency_key: 'ad_double:1',
          updatedAt: LATER(-50 * MINUTE),
        }),
        row({
          permit_id: 'at-after',
          point_idempotency_key: 'ssv:a',
          updatedAt: after,
        }),
        row({
          permit_id: 'at-before',
          point_idempotency_key: 'ssv:b',
          updatedAt: before,
        }),
        row({
          permit_id: 'too-new',
          point_idempotency_key: 'ssv:n',
          updatedAt: LATER(-5 * MINUTE),
        }),
        row({
          permit_id: 'too-old',
          point_idempotency_key: 'ssv:o',
          updatedAt: LATER(-120 * MINUTE),
        }),
        row({
          permit_id: 'settled',
          point_idempotency_key: 'ssv:s',
          points_settled_at: LATER(-20 * MINUTE),
          updatedAt: LATER(-40 * MINUTE),
        }),
        row({ permit_id: 'no-key', updatedAt: LATER(-40 * MINUTE) }),
        row({
          permit_id: 'empty-key',
          point_idempotency_key: '',
          updatedAt: LATER(-40 * MINUTE),
        }),
        row({
          permit_id: 'issued',
          status: 'issued',
          point_idempotency_key: 'ssv:i',
          updatedAt: LATER(-40 * MINUTE),
        }),
        row({
          permit_id: 'expired',
          status: 'expired',
          point_idempotency_key: 'ssv:e',
          updatedAt: LATER(-40 * MINUTE),
        }),
      );
      const found = await h
        .port()
        .findUnsettled({ updatedAt: after, permitId: 'at-after' }, before, 10);
      for (const permit of found) expectPlainRow(permit);
      expect(found.map((permit) => permit.permit_id)).toEqual([
        'first',
        'second',
      ]);
      expect(found[0]).toEqual(
        expect.objectContaining({
          status: 'consumed',
          placement_id: 'double_reward',
          grant_source: 'daily_checkin',
          grant_key: GRANT,
          reward_points: 7,
          point_idempotency_key: 'ad_double:1',
        }),
      );
      expect(found[0]?.user_id.toHexString()).toBe(OTHER.toHexString());
      expect(found[0]?.updatedAt?.toISOString()).toBe(
        LATER(-50 * MINUTE).toISOString(),
      );
    });

    it('findUnsettled answers at most the limit, oldest first, and nothing for a limit under 1', async () => {
      await h.store(
        row({
          permit_id: 'c',
          point_idempotency_key: 'ssv:c',
          updatedAt: LATER(-30 * MINUTE),
        }),
        row({
          permit_id: 'a',
          point_idempotency_key: 'ssv:a',
          updatedAt: LATER(-40 * MINUTE),
        }),
        row({
          permit_id: 'b',
          point_idempotency_key: 'ssv:b',
          updatedAt: LATER(-35 * MINUTE),
        }),
      );
      const port = h.port();
      const page = await port.findUnsettled(FROM_OLDEST, NOW, 2);
      expect(idsOf(page)).toEqual(['a', 'b']);
      const cursor = cursorAfter(page[page.length - 1]);
      expect(cursor.updatedAt).toBeInstanceOf(Date);
      const next = await port.findUnsettled(cursor, NOW, 2);
      expect(idsOf(next)).toEqual(['c']);
      await expect(port.findUnsettled(FROM_OLDEST, NOW, 0)).resolves.toEqual(
        [],
      );
    });

    it('findUnsettled orders permits that share an updatedAt by permit_id and resumes strictly after the cursor permit, so a page boundary never skips a tie', async () => {
      const tied = LATER(-30 * MINUTE);
      await h.store(
        row({
          permit_id: 't-b',
          point_idempotency_key: 'ssv:tb',
          updatedAt: tied,
        }),
        row({
          permit_id: 'z-earlier',
          point_idempotency_key: 'ssv:ze',
          updatedAt: LATER(-31 * MINUTE),
        }),
        row({
          permit_id: 't-c',
          point_idempotency_key: 'ssv:tc',
          updatedAt: tied,
        }),
        row({
          permit_id: 'a-later',
          point_idempotency_key: 'ssv:al',
          updatedAt: LATER(-29 * MINUTE),
        }),
        row({
          permit_id: 't-a',
          point_idempotency_key: 'ssv:ta',
          updatedAt: tied,
        }),
      );
      const port = h.port();
      const first = await port.findUnsettled(FROM_OLDEST, NOW, 2);
      expect(idsOf(first)).toEqual(['z-earlier', 't-a']);
      const second = await port.findUnsettled(
        cursorAfter(first[first.length - 1]),
        NOW,
        2,
      );
      expect(idsOf(second)).toEqual(['t-b', 't-c']);
      const third = await port.findUnsettled(
        cursorAfter(second[second.length - 1]),
        NOW,
        2,
      );
      expect(idsOf(third)).toEqual(['a-later']);
      // An earlier updatedAt comes first, whatever its permit_id.
      const later = await port.findUnsettled(
        { updatedAt: LATER(-31 * MINUTE), permitId: 'zzz' },
        NOW,
        10,
      );
      expect(idsOf(later)).toEqual(['t-a', 't-b', 't-c', 'a-later']);
    });

    it('a settled permit drops out of findUnsettled', async () => {
      await h.store(
        row({
          permit_id: 'a',
          point_idempotency_key: 'ssv:a',
          updatedAt: LATER(-40 * MINUTE),
        }),
        row({
          permit_id: 'b',
          point_idempotency_key: 'ssv:b',
          updatedAt: LATER(-35 * MINUTE),
        }),
      );
      const port = h.port();
      await port.markSettled('a', NOW, null, null);
      const left = await port.findUnsettled(FROM_OLDEST, NOW, 10);
      expect(idsOf(left)).toEqual(['b']);
    });

    it('throws from every method when the database fails, never an empty answer, a zero, a false or a duplicate', async () => {
      const port = h.brokenPort();
      const receipt = {
        ssvTransactionId: 'tx-1',
        pointIdempotencyKey: 'ssv:tx-1',
        rewardPoints: 5,
      };
      await expect(port.issue(issued())).rejects.toThrow();
      await expect(port.findOutstanding(MEMBER, NOW)).rejects.toThrow();
      await expect(port.findByPermitId('permit-a')).rejects.toThrow();
      await expect(port.findLastGranted(MEMBER)).rejects.toThrow();
      await expect(port.countConsumedOnDay(MEMBER, DAY)).rejects.toThrow();
      await expect(port.expire('permit-a')).rejects.toThrow();
      await expect(port.expireStale(MEMBER, NOW)).rejects.toThrow();
      await expect(
        port.consumeDailyBonus('permit-a', NOW, receipt),
      ).rejects.toThrow();
      await expect(
        port.consumeDouble('permit-a', NOW, { ...receipt, rewardPoints: 10 }),
      ).rejects.toThrow();
      await expect(port.isGrantConsumed(GRANT)).rejects.toThrow();
      await expect(port.findSettledReason('permit-a')).rejects.toThrow();
      await expect(port.findSettleMark('permit-a', null)).rejects.toThrow();
      await expect(
        port.markSettled('permit-a', NOW, null, null),
      ).rejects.toThrow();
      await expect(port.findUnsettled(FROM_OLDEST, NOW, 10)).rejects.toThrow();
    });
  });
}

/** A harness whose store runs transactions (#9095 follow-up). */
export interface RewardedAdPermitTransactionHarness extends RewardedAdPermitContractHarness {
  /**
   * Runs `work` in one transaction of the store, then commits it, or rolls
   * it back when `outcome` is `rollback`.
   */
  inTransaction(
    work: (tx: TransactionToken) => Promise<void>,
    outcome: 'commit' | 'rollback',
  ): Promise<void>;
}

/**
 * `inTransaction` over a store's own transaction port: the rollback is a
 * throw the port passes back unchanged, so any other error still fails the
 * test.
 */
export async function inTransactionOf(
  transactions: TransactionPort,
  work: (tx: TransactionToken) => Promise<void>,
  outcome: 'commit' | 'rollback',
): Promise<void> {
  const rollback = new Error('rolled back by the contract');
  try {
    await transactions.run(async (tx) => {
      await work(tx);
      if (outcome === 'rollback') throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

/**
 * The part of the contract a store with transactions keeps (#9095
 * follow-up): the locked rewarded-ad points write reads a permit's settle
 * mark, and writes a closed member's refusal or the paid mark, in its own
 * transaction, so each commits or rolls back with the points write.
 */
export function describeRewardedAdPermitTransactionContract(
  name: string,
  harness: () => RewardedAdPermitTransactionHarness,
): void {
  describe(`RewardedAdPermitPort transaction contract: ${name}`, () => {
    let h: RewardedAdPermitTransactionHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it("markSettled in a caller's transaction commits with it, reason included, and findSettleMark reads the mark inside it before the commit", async () => {
      await h.store(row({ permit_id: 'refused' }), row({ permit_id: 'paid' }));
      const port = h.port();
      await h.inTransaction(async (tx) => {
        await port.markSettled('refused', NOW, 'member_closed', tx);
        await port.markSettled('paid', NOW, null, tx);
        await expect(port.findSettleMark('refused', tx)).resolves.toEqual({
          reason: 'member_closed',
          markable: true,
        });
      }, 'commit');

      await expect(port.findSettledReason('refused')).resolves.toBe(
        'member_closed',
      );
      expect(await h.stored()).toEqual([
        row({
          permit_id: 'refused',
          points_settled_at: NOW,
          points_settled_reason: 'member_closed',
        }),
        row({ permit_id: 'paid', points_settled_at: NOW }),
      ]);
    });

    it("markSettled in a caller's transaction that rolls back leaves the permit unmarked", async () => {
      await h.store(row({ permit_id: 'dropped' }));
      const port = h.port();
      await h.inTransaction(async (tx) => {
        await port.markSettled('dropped', NOW, 'member_closed', tx);
      }, 'rollback');

      await expect(port.findSettleMark('dropped', null)).resolves.toEqual({
        reason: null,
        markable: true,
      });
      expect(await h.stored()).toEqual([row({ permit_id: 'dropped' })]);
      // Still the first mark's to take.
      await port.markSettled('dropped', LATER(MINUTE), null, null);
      await expect(port.findSettleMark('dropped', null)).resolves.toEqual({
        reason: null,
        markable: true,
      });
      expect(await h.stored()).toEqual([
        row({ permit_id: 'dropped', points_settled_at: LATER(MINUTE) }),
      ]);
    });
  });
}
