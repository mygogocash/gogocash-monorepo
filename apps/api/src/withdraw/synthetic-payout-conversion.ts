import mongoose from 'mongoose';
/**
 * Conversions GoGoCash mints to pay somebody, as opposed to conversions a brand
 * sent us because a customer shopped.
 *
 * Both kinds live in the same collection and both add to a wallet, but they
 * behave differently in two ways that matter:
 *
 *  1. **They are not purchases.** A payout must never be fed back through the
 *     purchase pipeline. Left unexcluded, a referral bonus paid to A would look
 *     like a shopping trip by A, credit cashback points for it, and — because A
 *     may have an inviter of their own — mint yet another referral bonus. That
 *     cascade is the reason this predicate exists rather than a second ad-hoc
 *     `offer_name !==` beside each of the existing ones.
 *
 *  2. **They are paid in full.** The system fee and the per-offer Max cap are
 *     GoGoCash's share of a brand's cashback. A payout has already had that
 *     share taken out of it by construction — a referral bonus IS GoGoCash's
 *     fee being handed on — so charging the fee again would take it twice.
 */
export const QUEST_REWARD_OFFER_NAME = 'reward_conversion_quest';
export const REFERRAL_BONUS_OFFER_NAME = 'referral_bonus_conversion';

export const SYNTHETIC_PAYOUT_OFFER_NAMES = [
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
] as const;

/** Mongo fragment: exclude payouts from a purchase-shaped query. */
export const notASyntheticPayoutFilter = {
  quest_synthetic_reward: mongoose.trusted({ $ne: true }),
  offer_name: mongoose.trusted({ $nin: SYNTHETIC_PAYOUT_OFFER_NAMES }),
} as const;

/** True when this row is money GoGoCash paid out, not a purchase. */
export function isSyntheticPayoutConversion(conversion: {
  offer_name?: unknown;
  quest_synthetic_reward?: unknown;
}): boolean {
  if (conversion.quest_synthetic_reward === true) return true;
  const name = String(conversion.offer_name ?? '');
  return (SYNTHETIC_PAYOUT_OFFER_NAMES as readonly string[]).includes(name);
}

/** True when the withdrawal fee and Max cap must NOT be applied to this row. */
export function isFeeExemptConversion(conversion: {
  offer_name?: unknown;
  quest_synthetic_reward?: unknown;
}): boolean {
  return isSyntheticPayoutConversion(conversion);
}
