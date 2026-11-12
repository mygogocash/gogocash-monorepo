import { Platform } from "react-native";

import { membershipDeletionFaqAnswer } from "@mobile/account/storeBillingCopy";
import type { CustomerFaqItem } from "@mobile/components/CustomerFaqAccordion";
import { referralFaqItems } from "@mobile/design/referralFaqVisibility";
import { webMissingOrdersPage, webReferralPage } from "@mobile/design/webDesignParity";

/*
 * Every FAQ in the app, in one list, for the FAQs page (owner call 2026-08-17).
 *
 * The three sets keep rendering on their own pages — Missing Orders, Invite your
 * Friends, GoGoPass. The owner asked for a duplicate rather than a move: an answer is
 * most useful beside the question that prompted it, and pulling it out to a menu would
 * cost the member a trip.
 *
 * What must NOT be duplicated is the text. Every group below points at the objects
 * those pages already render, so a reworded question changes in both places at once —
 * and Thai keeps working, because tc() resolves Thai BY the English string and a
 * second hand-typed copy would fall back to English the day one side was edited.
 *
 * Headings are the three pages' own FAQ titles for the same reason: all three are
 * already in the shared catalog with Thai, so the page introduces no new copy at all.
 */

/**
 * GoGoPass billing answers.
 *
 * Lived as a private `faqItems` inside CustomerMembershipScreen until this page needed
 * them too; moved here rather than copied, so the two lists cannot drift apart.
 */
export const MEMBERSHIP_FAQ_ITEMS: readonly CustomerFaqItem[] = [
  {
    answer:
      "All membership charges are in Thai Baht (THB). The price you see is the price you pay.",
    question: "What currency am I charged in?",
  },
  {
    answer:
      "Use Manage subscription whenever you like. You keep access until the end of the paid period.",
    question: "Can I cancel anytime?",
  },
  {
    answer:
      "Membership benefits start after checkout completes and follow the in-app eligibility rules.",
    question: "When do member benefits start?",
  },
  {
    // iOS never names Google Play (App Review 2.3.10, #5116). Read on use, not
    // at load: some tests set up their Platform mock after this module loads.
    get answer() {
      return membershipDeletionFaqAnswer(Platform.OS);
    },
    question: "Does account deletion cancel my subscription?",
  },
] as const;

/** The GoGoPass group's heading, byte-exact with the one that page renders. */
const MEMBERSHIP_FAQ_HEADING = "Billing & membership FAQ";

export type CustomerFaqGroup = {
  /** Stable section id — rail sub-nav hrefs and the ?section= anchor. */
  readonly id: "cashback" | "referral" | "membership";
  readonly heading: string;
  /**
   * Short rail sub-nav label. Groups 2–3 reuse their (already translated)
   * headings; group 1's heading is a full sentence, so it gets its own
   * catalogued label instead.
   */
  readonly subLabel: string;
  readonly items: readonly CustomerFaqItem[];
};

/**
 * The FAQ groups, in the order the page shows them.
 *
 * This used to take `referralRewardEnabled` and run the same gate the Referral
 * page ran, so a flagged-off build could not re-promise the ฿20 reward here
 * just because the copy had moved to a different page. The reward is gone from
 * the payout engine now, so `referralFaqItems` drops those answers in every
 * build and there is no flag left to pass.
 *
 * `referralRules` (#2586) is `liveReferralRules(questRows)` — the gate the
 * referral points card uses. "v2" swaps in the verified-phone payout answer;
 * omitted, the referral group keeps the v1 answers.
 *
 * `cashBonus` (#3101) is whether the cash bonus may be promised right now; off
 * or omitted, the two answers that describe it are dropped.
 */
export function customerFaqGroups(
  options: {
    cashBonus?: boolean;
    referralLive?: boolean;
    referralRules?: "v2" | null;
    /** The live referral ceiling and window (#2598); shipped defaults when absent. */
    friendPurchaseLimit?: number;
    purchaseWindowDays?: number;
  } = {},
): readonly CustomerFaqGroup[] {
  const { referralLive = true, referralRules = null } = options;
  const groups: CustomerFaqGroup[] = [
    {
      heading: webMissingOrdersPage.faqTitle,
      id: "cashback",
      items: webMissingOrdersPage.faqs,
      subLabel: "Cashback FAQs",
    },
  ];
  if (referralLive) {
    // A market with referral hidden drops the group entirely rather than
    // answering questions about a programme it does not run.
    groups.push({
      heading: webReferralPage.faq.title,
      id: "referral",
      items: referralFaqItems({
        cashBonus: options.cashBonus,
        friendPurchaseLimit: options.friendPurchaseLimit,
        purchaseWindowDays: options.purchaseWindowDays,
        referralRules,
      }),
      subLabel: webReferralPage.faq.title,
    });
  }
  groups.push({
    heading: MEMBERSHIP_FAQ_HEADING,
    id: "membership",
    items: MEMBERSHIP_FAQ_ITEMS,
    subLabel: MEMBERSHIP_FAQ_HEADING,
  });
  return groups;
}
