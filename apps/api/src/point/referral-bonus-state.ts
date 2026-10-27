import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';

/**
 * #3484 S2b: the state a referral bonus payout reads as, for the admin ledgers,
 * the receipt and the app's referral list.
 *
 * The BONUS ROW is the decision: `pending` waits for the partner, `approved` is
 * paid (promoted, or minted before the cut-over), and `rejected` is voided. The
 * payout row only carries the void stamp, and it decides the state only when no
 * bonus row shares its key. A payout with no bonus row cannot be a pending
 * bonus, because a payout row is written after its bonus row.
 */

export type ReferralBonusState = 'pending' | 'paid' | 'voided';

export interface ReferralBonusStateInput {
  /** The bonus conversion row that shares the payout's key, or null when none exists. */
  bonus:
    | { conversion_status?: unknown; referral_bonus_settled_at?: unknown }
    | null
    | undefined;
  /** The payout row. Only its void stamp and its mint time are read here. */
  payout: { voided_at?: unknown; createdAt?: unknown };
}

function validDate(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

export function referralBonusStateOf(
  input: ReferralBonusStateInput,
): ReferralBonusState {
  const { bonus, payout } = input;
  if (!bonus) return payout.voided_at ? 'voided' : 'paid';
  if (isRejectedConversionStatus(bonus.conversion_status)) return 'voided';
  if (
    canonicalConversionStatus(bonus.conversion_status) ===
    CANONICAL_APPROVED_CONVERSION_STATUS
  ) {
    return 'paid';
  }
  // Anything else is not yet settled, so it is never read as paid.
  return 'pending';
}

/**
 * When a paid bonus was paid: its settlement, for a bonus promoted after the
 * cut-over, or its mint, for one minted approved before it. Null unless paid.
 */
export function referralBonusPaidAt(
  input: ReferralBonusStateInput,
): Date | null {
  if (referralBonusStateOf(input) !== 'paid') return null;
  return (
    validDate(input.bonus?.referral_bonus_settled_at) ??
    validDate(input.payout.createdAt)
  );
}

/**
 * The Mongo twin of "paid", for a payout joined to its bonus row as `bonus` by a
 * `$lookup` on `idempotency_key` = `referral_bonus_payout_key`. The bonus rows
 * this code writes are lower-case, so an exact match agrees with the rule above.
 */
export const REFERRAL_BONUS_PAID_MATCH = {
  $or: [
    { bonus: { $size: 0 }, voided_at: null },
    {
      'bonus.conversion_status': {
        $in: [CANONICAL_APPROVED_CONVERSION_STATUS, 'paid'],
      },
    },
  ],
};
