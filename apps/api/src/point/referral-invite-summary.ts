import { cutMoneyToMinor } from 'src/withdraw/cut-money';
import type {
  ReferralBonusState,
  ReferralBonusTakenBack,
} from './referral-bonus-state';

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
  /**
   * Bonuses that hold one of the friend's slots: all but a voided one or a final
   * take-back (18B, #4812). Drives the row's dots.
   */
  bonusConversionCount: number;
  /** What those purchases paid the inviter, added up. Paid bonuses only. */
  bonusEarned: number;
  /** 18B (#4812): paid bonuses the clawback took back; still in `bonusEarned`. */
  bonusTakenBackCount: number;
  /** What the friend's bonuses still waiting for the partner come to (#3484 S2b). */
  bonusPending: number;
  /** How many of the friend's purchases are still waiting for the partner (#3484 S2b). */
  bonusPendingCount: number;
}

export interface ReferralPayoutRow {
  refereeId: string;
  bonusAmount: number;
  /** The state the payout's bonus reads as (#3484 S2b). */
  state: ReferralBonusState;
  /** 18B (#4812): set on a paid bonus the clawback took back. */
  takenBack?: ReferralBonusTakenBack;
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
  /** One row per purchase of theirs that has a referral bonus, with its state. */
  payouts: readonly ReferralPayoutRow[];
}): ReadonlyMap<string, ReferralFriendSummary> {
  const summaries = new Map<
    string,
    {
      hasShopped: boolean;
      bonusConversionCount: number;
      minorUnits: number;
      pendingCount: number;
      pendingMinorUnits: number;
      takenBackCount: number;
    }
  >();

  const ensure = (friendId: string) => {
    let row = summaries.get(friendId);
    if (!row) {
      row = {
        hasShopped: false,
        bonusConversionCount: 0,
        minorUnits: 0,
        pendingCount: 0,
        pendingMinorUnits: 0,
        takenBackCount: 0,
      };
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
     * A paid or waiting bonus was minted on an approved purchase, so it marks the
     * friend as shopped even when the conversion query missed them, which it can for
     * a legacy row whose indexed `user_id` was never backfilled from `aff_sub1`. A
     * voided bonus is proof of a rejected purchase, so it does not (#3484 S2b L2).
     */
    // A friend whose paid bonus was taken back for good still reads as
    // shopped: the bonus stays paid and gross, and the row says "Taken back"
    // (18B, R119).
    if (payout.state !== 'voided') row.hasShopped = true;
    // #3484 S2b: a dot is one of the friend's slots. A waiting bonus holds its slot,
    // and only a voided one frees it. Money is paid bonuses only.
    // 18B (#4812, R119): a final take-back frees its dot, as the clawback freed
    // the slot; an open one keeps it while it can still be given back.
    if (payout.state !== 'voided' && payout.takenBack !== 'final')
      row.bonusConversionCount += 1;
    if (payout.state === 'paid') {
      // Earned stays gross: a taken-back bonus still counts (R119).
      row.minorUnits += toMinorUnits(payout.bonusAmount);
      if (payout.takenBack) row.takenBackCount += 1;
    } else if (payout.state === 'pending') {
      row.pendingCount += 1;
      row.pendingMinorUnits += toMinorUnits(payout.bonusAmount);
    }
  }

  const result = new Map<string, ReferralFriendSummary>();
  for (const [friendId, row] of summaries) {
    result.set(friendId, {
      hasShopped: row.hasShopped,
      bonusConversionCount: row.bonusConversionCount,
      bonusEarned: row.minorUnits / 100,
      bonusTakenBackCount: row.takenBackCount,
      bonusPending: row.pendingMinorUnits / 100,
      bonusPendingCount: row.pendingCount,
    });
  }
  return result;
}
