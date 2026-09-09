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
    answer:
      "No. Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel the subscription first.",
    question: "Does account deletion cancel my subscription?",
  },
] as const;

/** The GoGoPass group's heading, byte-exact with the one that page renders. */
const MEMBERSHIP_FAQ_HEADING = "Billing & membership FAQ";

export type CustomerFaqGroup = {
  readonly heading: string;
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
 */
export function customerFaqGroups(
  options: { referralLive?: boolean } = {},
): readonly CustomerFaqGroup[] {
  const { referralLive = true } = options;
  return [
    { heading: webMissingOrdersPage.faqTitle, items: webMissingOrdersPage.faqs },
    // A market with referral hidden drops the group entirely rather than
    // answering questions about a programme it does not run.
    ...(referralLive
      ? [
          {
            heading: webReferralPage.faq.title,
            items: referralFaqItems(),
          },
        ]
      : []),
    { heading: MEMBERSHIP_FAQ_HEADING, items: MEMBERSHIP_FAQ_ITEMS },
  ];
}
