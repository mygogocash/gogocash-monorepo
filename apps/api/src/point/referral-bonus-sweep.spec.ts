import {
  planReferralBonusSweep,
  unsettledBonusFilter,
  REFERRAL_DISPATCH_MAX_ATTEMPTS,
} from './referral-bonus-sweep';

const NOW = new Date('2026-09-19T00:00:00.000Z');

describe('planReferralBonusSweep', () => {
  it('given payouts are switched off > then it waits without spending an attempt', () => {
    /*
     * The kill switch and the admin pause both come back as 'disabled'. Treating
     * that as a failure would burn one of the eight attempts every night, so an
     * operator who switches payouts off for a week would come back to find real
     * money marked permanently unpayable. A pause must cost time, never budget.
     */
    const plan = planReferralBonusSweep({
      outcome: 'disabled',
      attempts: 3,
      now: NOW,
    });

    expect(plan.$inc).toBeUndefined();
    expect(plan.$set.referral_bonus_dispatch_status).toBe('pending');
    expect(plan.$set.referral_bonus_dispatch_next_attempt_at).toBeInstanceOf(
      Date,
    );
  });

  it('given the friend has no sign-up stamp yet > then it waits like a hold, without settling or spending an attempt (#3101)', () => {
    /*
     * An account created before the stamp existed is UNKNOWN, not "off". A
     * deploy must never be the moment its owed bonus is written off; the
     * backfill decides it, and the purchase is paid or settled on the next
     * pass after that.
     */
    const plan = planReferralBonusSweep({
      outcome: 'awaiting_stamp',
      attempts: 3,
      now: NOW,
    });

    expect(plan.$inc).toBeUndefined();
    expect(plan.$set.referral_bonus_dispatch_status).toBe('pending');
    expect(plan.$set).not.toHaveProperty('referral_bonus_dispatch_outcome');
    expect(plan.$set).not.toHaveProperty('referral_bonus_dispatch_settled_at');
    expect(plan.$set.referral_bonus_dispatch_next_attempt_at).toBeInstanceOf(
      Date,
    );
  });

  it('given the friend is stamped not eligible > then it settles ineligible (#3101)', () => {
    const plan = planReferralBonusSweep({
      outcome: 'ineligible',
      attempts: 0,
      now: NOW,
    });

    expect(plan.$inc).toBeUndefined();
    expect(plan.$set.referral_bonus_dispatch_status).toBe('settled');
    expect(plan.$set.referral_bonus_dispatch_outcome).toBe('ineligible');
  });

  it('given the bonus resolved > then it settles with the reason', () => {
    const plan = planReferralBonusSweep({
      outcome: 'friend_limit_reached',
      attempts: 1,
      now: NOW,
    });
    expect(plan.$set.referral_bonus_dispatch_status).toBe('settled');
    expect(plan.$set.referral_bonus_dispatch_outcome).toBe(
      'friend_limit_reached',
    );
  });

  it('given the last attempt fails > then it stops rather than retrying forever', () => {
    const plan = planReferralBonusSweep({
      failed: true,
      errorKind: 'MongoServerError',
      attempts: REFERRAL_DISPATCH_MAX_ATTEMPTS - 1,
      now: NOW,
    });
    expect(plan.$set.referral_bonus_dispatch_status).toBe('exhausted');
    expect(plan.$inc).toEqual({ referral_bonus_dispatch_attempts: 1 });
  });
});

describe('unsettledBonusFilter', () => {
  it('only reaches purchases whose cashback is really still credited', () => {
    /*
     * The drain-time source fence. A cashback can be REVERSED between the
     * failure and the retry, and without this a refunded purchase would still
     * grow its inviter a bonus days later. Pinning the completed status alone
     * is not enough: the reversal path is what clears `add_point`, so that is
     * the field that says the money is still there.
     */
    const filter = unsettledBonusFilter(new Date('2026-09-19T00:00:00.000Z'));

    expect(filter).toMatchObject({
      add_point: true,
      legacy_point_reconciliation_status: 'completed',
    });
  });
});
