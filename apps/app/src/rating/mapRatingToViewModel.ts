import { webCreditScorePage } from "@mobile/design/webDesignParity";
import type { UserRatingResponse } from "@mobile/rating/types";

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
  }>;
  lockedBenefitsLabel: string;
  streakSubtitle: string;
};

const FALLBACK: RatingViewModel = {
  score: webCreditScorePage.score,
  heroProgressPercent: webCreditScorePage.heroProgressPercent,
  tier: webCreditScorePage.tier,
  pointsToNextTier: webCreditScorePage.pointsToNextTier,
  progressTitle: webCreditScorePage.progressTitle,
  progressLabel: webCreditScorePage.progressLabel,
  boostTitle: webCreditScorePage.boostTitle,
  completeRows: [...webCreditScorePage.completeRows],
  todoRows: webCreditScorePage.todoRows.map((r) => ({ ...r })),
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
    });
  }
  if (rating.verification.phone_verified) {
    completeRows.push({ label: "Phone verified", points: "+20 pts" });
  } else {
    todoRows.push({
      label: "Phone verified",
      points: "+20 pts",
      cta: "Complete profile →",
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
    });
  }
  if (rating.verification.profile_complete) {
    completeRows.push({ label: "Profile complete", points: "+20 pts" });
  } else {
    todoRows.push({
      label: "Profile complete",
      points: "+20 pts",
      cta: "Complete profile →",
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
