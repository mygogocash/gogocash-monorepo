import { webReferralPage } from "./webDesignParity";

/*
 * Which referral FAQs the screen shows.
 *
 * This used to be a flag: the founder hid the ฿20 reward on 2026-08-14 and
 * three of the four answers still presupposed it — "Referral rewards may not
 * apply…", "…rewards may be adjusted or removed…", "Reward amounts … may
 * change" — so they were gated on the same flag rather than reworded.
 *
 * The flag is now moot. The ฿20 bonus was removed from the payout engine
 * outright, so those three answers do not describe a reward that exists in any
 * build, and there is no longer a state in which showing them would be correct.
 * They are dropped unconditionally, and the function takes no argument.
 *
 * Two answers took their place in the parity data — when the money arrives, and
 * how long a friend has to shop — because those are the questions the rules we
 * actually run now provoke. "Tracking Disclaimers" stays in every build: it
 * describes attribution, not the reward.
 */
export const REWARD_PRESUPPOSING_FAQ_QUESTIONS: ReadonlyArray<string> = [
  "Exclusions",
  "Refunds, Cancellations, & no-shows",
  "Other terms and conditions",
];

type ReferralFaqItem = (typeof webReferralPage.faq.items)[number];

export function referralFaqItems(): readonly ReferralFaqItem[] {
  return webReferralPage.faq.items.filter(
    (item) => !REWARD_PRESUPPOSING_FAQ_QUESTIONS.includes(item.question),
  );
}
