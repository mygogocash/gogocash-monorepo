import type { CopyValues } from "@mobile/i18n/messages";
import { REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT, REFERRAL_PURCHASE_WINDOW_DAYS } from "@mobile/referral/referralRewardCards";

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

type ReferralFaqItem = {
  readonly question: string;
  readonly answer: string;
  readonly values?: CopyValues;
};

/**
 * The answer that quotes the purchase ceiling and the friend's window (#2598).
 * Both are admin settings, so the answer is a template and the numbers are
 * filled in after the catalogue lookup, from the same read the reward card uses.
 */
export const REFERRAL_FRIEND_WINDOW_QUESTION = "How long does my friend have to shop?";

/** The one answer whose facts change under the approved rules (#2586). */
export const REFERRAL_V2_WHEN_PAID_QUESTION = "When do I get paid?";

/**
 * The answers that describe the inviter's cash bonus (#3101). Both shapes of
 * "When do I get paid?" open with it, and the window answer says it pays on the
 * friend's first {limit} purchases, so neither may show while the admin switch
 * is off. They are dropped rather than reworded, the way the screen already
 * drops the cash card: the points card carries the quest-point facts.
 */
const CASH_BONUS_FAQ_QUESTIONS: ReadonlyArray<string> = [
  REFERRAL_V2_WHEN_PAID_QUESTION,
  REFERRAL_FRIEND_WINDOW_QUESTION,
];

/**
 * `referralRules` is what `liveReferralRules` reads off the quest rows — the
 * gate the points card already uses. Under "v2" the join half waits for a
 * verified phone, so "When do I get paid?" gets the v2 answer; anything else
 * keeps the v1 answer. Optional, so callers without quest rows get v1.
 *
 * `cashBonus` is whether the cash bonus may be promised right now
 * (`referralCashBonusPercent` is not null). Left out, it is off: a caller that
 * does not know promises nothing.
 */
export function referralFaqItems(
  options: {
    cashBonus?: boolean;
    referralRules?: "v2" | null;
    /** The live purchase ceiling; the shipped default when absent. */
    friendPurchaseLimit?: number;
    /** The live window for a newly referred friend; the shipped default when absent. */
    purchaseWindowDays?: number;
  } = {},
): readonly ReferralFaqItem[] {
  const v2 = options.referralRules === "v2";
  const cashBonus = options.cashBonus === true;
  const values = {
    days: options.purchaseWindowDays ?? REFERRAL_PURCHASE_WINDOW_DAYS,
    limit: options.friendPurchaseLimit ?? REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT,
  };
  return webReferralPage.faq.items
    .filter(
      (item) =>
        !REWARD_PRESUPPOSING_FAQ_QUESTIONS.includes(item.question) &&
        (cashBonus || !CASH_BONUS_FAQ_QUESTIONS.includes(item.question)),
    )
    .map((item) => {
      if (v2 && item.question === REFERRAL_V2_WHEN_PAID_QUESTION) {
        return {
          question: item.question,
          answer: webReferralPage.faq.whenPaidAnswerV2,
        };
      }
      if (item.question === REFERRAL_FRIEND_WINDOW_QUESTION) {
        return { ...item, values };
      }
      return item;
    });
}
