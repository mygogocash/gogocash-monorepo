import { cutMoneyToMinor } from 'src/withdraw/cut-money';

/**
 * Turns the two raw signals about a member's invited friends into one answer
 * per friend, for the referral invitation list.
 *
 * Kept pure and free of Mongoose so the rules below are testable without a
 * database, the same way `referral-bonus-writer` keeps the payout rules.
 */

/** Per-friend answer for one row of the referral invitation list. */
export interface ReferralFriendSummary {
  /** True once the friend has an approved, non-payout conversion. */
  hasShopped: boolean;
  /** Purchases of theirs that paid the inviter. Drives the row's dots. */
  bonusConversionCount: number;
  /** What those purchases paid the inviter, added up. */
  bonusEarned: number;
}

export interface ReferralPayoutRow {
  refereeId: string;
  bonusAmount: number;
}

/**
 * Money arrives here as floats off conversion documents, and the total is
 * rendered next to a member's balance. Accumulating floats directly drifts —
 * 0.1 + 0.2 is 0.30000000000000004 — so every amount is converted to minor
 * units, summed as integers, and converted back once at the end.
 *
 * #3106: each amount is cut to whole satang, never rounded (`cutMoneyToMinor`
 * also counts a non-finite amount as 0).
 */
function toMinorUnits(amount: number): number {
  return cutMoneyToMinor(amount);
}

export function summariseReferralFriends(input: {
  /**
   * Friends with at least one APPROVED, non-payout conversion. A friend's own
   * referral bonus and quest prize are conversions on their account but are not
   * shopping, so the caller must exclude them before handing the ids over.
   */
  approvedPurchaserIds: readonly string[];
  /** One row per purchase of theirs that actually paid the inviter. */
  payouts: readonly ReferralPayoutRow[];
}): ReadonlyMap<string, ReferralFriendSummary> {
  const summaries = new Map<
    string,
    { hasShopped: boolean; bonusConversionCount: number; minorUnits: number }
  >();

  const ensure = (friendId: string) => {
    let row = summaries.get(friendId);
    if (!row) {
      row = { hasShopped: false, bonusConversionCount: 0, minorUnits: 0 };
      summaries.set(friendId, row);
    }
    return row;
  };

  for (const friendId of input.approvedPurchaserIds) {
    if (friendId) ensure(friendId).hasShopped = true;
  }

  for (const payout of input.payouts) {
    if (!payout.refereeId) continue;
    const row = ensure(payout.refereeId);
    /*
     * A paid bonus is proof of an approved purchase — the money is released
     * only after approval. So a payout marks the friend as shopped even when
     * the conversion query missed them, which it can for a legacy row whose
     * indexed `user_id` was never backfilled from `aff_sub1`.
     */
    row.hasShopped = true;
    row.bonusConversionCount += 1;
    row.minorUnits += toMinorUnits(payout.bonusAmount);
  }

  const result = new Map<string, ReferralFriendSummary>();
  for (const [friendId, row] of summaries) {
    result.set(friendId, {
      hasShopped: row.hasShopped,
      bonusConversionCount: row.bonusConversionCount,
      bonusEarned: row.minorUnits / 100,
    });
  }
  return result;
}
