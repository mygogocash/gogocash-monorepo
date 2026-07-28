/**
 * #1060 Phase 5 — sybil gate for the flat 50-point referral bonus.
 *
 * MiniPay SIWE is live on main, which means a wallet signature can mint a
 * valid session with NO phone verification behind it. The 50-point base
 * referral row is therefore no longer safe to fire from signup alone — a
 * MiniPay-only referee could drain the referral budget from a wallet farm.
 *
 * The rule this module encodes: the REFEREE must hold a Firebase-verified
 * phone (`verified_phone_e164`, canonical E.164 string) before the referrer
 * is credited. Nothing else in the referral pipeline changes — quest bonuses,
 * conversion nets, and postbacks stay wired the way they were.
 *
 * This is a pure predicate so every award site (registration transaction,
 * legacy signup, reconciliation outbox, and Telegram `updatePoint`) can
 * agree on the same check without importing service-layer state.
 */
export interface ReferralBonusEligibilityUser {
  verified_phone_e164?: string | null;
}

/**
 * Returns true when the referee is eligible to trigger the flat 50-point
 * referral bonus. Fails closed for `undefined`, `null`, and empty strings —
 * these all mean "no verified phone claim is on file".
 */
export function refereeQualifiesForReferralBonus(
  referee: ReferralBonusEligibilityUser | null | undefined,
): boolean {
  if (!referee) return false;
  const phone = referee.verified_phone_e164;
  if (typeof phone !== 'string') return false;
  return phone.trim().length > 0;
}
