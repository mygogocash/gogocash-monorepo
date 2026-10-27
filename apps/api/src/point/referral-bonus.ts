/**
 * Referral bonus payout — pure calculation + identity helpers.
 *
 * MONEY (R0). The referrer earns `referral_bonus_percent`% of a referred
 * friend's *approved* cashback. The single source of truth for the percentage
 * is `FeeRate.referral_bonus_percent` (the withdraw fee singleton edited by the
 * superadmin Fee Structure screen) — NOT the dangling `ReferralConfig` schema
 * and NOT the flat 50-point signup grant in `auth.service.updatePoint`. Those
 * two legacy paths are intentionally left untouched here and are tracked for a
 * later reconciliation; this engine is additive and gated OFF by default.
 *
 * Who earns is decided per friend (#3101): the admin Referral bonus switch is
 * copied onto each account at sign-up as `User.referral_bonus_eligible`, and
 * the payout hook reads that copy. The `REFERRAL_BONUS_ENABLED` environment
 * variable that used to gate this engine is retired and read nowhere.
 */

import { cutMoney2, cutMoneyToMinor } from 'src/withdraw/cut-money';

/** Ledger `action` for referrer bonus Point rows (distinct from 'referral'). */
export const REFERRAL_BONUS_ACTION = 'referral_bonus';

/**
 * Default percentage when the FeeRate singleton has no explicit value yet.
 * Mirrors the FeeRate.referral_bonus_percent schema default so a fresh DB and
 * the customer copy agree before an admin ever touches the Fee screen.
 */
/*
 * A share of the friend's CASHBACK, not of the brand's raw payout — the base
 * changed on 2026-09-10 so the promise could be worded honestly, and the rate
 * moved with it. 15% of a 70% net is 10.5% of raw, against the 10% it replaces.
 *
 * This is only the fallback for a fresh database. A live environment keeps
 * whatever `FeeRate.referral_bonus_percent` already holds, so an operator has
 * to set 15 there — otherwise a stored 10 now means 10% of the NET, which pays
 * LESS than before the change.
 */
export const REFERRAL_BONUS_DEFAULT_PERCENT = 15;

/**
 * The inviter's share in whole satang, cut (#3106): cut the friend's cashback
 * to 2 decimals — the line the friend is paid — take the percentage, and cut
 * again. Never round. 24.958 x 15% is cut(24.95) x 15% = cut(3.7425) = 3.74,
 * not a rounded 3.75.
 *
 * The one arithmetic for both the payment (`calculateReferralBonusPoints`)
 * and the unpaid-bonus report (`bonusOwedSatang`), so the two can never
 * disagree about what a purchase owes. `percent` must already be clamped.
 */
export function referralBonusSatang(
  netCashback: number,
  percent: number,
): number {
  return cutMoneyToMinor((cutMoney2(netCashback) * percent) / 100);
}

/**
 * The inviter's bonus: their percentage of what the friend actually earned,
 * cut to the satang (#3106; `referralBonusSatang`).
 *
 * NOT floored to whole baht. It was until 19 September 2026, and that was the
 * only figure in the system rounded that way — the friend's own cashback keeps
 * its satang, so a member can earn ฿0.15 in their own right while their
 * inviter's ฿0.15 share paid nothing and was recorded as a correct
 * settlement. Flooring also shaved up to 99 satang off every larger payment.
 * The owner's call: 15% of whatever the friend earned, whatever the number is.
 *
 * The cut runs in whole satang behind the shared float guard, which keeps the
 * result off binary-fraction dust like 0.6000000000000001, and it is the same
 * arithmetic the unpaid-bonus report uses, so the two can never disagree about
 * what a purchase owes.
 *
 * - percent is clamped to [0, 100]; a negative percent yields 0 (never a
 *   clawback) and >100 is capped so the bonus can never exceed the source.
 * - sourceCashback must be a finite, non-negative number. A negative/NaN source
 *   (e.g. a reversed conversion) throws — the caller must never reach here for a
 *   reversal, and failing closed is safer than paying garbage.
 */
export function calculateReferralBonusPoints(
  sourceCashback: number,
  percent: number,
): number {
  if (!Number.isFinite(sourceCashback) || sourceCashback < 0) {
    throw new Error(
      'Referral bonus source cashback must be a non-negative number',
    );
  }
  if (!Number.isFinite(percent)) {
    throw new Error('Referral bonus percent must be a finite number');
  }
  const clampedPercent = Math.min(100, Math.max(0, percent));
  if (clampedPercent === 0 || sourceCashback === 0) return 0;
  return referralBonusSatang(sourceCashback, clampedPercent) / 100;
}

/**
 * Deterministic idempotency key for a referrer bonus, namespaced off the
 * referee's own purchase payout key so the same qualifying conversion can pay
 * the referrer at most once (enforced by the partial-unique index on
 * Point.idempotency_key and the referralpayouts audit collection).
 */
const REFERRAL_BONUS_KEY_PREFIX = 'referral:bonus:v1:source:';

export function referralBonusPayoutKey(sourcePayoutKey: string): string {
  const normalized = String(sourcePayoutKey ?? '').trim();
  if (!normalized) {
    throw new Error('Referral bonus requires a source payout key');
  }
  return `${REFERRAL_BONUS_KEY_PREFIX}${normalized}`;
}

/**
 * The friend's purchase payout key a bonus key was derived from, or null when
 * the key is not a bonus key. The inverse of `referralBonusPayoutKey` (#3484 S2a).
 */
export function referralBonusSourcePayoutKey(bonusKey: string): string | null {
  if (!bonusKey.startsWith(REFERRAL_BONUS_KEY_PREFIX)) return null;
  const sourceKey = bonusKey.slice(REFERRAL_BONUS_KEY_PREFIX.length);
  return sourceKey === '' ? null : sourceKey;
}
