import { webCreditScorePage } from "@mobile/design/webDesignParity";
import {
  RATING_AT_TOP_TIER_TEMPLATE,
  RATING_BOOST_TEMPLATE,
  RATING_POINTS_TO_NEXT_TEMPLATE,
  RATING_PROGRESS_LABEL_TEMPLATE,
  RATING_SPEND_SUB_TEMPLATE,
  RATING_TOP_TIER_MEMBER_TEMPLATE,
  RATING_TXN_SUB_TEMPLATE,
  RATING_UNLOCK_AT_TEMPLATE,
} from "@mobile/rating/ratingCopy";
import { splitTierBenefits } from "@mobile/rating/ratingBenefits";
import type { UserRatingResponse, UserRatingTier } from "@mobile/rating/types";

/**
 * Demo ladder for the design-parity / unauthenticated path, mirroring the API
 * seed in apps/api/src/admin/credit-scores/credit-scores.service.ts. Keys are
 * cumulative per tier, exactly as the API stores them.
 *
 * Kept here rather than in webDesignParity because it is a mirror of an API
 * fixture, not a web design token — and because i18n-screen-copy-coverage spreads
 * over webCreditScorePage's benefit arrays, which these keys are not.
 */
const DEMO_TIERS: readonly UserRatingTier[] = [
  {
    name: "Bronze",
    min_score: 0,
    max_score: 200,
    color: "#CD7F32",
    benefit_keys: ["cashback_every_purchase", "standard_payout", "all_quests"],
  },
  {
    name: "Silver",
    min_score: 201,
    max_score: 500,
    color: "#C0C0C0",
    benefit_keys: [
      "cashback_every_purchase",
      "standard_payout",
      "all_quests",
      "priority_support",
      "exclusive_quests",
    ],
  },
  {
    name: "Gold",
    min_score: 501,
    max_score: 800,
    color: "#FFD700",
    benefit_keys: [
      "cashback_every_purchase",
      "standard_payout",
      "all_quests",
      "priority_support",
      "exclusive_quests",
      "exclusive_offers",
    ],
  },
  {
    name: "Platinum",
    min_score: 801,
    max_score: 1000,
    color: "#E5E4E2",
    benefit_keys: [
      "cashback_every_purchase",
      "standard_payout",
      "all_quests",
      "priority_support",
      "exclusive_quests",
      "exclusive_offers",
      "vip_support",
      "early_access",
    ],
  },
];

/**
 * Where a to-do row's CTA sends the member.
 *
 * #1426 — this is a closed union on purpose. expo-router typed routes are OFF
 * for this app (no `experiments.typedRoutes` in app.config.js, no
 * `.expo/types`), so `href` is otherwise just `string` and a wrong or
 * misspelled path passes `npm run check` in silence. This union is the only
 * compile-time guard on these destinations. Every member is a real file:
 * apps/app/app/profile/info.tsx, apps/app/app/profile/verify-phone.tsx,
 * apps/app/app/brand.tsx.
 */
export type RatingRowHref = "/profile/info" | "/profile/verify-phone" | "/brand";

/**
 * #1426 — the string-bearing fields below hold TRANSLATABLE TEMPLATES, not
 * finished sentences, and the numbers travel alongside them. Composing the
 * sentence here would bake the live figures into the string, and `translateCopy`
 * looks copy up by the whole English sentence, so a composed sentence can never
 * resolve to Thai. See ratingCopy.ts for the full explanation.
 *
 * The screen is responsible for `tc(template)` then `fill*(…)`.
 */
export type RatingViewModel = {
  score: number;
  maxScore: number;
  heroProgressPercent: number;
  tier: string;
  /** null at the top of the ladder. */
  nextTier: string | null;
  pointsToNext: number;
  /** Template: `{points}`/`{tier}`, or the at-top-tier variant. */
  pointsToNextTier: string;
  progressTitle: string;
  /** Template: `{current}`/`{max}`. */
  progressLabel: string;
  /** Template: `{points}`/`{tier}`, or the top-tier-member variant. */
  boostTitle: string;
  completeRows: Array<{ label: string; pointsValue: number }>;
  todoRows: Array<{
    label: string;
    /** Template: `{amount}` or `{count}`. Absent for rows with no sub-label. */
    subLabelTemplate?: string;
    subLabelValue?: number;
    pointsValue: number;
    cta: string;
    href: RatingRowHref;
  }>;
  /** Template: `{tier}`, or the static fallback at the top of the ladder. */
  lockedBenefitsLabel: string;
  streakSubtitle: string;
  /**
   * #1426 — the ladder, straight from the API. Empty when the API predates the
   * tiers field, in which case the screen renders no ladder rather than guessing.
   */
  tiers: readonly UserRatingTier[];
  /** ENGLISH benefit copy resolved from the current tier's keys; screen translates. */
  activeBenefits: string[];
  /** ENGLISH copy for every benefit on a HIGHER tier than the member's. */
  lockedBenefits: string[];
};

/**
 * To-do row label → CTA destination.
 *
 * CAUTION: these keys are byte-exact copies of the labels pushed below.
 * "Monthly spend ≥ ฿3,000" carries U+2265 (≥) and U+0E3F (฿); a lookalike
 * character would silently fall through to the default, which is the class of
 * bug #1426 fixed. Keep this the ONLY place a rating row label is compared.
 *
 * "Email verified" has no truthful destination: there is no email-verification
 * route anywhere in apps/app/app, and `email_verified` is never flipped true by
 * any member-facing flow. /profile/info is the least-bad landing until that
 * screen exists.
 */
const TODO_HREF_BY_LABEL: Readonly<Record<string, RatingRowHref>> = {
  "Email verified": "/profile/info",
  "Phone verified": "/profile/verify-phone",
  "Monthly spend ≥ ฿3,000": "/brand",
  "10+ transactions": "/brand",
  "Profile complete": "/profile/info",
};

/** Default to the profile page — never the home tab, which was the #1426 bug. */
export function todoHrefForLabel(label: string): RatingRowHref {
  return TODO_HREF_BY_LABEL[label] ?? "/profile/info";
}

/** Sub-label template for the two rows that carry live figures. */
const SUB_LABEL_TEMPLATE_BY_LABEL: Readonly<Record<string, string>> = {
  "Monthly spend ≥ ฿3,000": RATING_SPEND_SUB_TEMPLATE,
  "10+ transactions": RATING_TXN_SUB_TEMPLATE,
};

const POINTS_EMAIL = 20;
const POINTS_PHONE = 20;
const POINTS_SPEND = 40;
const POINTS_TXNS = 20;
const POINTS_PROFILE = 20;

/** This month's spend and transaction counts that complete their rows (the guide page draws a bar toward them). */
export const RATING_SPEND_TARGET = 3000;
export const RATING_TXN_TARGET = 10;

const FALLBACK: RatingViewModel = {
  score: webCreditScorePage.score,
  maxScore: webCreditScorePage.maxScore,
  heroProgressPercent: webCreditScorePage.heroProgressPercent,
  tier: webCreditScorePage.tier,
  nextTier: webCreditScorePage.nextTier,
  pointsToNext: webCreditScorePage.pointsToNext,
  pointsToNextTier: RATING_POINTS_TO_NEXT_TEMPLATE,
  progressTitle: webCreditScorePage.progressTitle,
  progressLabel: RATING_PROGRESS_LABEL_TEMPLATE,
  boostTitle: RATING_BOOST_TEMPLATE,
  completeRows: [
    { label: "Email verified", pointsValue: POINTS_EMAIL },
    { label: "Phone verified", pointsValue: POINTS_PHONE },
  ],
  todoRows: [
    {
      label: "Monthly spend ≥ ฿3,000",
      subLabelTemplate: RATING_SPEND_SUB_TEMPLATE,
      subLabelValue: 0,
      pointsValue: POINTS_SPEND,
      cta: "Start earning →",
      href: todoHrefForLabel("Monthly spend ≥ ฿3,000"),
    },
    {
      label: "10+ transactions",
      subLabelTemplate: RATING_TXN_SUB_TEMPLATE,
      subLabelValue: 0,
      pointsValue: POINTS_TXNS,
      cta: "Start earning →",
      href: todoHrefForLabel("10+ transactions"),
    },
    {
      label: "Profile complete",
      pointsValue: POINTS_PROFILE,
      cta: "Complete profile →",
      href: todoHrefForLabel("Profile complete"),
    },
  ],
  lockedBenefitsLabel: RATING_UNLOCK_AT_TEMPLATE,
  streakSubtitle: webCreditScorePage.streakSubtitle,
  tiers: DEMO_TIERS,
  ...splitTierBenefits(DEMO_TIERS, webCreditScorePage.tier),
};

/** Map API rating → screen view-model; fall back to design-parity demo. */
export function mapRatingToViewModel(
  rating: UserRatingResponse | null | undefined,
): RatingViewModel {
  if (!rating) {
    return FALLBACK;
  }

  const max = rating.max_score > 0 ? rating.max_score : 1000;
  const score = Math.max(0, Math.round(rating.score));
  const heroProgressPercent = Math.min(
    100,
    Math.max(0, Math.round((score / max) * 100)),
  );
  const next = rating.next_tier;
  const points = rating.points_to_next;
  // An API older than #1426 sends no tiers. Degrade to no ladder rather than
  // substituting the demo, which would show a stranger's ladder as the member's.
  const tiers: readonly UserRatingTier[] = rating.tiers ?? [];

  const completeRows: RatingViewModel["completeRows"] = [];
  const todoRows: RatingViewModel["todoRows"] = [];

  const pushTodo = (label: string, pointsValue: number, cta: string, subLabelValue?: number) => {
    const subLabelTemplate = SUB_LABEL_TEMPLATE_BY_LABEL[label];
    todoRows.push({
      label,
      ...(subLabelTemplate !== undefined && subLabelValue !== undefined
        ? { subLabelTemplate, subLabelValue }
        : {}),
      pointsValue,
      cta,
      href: todoHrefForLabel(label),
    });
  };

  if (rating.verification.email_verified) {
    completeRows.push({ label: "Email verified", pointsValue: POINTS_EMAIL });
  } else {
    pushTodo("Email verified", POINTS_EMAIL, "Complete profile →");
  }
  if (rating.verification.phone_verified) {
    completeRows.push({ label: "Phone verified", pointsValue: POINTS_PHONE });
  } else {
    pushTodo("Phone verified", POINTS_PHONE, "Complete profile →");
  }

  const spend = rating.monthly.spend ?? 0;
  const txns = rating.monthly.transactions ?? 0;
  if (spend >= RATING_SPEND_TARGET) {
    completeRows.push({ label: "Monthly spend ≥ ฿3,000", pointsValue: POINTS_SPEND });
  } else {
    pushTodo("Monthly spend ≥ ฿3,000", POINTS_SPEND, "Start earning →", spend);
  }
  if (txns >= RATING_TXN_TARGET) {
    completeRows.push({ label: "10+ transactions", pointsValue: POINTS_TXNS });
  } else {
    pushTodo("10+ transactions", POINTS_TXNS, "Start earning →", txns);
  }
  if (rating.verification.profile_complete) {
    completeRows.push({ label: "Profile complete", pointsValue: POINTS_PROFILE });
  } else {
    pushTodo("Profile complete", POINTS_PROFILE, "Complete profile →");
  }

  return {
    score,
    maxScore: max,
    heroProgressPercent,
    tier: rating.tier,
    nextTier: next ?? null,
    pointsToNext: points,
    pointsToNextTier: next ? RATING_POINTS_TO_NEXT_TEMPLATE : RATING_AT_TOP_TIER_TEMPLATE,
    progressTitle: webCreditScorePage.progressTitle,
    progressLabel: RATING_PROGRESS_LABEL_TEMPLATE,
    boostTitle: next ? RATING_BOOST_TEMPLATE : RATING_TOP_TIER_MEMBER_TEMPLATE,
    completeRows,
    todoRows,
    lockedBenefitsLabel: next ? RATING_UNLOCK_AT_TEMPLATE : webCreditScorePage.lockedBenefitsLabel,
    streakSubtitle: next
      ? `Hold ${rating.tier} or higher for 3 months in a row`
      : webCreditScorePage.streakSubtitle,
    tiers,
    ...splitTierBenefits(tiers, rating.tier),
  };
}
