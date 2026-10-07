/**
 * Referral bonus eligibility — signup stamp + Confirmed wait (#3101 / D7).
 *
 * MONEY (R0). Who earns is decided by the admin bonus switch on the day the
 * friend creates their account, then locked on that account forever. The live
 * switch never starts or stops payouts for friends already stamped.
 *
 * Confirmed timing follows #3107: the bonus waits until the friend's order is
 * Confirmed (partner has paid GGC). Until #3107 stops folding Involve `paid`
 * into `approved`, the gate accepts the platform's stored approved spellings
 * so this path stays wireable; that worker narrows the predicate to partner-
 * paid only.
 */

import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
} from 'src/common/conversion-status';

/** Absent stamp means OFF — never invent eligibility for a pre-stamp account. */
export function isReferralBonusEligibleStamp(
  stamped: boolean | null | undefined,
): boolean {
  return stamped === true;
}

/**
 * Cut to 2 decimal places (whole satang), never round up.
 *
 * 97.87000000000012 → 97.87; 24.958 → 24.95. Same rule as #3106 / #3127 money
 * rule 1, applied to the friend's cashback before the share and again to the
 * inviter's bonus (#3101).
 */
export function cutMoneyToSatang(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new Error('Money cut requires a finite amount');
  }
  if (amount < 0) {
    throw new Error('Money cut refuses a negative amount');
  }
  return Math.floor(amount * 100 + Number.EPSILON) / 100;
}

/**
 * Whether the friend's order is Confirmed enough for a referral bonus.
 *
 * Coordinates with #3107. Today ingest still folds partner `paid` into
 * `approved`, so both stored spellings mean the platform's settled state.
 * When #3107 splits them, Confirmed = partner-paid only and this helper is
 * the single place that predicate changes.
 */
export function isReferralBonusSourceConfirmed(
  conversionStatus: unknown,
): boolean {
  const canonical = canonicalConversionStatus(conversionStatus);
  return (
    canonical === CANONICAL_APPROVED_CONVERSION_STATUS ||
    // Pre-fold residual rows that still carry the partner's paid spelling.
    String(conversionStatus ?? '')
      .trim()
      .toLowerCase() === 'paid'
  );
}
