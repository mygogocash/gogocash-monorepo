import { webReferralPage } from "./webDesignParity";

/*
 * Which referral FAQs a build may show while the ฿20 reward is flagged off.
 *
 * Founder call 2026-08-14 hid the reward pill and the Step-by-Step section; the
 * FAQs stayed. Three of the four answers still presuppose a live reward —
 * "Referral rewards may not apply…", "…rewards may be adjusted or removed…",
 * "Reward amounts … may change" — which quietly re-promises the thing the flag
 * hides. Gated 2026-08-15 on the same flag rather than reworded: the copy is
 * web parity, and rewording English here would also orphan the Thai lookup
 * (tc resolves Thai BY the English text).
 *
 * The parity data in webDesignParity.ts is untouched; this module only decides
 * visibility. "Tracking Disclaimers" stays in every build — it describes
 * attribution, not the reward.
 */
export const REWARD_PRESUPPOSING_FAQ_QUESTIONS: ReadonlyArray<string> = [
  "Exclusions",
  "Refunds, Cancellations, & no-shows",
  "Other terms and conditions",
];

type ReferralFaqItem = (typeof webReferralPage.faq.items)[number];

export function referralFaqItems(
  rewardEnabled: boolean,
): readonly ReferralFaqItem[] {
  if (rewardEnabled) {
    return webReferralPage.faq.items;
  }
  return webReferralPage.faq.items.filter(
    (item) => !REWARD_PRESUPPOSING_FAQ_QUESTIONS.includes(item.question),
  );
}
