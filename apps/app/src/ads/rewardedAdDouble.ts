import type {
  RewardedAdsDoubleOffer,
  RewardedAdsGrantRef,
} from "./rewardedAdsApi";

/*
 * "Watch an ad to double it" (ads plan step 2, owner 2026-10-24). Right after a
 * Daily Rewards check-in or a quest task reward lands, the member may watch one
 * rewarded ad to get that reward's points once more. The server decides
 * everything (which grants qualify, what a double pays, whether one is left);
 * the app only shows the offers `GET /ads/rewarded/status` lists and plays the
 * ad on the `double_reward` placement naming the grant. The SSV callback is the
 * only mint, so success is read from the server's next status, never from the
 * ad SDK.
 */

/**
 * Runtime UI flag (PostHog, boolean, default off). It only shows or hides the
 * offer; the server's `REWARDED_ADS_DOUBLE_ENABLED` decides whether anything
 * can be paid.
 */
export const REWARDED_AD_DOUBLE_UI_FLAG = "rewarded-ad-double-v1";

/**
 * Offer copy. English is the i18n key: keep the overlay TH and VI entries in
 * the same edit. All but `offer` reuse the Daily Rewards boost's reviewed
 * strings, so they already resolve in Thai and Vietnamese.
 */
export const REWARDED_AD_DOUBLE_COPY = {
  offer: "Watch an ad to double it (+{points})",
  busy: "Loading video",
  pending: "We're confirming your bonus",
  granted: "You got {points} bonus points.",
  noFill: "No video right now. Try again in a moment.",
  dismissed: "Watch the whole video to get your bonus.",
  unavailable: "The bonus isn't available right now.",
  error: "Couldn't play the video. Please try again.",
} as const;

/** One stable key per doublable grant. */
export function doubleOfferKey(
  offer: RewardedAdsDoubleOffer | RewardedAdsGrantRef,
): string {
  return offer.source === "quest_task"
    ? `quest_task:${offer.questId}:${offer.taskKey}`
    : "daily_checkin";
}

/** The permit's grant reference for an offer: which grant, never an amount. */
export function grantRefOfOffer(
  offer: RewardedAdsDoubleOffer,
): RewardedAdsGrantRef {
  return offer.source === "quest_task"
    ? { source: "quest_task", questId: offer.questId, taskKey: offer.taskKey }
    : { source: "daily_checkin" };
}

/** The server's offer for one quest task, if it lists one. */
export function findQuestTaskDoubleOffer(
  offers: readonly RewardedAdsDoubleOffer[],
  questId: string | undefined,
  taskKey: string | undefined,
): RewardedAdsDoubleOffer | null {
  if (!questId || !taskKey) return null;
  return (
    offers.find(
      (offer) =>
        offer.source === "quest_task" &&
        offer.questId === questId &&
        offer.taskKey === taskKey,
    ) ?? null
  );
}
