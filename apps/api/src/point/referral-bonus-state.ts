import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';

/**
 * #3484 S2b: the state a referral bonus payout reads as, for the admin ledgers,
 * the receipt, the insights and the app's referral list.
 *
 * The BONUS ROW is the decision: `pending` waits for the partner, `approved` is
 * paid (promoted, or minted before the cut-over), and `rejected` is voided. The
 * payout row decides the state only when no bonus row shares its key, and then only
 * for a payout minted before the cut-over (L1): a payout is written after its bonus
 * row, so a later one with no row is damaged data and waits.
 */

export type ReferralBonusState = 'pending' | 'paid' | 'voided';

export interface ReferralBonusStateInput {
  /** The bonus conversion row that shares the payout's key, or null when none exists. */
  bonus:
    | {
        conversion_status?: unknown;
        referral_bonus_settled_at?: unknown;
        /** 18B (#4812): the clawback's markers, read for display only. */
        referral_bonus_reversal_open_at?: unknown;
        referral_bonus_reversal_final_at?: unknown;
      }
    | null
    | undefined;
  /** The payout row. Only its void stamp and its mint time are read here. */
  payout: { voided_at?: unknown; createdAt?: unknown };
}

function validDate(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

/**
 * #3484 S2b: the partner-paid cut-over, a fixed instant: 28 Oct 2026 00:00
 * Asia/Bangkok. A bonus minted at or after it is written pending, and the state rule
 * below reads a payout with no bonus row the same way.
 */
export const REFERRAL_BONUS_PARTNER_PAID_FROM = new Date(
  '2026-10-28T00:00:00+07:00',
);

export function referralBonusStateOf(
  input: ReferralBonusStateInput,
): ReferralBonusState {
  const { bonus, payout } = input;
  if (!bonus) {
    if (payout.voided_at) return 'voided';
    // A payout is written after its bonus row, so a payout minted after the cut-over
    // with no row is damaged data. It waits, and it never reads as paid (L1).
    const minted = validDate(payout.createdAt);
    return minted !== null &&
      minted.getTime() < REFERRAL_BONUS_PARTNER_PAID_FROM.getTime()
      ? 'paid'
      : 'pending';
  }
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
 * 18B (#4812) slice 3b: a paid bonus the clawback took back, for display beside
 * its amount. `final` once its friend's order ended rejected (it is never given
 * back and its slot is freed), `open` while it can still be given back;
 * undefined for a bonus that is not paid or not taken back. Display only: the
 * state stays `paid` and every total stays gross (founder, R119).
 */
export type ReferralBonusTakenBack = 'open' | 'final';
export function referralBonusTakenBackOf(
  input: ReferralBonusStateInput,
): ReferralBonusTakenBack | undefined {
  if (referralBonusStateOf(input) !== 'paid') return undefined;
  if (validDate(input.bonus?.referral_bonus_reversal_final_at)) return 'final';
  if (validDate(input.bonus?.referral_bonus_reversal_open_at)) return 'open';
  return undefined;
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
