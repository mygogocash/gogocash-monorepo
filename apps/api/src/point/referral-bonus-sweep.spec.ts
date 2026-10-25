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

/**
 * Evaluates `unsettledBonusFilter` against one row, for exactly the operators
 * it sends. Anything else throws, so a changed filter fails loudly instead of
 * matching by chance.
 */
function sweepFilterMatches(
  filter: Record<string, unknown>,
  row: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Record<string, unknown>[]).every((clause) =>
        sweepFilterMatches(clause, row),
      );
    }
    if (key === '$or') {
      return (condition as Record<string, unknown>[]).some((clause) =>
        sweepFilterMatches(clause, row),
      );
    }
    const value = row[key];
    if (condition === null || typeof condition !== 'object') {
      return value === condition;
    }
    return Object.entries(condition as Record<string, unknown>).every(
      ([operator, operand]) => {
        switch (operator) {
          case '$in':
            return (operand as unknown[]).includes(value);
          case '$nin':
            return !(operand as unknown[]).includes(value);
          case '$exists':
            return (value !== undefined) === operand;
          case '$lt':
            return (
              value !== undefined && (value as number) < (operand as number)
            );
          case '$lte':
            return (
              value !== undefined &&
              (value as Date).getTime() <= (operand as Date).getTime()
            );
          default:
            throw new Error(`sweepFilterMatches: unsupported ${operator}`);
        }
      },
    );
  });
}

describe('unsettledBonusFilter', () => {
  /** A completed purchase that still owes its inviter and is due a retry. */
  const owed = (overrides: Record<string, unknown> = {}) => ({
    _id: 'owed-conversion-id',
    conversion_status: 'approved',
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    referral_bonus_dispatch_status: 'failed',
    referral_bonus_dispatch_attempts: 2,
    referral_bonus_dispatch_next_attempt_at: new Date(NOW.getTime() - 60_000),
    payout: 100,
    ...overrides,
  });

  it('given an owed purchase whose cashback is still approved > then the sweep picks it up', () => {
    // The positive control: without it the reversal case below could pass
    // because nothing matches at all.
    expect(sweepFilterMatches(unsettledBonusFilter(NOW), owed())).toBe(true);
    // A legacy `paid` row is approved cashback too (approvedConversionStatusMongoMatch).
    expect(
      sweepFilterMatches(
        unsettledBonusFilter(NOW),
        owed({ conversion_status: 'paid' }),
      ),
    ).toBe(true);
  });

  it.each(['rejected', 'reversed', 'cancelled', 'declined', 'pending'])(
    'given an owed purchase whose cashback is now %s > then the sweep never pays its inviter',
    (status) => {
      /*
       * The partner re-read keeps re-reading Confirmed rows and passes an
       * approved -> rejected change on to ingest, which rewrites only
       * conversion_status. add_point and the completed mark stay as they were,
       * so the status itself is the fence.
       */
      expect(
        sweepFilterMatches(
          unsettledBonusFilter(NOW),
          owed({ conversion_status: status }),
        ),
      ).toBe(false);
    },
  );

  it('only reaches purchases whose cashback is really still credited', () => {
    /*
     * The drain-time fences besides the source status (tested above). Neither
     * catches a reversal on its own in production: nothing clears `add_point`,
     * and the completed mark changes only through a reversal writer nothing
     * calls yet.
     */
    const filter = unsettledBonusFilter(new Date('2026-09-19T00:00:00.000Z'));

    expect(filter).toMatchObject({
      add_point: true,
      legacy_point_reconciliation_status: 'completed',
    });
  });
});
