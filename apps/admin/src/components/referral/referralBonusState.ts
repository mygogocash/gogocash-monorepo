import type {
  ReferralBonusState,
  ReferralBonusTakenBack,
} from "@/types/adminModules";

/**
 * #3484 S2b: how a referral bonus's state reads on screen. A bonus still waiting
 * for the partner is never called paid, and a voided one is never called pending.
 */
const BONUS_STATE_LABEL: Record<ReferralBonusState, string> = {
  pending: "Waiting for partner",
  paid: "Paid",
  voided: "Voided",
};

/**
 * 18B (#4812, R119): how a paid bonus the clawback took back reads. It stays
 * paid and in every total (founder, R119), so the words say both.
 */
const TAKEN_BACK_LABEL: Record<ReferralBonusTakenBack, string> = {
  open: "Paid, taken back",
  final: "Paid, taken back (final)",
};

/**
 * 18B (#4812, R119): the words for a bonus's state, beside its amount. A paid
 * bonus the clawback took back says so; `takenBack` on any other state is
 * ignored, so a waiting or voided bonus never reads as paid.
 */
export function bonusStateLabelOf(
  state: ReferralBonusState,
  takenBack?: ReferralBonusTakenBack,
): string {
  if (state === "paid" && (takenBack === "open" || takenBack === "final")) {
    return TAKEN_BACK_LABEL[takenBack];
  }
  return BONUS_STATE_LABEL[state];
}
