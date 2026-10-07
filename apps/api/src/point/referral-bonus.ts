/**
 * Referral bonus payout — pure calculation + identity helpers.
 *
 * MONEY (R0). The referrer earns `referral_bonus_percent`% of a referred
 * friend's Confirmed cashback (#3101 / #3107). The single source of truth for
 * the percentage is the admin Referral programme (with FeeRate fallback) —
 * NOT the dangling `ReferralConfig` schema and NOT the flat 50-point signup
 * grant in `auth.service.updatePoint`. Those two legacy paths are intentionally
 * left untouched here and are tracked for a later reconciliation; this engine
 * is additive and gated OFF by default (admin switch).
 */

import { cutMoney2 } from 'src/withdraw/cut-money';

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
 * Admin programme switch (#3101). OPT-IN: only the literal `true` on the
 * referral-programme singleton means new sign-ups qualify. Default / absent /
 * anything else is OFF. Replaces the retired `REFERRAL_BONUS_ENABLED` env gate
 * so an operator can flip the switch without a deploy; the env var is ignored.
 *
 * This is NOT the payout gate for friends who already signed up — that is the
 * per-account `referral_bonus_eligible` stamp. Turning this off never stops
 * payouts for friends stamped while it was on.
 */
export function isReferralBonusEnabled(
  enabled: boolean | null | undefined,
): boolean {
  return enabled === true;
}

/**
 * Legacy env spelling kept only so boot / scheduler ownership lines can report
 * the retired Railway variable without importing process.env into call sites
 * that must not read it for money decisions.
 *
 * @deprecated #3101 — admin `referral_bonus_enabled` is the switch. Do not
 * gate payouts on this.
 */
export function isReferralBonusEnvEnabledLegacy(
  raw: string | undefined = process.env.REFERRAL_BONUS_ENABLED,
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}

/**
 * The inviter's bonus: their percentage of what the friend actually earned,
 * cut to the satang (#3101 / #3106).
 *
 * Order is load-bearing: cut the friend's cashback to 2 decimals, take the
 * share, cut again. Never round. 24.958 × 15% is cut(24.95) × 15% → cut(3.7425)
 * → 3.74, not a rounded 3.75. Uses {@link cutMoney2} — same money rule as
 * wallet nets.
 *
 * NOT floored to whole baht. It was until 19 September 2026, and that was the
 * only figure in the system rounded that way — the friend's own cashback keeps
 * its satang, so a member can earn ฿0.15 in their own right while their
 * inviter's ฿0.15 share paid nothing and was recorded as a correct
 * settlement. Flooring also shaved up to 99 satang off every larger payment.
 * The owner's call: 15% of whatever the friend earned, whatever the number is.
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
  const cutCashback = cutMoney2(sourceCashback);
  if (cutCashback === 0) return 0;
  return cutMoney2((cutCashback * clampedPercent) / 100);
}

/**
 * Deterministic idempotency key for a referrer bonus, namespaced off the
 * referee's own purchase payout key so the same qualifying conversion can pay
 * the referrer at most once (enforced by the partial-unique index on
 * Point.idempotency_key and the referralpayouts audit collection).
 */
export function referralBonusPayoutKey(sourcePayoutKey: string): string {
  const normalized = String(sourcePayoutKey ?? '').trim();
  if (!normalized) {
    throw new Error('Referral bonus requires a source payout key');
  }
  return `referral:bonus:v1:source:${normalized}`;
}
