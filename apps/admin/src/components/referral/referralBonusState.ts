import type { ReferralBonusState } from "@/types/adminModules";

/**
 * #3484 S2b: how a referral bonus's state reads on screen. A bonus still waiting
 * for the partner is never called paid, and a voided one is never called pending.
 */
export const BONUS_STATE_LABEL: Record<ReferralBonusState, string> = {
  pending: "Waiting for partner",
  paid: "Paid",
  voided: "Voided",
};
