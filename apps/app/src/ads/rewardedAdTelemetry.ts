import type {
  RewardedAdOutcome,
  RewardedAdPlacement,
  RewardedAdShowOutcome,
  RewardedAdSourceSection,
  RewardedAdTrackingStatus,
} from "@gogocash/analytics-schema";

import { trackClientEvent } from "@mobile/analytics/bus";

import type { RewardedAdPlayResult } from "./playRewardedAd";

/**
 * Telemetry chokepoint for the rewarded-ad funnel (#4005). `useRewardedAdPlay`
 * calls these for Home's Daily Bonus and the Quest tab's Watch ads card, so
 * both report the same steps: card shown, tap, loaded, finished, outcome.
 *
 * Payload rules, pinned by tests:
 *   - Enums and counts only. Never a member id, permit or grant id, ad unit id
 *     or token; the session's identity reaches PostHog through identify, not
 *     through these props.
 *   - Every key is declared in EVENT_PAYLOAD_KEYS (analytics-schema
 *     project.ts). A missing EVENT entry would leave the event UNCONSTRAINED.
 *   - `trackClientEvent` applies the product_analytics consent gate and never
 *     throws, so telemetry cannot break a play.
 */

export type RewardedAdFunnelContext = {
  placement: RewardedAdPlacement;
  sourceSection: RewardedAdSourceSection;
};

function base(context: RewardedAdFunnelContext) {
  return { placement: context.placement, source_section: context.sourceSection };
}

export function trackRewardedAdCardShown(
  context: RewardedAdFunnelContext,
  args: { remainingToday: number; dailyCap: number },
): void {
  trackClientEvent("rewarded_ad_card_shown", {
    ...base(context),
    remaining_today: args.remainingToday,
    daily_cap: args.dailyCap,
  });
}

export function trackRewardedAdTapped(context: RewardedAdFunnelContext): void {
  trackClientEvent("rewarded_ad_tapped", base(context));
}

export function trackRewardedAdLoaded(context: RewardedAdFunnelContext): void {
  trackClientEvent("rewarded_ad_loaded", base(context));
}

export function trackRewardedAdFinished(
  context: RewardedAdFunnelContext,
  showOutcome: RewardedAdShowOutcome,
): void {
  trackClientEvent("rewarded_ad_finished", {
    ...base(context),
    show_outcome: showOutcome,
  });
}

/** A finished play's outcome. `points_paid` only when the server's status shows the grant. */
export function rewardedAdOutcomeForPlay(
  result: RewardedAdPlayResult,
): RewardedAdOutcome {
  if (result.minted) return "points_paid";
  const reason = result.reason;
  switch (reason) {
    case "reconciliation_pending":
      return "pending";
    case "no_fill":
      return "no_fill";
    case "dismissed_early":
      return "dismissed_early";
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}

export function trackRewardedAdOutcome(
  context: RewardedAdFunnelContext,
  outcome: RewardedAdOutcome,
): void {
  trackClientEvent("rewarded_ad_outcome", { ...base(context), outcome });
}

/**
 * The iOS tracking (ATT) answer at the Watch tap that starts the ads SDK
 * (#4009): the status before the Watch-time ask and after it. Statuses only,
 * never the advertising ID.
 */
export function trackRewardedAdTrackingAnswer(answer: {
  before: RewardedAdTrackingStatus;
  after: RewardedAdTrackingStatus;
}): void {
  trackClientEvent("rewarded_ad_tracking_answer", {
    status_before: answer.before,
    status_after: answer.after,
  });
}
