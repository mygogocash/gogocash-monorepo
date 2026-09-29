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
/**
 * Names web subscription billing. The iOS and Android paywall must not point at
 * another way to pay (brief section 4: TH is IAP / Play Billing only, no
 * steering), so {@link membershipFaqItemsForPlatform} leaves it out there. The
 * account deletion screen keeps its own warning on every platform.
 */
const ACCOUNT_DELETION_BILLING_FAQ: CustomerFaqItem = {
  answer:
    "No. Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel the subscription first.",
  question: "Does account deletion cancel my subscription?",
};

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
  ACCOUNT_DELETION_BILLING_FAQ,
] as const;

/**
 * The GoGoPass FAQ for the paywall on this platform (`Platform.OS`): the web
 * gets every answer; iOS and Android drop the one that names web billing.
 */
export function membershipFaqItemsForPlatform(os: string): readonly CustomerFaqItem[] {
  return os === "ios" || os === "android"
    ? MEMBERSHIP_FAQ_ITEMS.filter((item) => item !== ACCOUNT_DELETION_BILLING_FAQ)
    : MEMBERSHIP_FAQ_ITEMS;
}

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
 * `os` (`Platform.OS`) picks the GoGoPass answers the same way the paywall
 * does ({@link membershipFaqItemsForPlatform}): iOS and Android never name web
 * subscription billing (no steering). Omitted, the list is the web one; only
 * callers that read headings and ids, never the answers, may omit it.
 *
 * `referralRules` (#2586) is `liveReferralRules(questRows)` — the gate the
 * referral points card uses. "v2" swaps in the verified-phone payout answer;
 * omitted, the referral group keeps the v1 answers.
 */
export function customerFaqGroups(
  options: {
    os?: string;
    referralLive?: boolean;
    referralRules?: "v2" | null;
  } = {},
): readonly CustomerFaqGroup[] {
  const { os = "web", referralLive = true, referralRules = null } = options;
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
      items: referralFaqItems({ referralRules }),
      subLabel: webReferralPage.faq.title,
    });
  }
  groups.push({
    heading: MEMBERSHIP_FAQ_HEADING,
    id: "membership",
    items: membershipFaqItemsForPlatform(os),
    subLabel: MEMBERSHIP_FAQ_HEADING,
  });
  return groups;
}
