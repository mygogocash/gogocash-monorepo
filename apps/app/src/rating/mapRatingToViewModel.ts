import { webCreditScorePage } from "@mobile/design/webDesignParity";
import type { UserRatingResponse } from "@mobile/rating/types";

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

export type RatingViewModel = {
  score: number;
  heroProgressPercent: number;
  tier: string;
  pointsToNextTier: string;
  progressTitle: string;
  progressLabel: string;
  boostTitle: string;
  completeRows: Array<{ label: string; points: string }>;
  todoRows: Array<{
    label: string;
    subLabel?: string;
    points: string;
    cta: string;
    href: RatingRowHref;
  }>;
  lockedBenefitsLabel: string;
  streakSubtitle: string;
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

const FALLBACK: RatingViewModel = {
  score: webCreditScorePage.score,
  heroProgressPercent: webCreditScorePage.heroProgressPercent,
  tier: webCreditScorePage.tier,
  pointsToNextTier: webCreditScorePage.pointsToNextTier,
  progressTitle: webCreditScorePage.progressTitle,
  progressLabel: webCreditScorePage.progressLabel,
  boostTitle: webCreditScorePage.boostTitle,
  completeRows: [...webCreditScorePage.completeRows],
  todoRows: webCreditScorePage.todoRows.map((r) => ({
    ...r,
    href: todoHrefForLabel(r.label),
  })),
  lockedBenefitsLabel: webCreditScorePage.lockedBenefitsLabel,
  streakSubtitle: webCreditScorePage.streakSubtitle,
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
  const pointsToNextTier = next
    ? `${points} more points to ${next}`
    : `You're at ${rating.tier}!`;
  const boostTitle = next
    ? `You're ${points} points from ${next}!`
    : `You're a ${rating.tier} member!`;

  const completeRows: RatingViewModel["completeRows"] = [];
  const todoRows: RatingViewModel["todoRows"] = [];

  if (rating.verification.email_verified) {
    completeRows.push({ label: "Email verified", points: "+20 pts" });
  } else {
    todoRows.push({
      label: "Email verified",
      points: "+20 pts",
      cta: "Complete profile →",
      href: todoHrefForLabel("Email verified"),
    });
  }
  if (rating.verification.phone_verified) {
    completeRows.push({ label: "Phone verified", points: "+20 pts" });
  } else {
    todoRows.push({
      label: "Phone verified",
      points: "+20 pts",
      cta: "Complete profile →",
      href: todoHrefForLabel("Phone verified"),
    });
  }

  const spend = rating.monthly.spend ?? 0;
  const txns = rating.monthly.transactions ?? 0;
  if (spend >= 3000) {
    completeRows.push({
      label: "Monthly spend ≥ ฿3,000",
      points: "+40 pts",
    });
  } else {
    todoRows.push({
      label: "Monthly spend ≥ ฿3,000",
      subLabel: `฿${Math.round(spend).toLocaleString("en-US")} this month`,
      points: "+40 pts",
      cta: "Start earning →",
      href: todoHrefForLabel("Monthly spend ≥ ฿3,000"),
    });
  }
  if (txns >= 10) {
    completeRows.push({ label: "10+ transactions", points: "+20 pts" });
  } else {
    todoRows.push({
      label: "10+ transactions",
      subLabel: `${txns} transactions this month`,
      points: "+20 pts",
      cta: "Start earning →",
      href: todoHrefForLabel("10+ transactions"),
    });
  }
  if (rating.verification.profile_complete) {
    completeRows.push({ label: "Profile complete", points: "+20 pts" });
  } else {
    todoRows.push({
      label: "Profile complete",
      points: "+20 pts",
      cta: "Complete profile →",
      href: todoHrefForLabel("Profile complete"),
    });
  }

  const lockedBenefitsLabel = next
    ? `Unlock at ${next}`
    : webCreditScorePage.lockedBenefitsLabel;
  const streakSubtitle = next
    ? `Hold ${rating.tier} or higher for 3 months in a row`
    : webCreditScorePage.streakSubtitle;

  return {
    score,
    heroProgressPercent,
    tier: rating.tier,
    pointsToNextTier,
    progressTitle: webCreditScorePage.progressTitle,
    progressLabel: `${score} / ${max} pts`,
    boostTitle,
    completeRows,
    todoRows,
    lockedBenefitsLabel,
    streakSubtitle,
  };
}
