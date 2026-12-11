import { ApiError } from "@mobile/api/client";

import {
  RewardedAdError,
  type RewardedAdOutcome,
  type RewardedAdPlatformClient,
} from "./rewardedAdClient.types";
import {
  REWARDED_ADS_DAILY_BONUS_PLACEMENT,
  type RewardedAdsGrantRef,
  type RewardedAdsPermitRequest,
  type RewardedAdsPermitResponse,
  type RewardedAdsStatusResponse,
} from "./rewardedAdsApi";

export type RewardedAdPlayResult =
  | {
      minted: true;
      remainingToday: number;
      permitId: string;
      /**
       * What the ad added: how far the bonus total grew from the read before
       * the ad to the read that showed the grant. Absent when either read
       * lacks the total, so a toast never passes today's rate off as the
       * amount paid.
       */
      pointsAdded?: number;
    }
  | {
      minted: false;
      reason: "reconciliation_pending";
      permitId: string;
      /** The bonus total from before the grant, for a later read to compare; absent when no read had it. */
      earnedPointsBefore?: number;
    }
  | {
      minted: false;
      reason: "dismissed_early" | "no_fill";
      permitId: string;
    };

type RewardedAdsSessionApi = {
  requestPermit(
    request: RewardedAdsPermitRequest,
  ): Promise<RewardedAdsPermitResponse>;
  getStatus(): Promise<RewardedAdsStatusResponse>;
};

/**
 * Only the server mints, when AdMob's server-side verification callback
 * reaches it, and that callback usually lands a moment after the ad closes.
 * The daily bonus reads the status again after each of these waits (about
 * 6.5 s in all) until it shows the grant.
 */
export const REWARDED_AD_CONFIRM_RETRY_DELAYS_MS: readonly number[] = [
  1_500, 2_000, 3_000,
];

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The server answered 404: rewarded ads are off server-side. */
export function isRewardedAdsOffError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** How far the bonus total grew between two reads; undefined unless both carry it and it grew. */
export function bonusPointsAdded(
  before: number | null | undefined,
  after: number | null | undefined,
): number | undefined {
  if (typeof before !== "number" || typeof after !== "number") return undefined;
  return after > before ? after - before : undefined;
}

/** The status shows a grant made since this play started (5 s of clock slack). */
export function grantLooksNew(
  status: RewardedAdsStatusResponse,
  startedAtMs: number,
): boolean {
  if (!status.lastGrantAt) return false;
  const grantedAt = Date.parse(status.lastGrantAt);
  if (!Number.isFinite(grantedAt)) return false;
  return grantedAt >= startedAtMs - 5_000;
}

export async function playRewardedAd(input: {
  api: RewardedAdsSessionApi;
  client: RewardedAdPlatformClient;
  userId: string;
  adUnitId: string;
  placementId?: string;
  /** Double reward only: the member's own grant this ad doubles. */
  grant?: RewardedAdsGrantRef;
  nonPersonalised?: boolean;
  /** Funnel hooks (#4005): the SDK loaded the ad, and the ad closed. */
  onAdLoaded?: () => void;
  onAdFinished?: (outcome: RewardedAdOutcome["outcome"]) => void;
  /**
   * After a rewarded outcome, read the status again after each of these waits
   * until it shows the grant (the daily bonus passes
   * REWARDED_AD_CONFIRM_RETRY_DELAYS_MS). None by default.
   */
  confirmRetryDelaysMs?: readonly number[];
  /**
   * Daily bonus only: read the bonus total before the ad too. A grant then
   * counts once the total grew past it, and the result says by how much.
   */
  measurePointsAdded?: boolean;
  /** True once nobody needs the answer (the member signed out): stop re-reading the status. */
  isAbandoned?: () => boolean;
  /** Tests only: the timer behind those waits. */
  wait?: (ms: number) => Promise<void>;
}): Promise<RewardedAdPlayResult> {
  if (!input.client.supportsRewardedAd) {
    throw new RewardedAdError(
      "unsupported_platform",
      "Rewarded ads are unavailable on this platform.",
    );
  }
  const userId = input.userId.trim();
  const adUnitId = input.adUnitId.trim();
  if (!userId || !adUnitId) {
    throw new RewardedAdError(
      "not_configured",
      "Rewarded ads need a signed-in user and an ad unit.",
    );
  }
  const placementId = input.placementId ?? REWARDED_ADS_DAILY_BONUS_PLACEMENT;
  const startedAtMs = Date.now();
  const permit = await input.api.requestPermit(
    input.grant ? { placementId, grant: input.grant } : { placementId },
  );
  // The total before the ad, from a read answered before the ad showed: no
  // such read can hold this ad's points. One answered later is never used,
  // since it may (the server's reads share no snapshot).
  const before: { showing: boolean; total: number | undefined } = {
    showing: false,
    total: undefined,
  };
  if (input.measurePointsAdded) {
    void input.api.getStatus().then(
      (status) => {
        if (!before.showing) before.total = status.earnedPoints;
      },
      () => undefined,
    );
  }
  await input.client.configure({
    adUnitId,
    nonPersonalised: true,
    userId,
  });
  await input.client.load({ permitId: permit.permitId });
  input.onAdLoaded?.();
  before.showing = true;
  const outcome = await input.client.show({
    expectedUserId: userId,
    placementId,
    permitId: permit.permitId,
  });
  input.onAdFinished?.(outcome.outcome);
  const watched = outcome.outcome === "rewarded";
  const totalBefore = before.total;
  // The permit is used up a moment before the points are written, so a new
  // grant time counts only once the total grew too, when both reads carry it.
  // A grant from just before this ad also looks new (the clock slack); the
  // total then has to grow past what it was before the ad.
  const showsGrant = (status: RewardedAdsStatusResponse | null): boolean =>
    status !== null &&
    grantLooksNew(status, startedAtMs) &&
    (totalBefore === undefined ||
      status.earnedPoints === undefined ||
      status.earnedPoints > totalBefore);
  let status: RewardedAdsStatusResponse | null = null;
  try {
    status = await input.api.getStatus();
  } catch (error) {
    // A watched ad is not a failed ad when one read fails: look again below.
    // Ads switched off on the server still end it: nothing will confirm it.
    if (!watched || isRewardedAdsOffError(error)) throw error;
  }
  if (watched) {
    const wait = input.wait ?? waitMs;
    for (const delayMs of input.confirmRetryDelaysMs ?? []) {
      if (showsGrant(status) || input.isAbandoned?.()) break;
      await wait(delayMs);
      if (input.isAbandoned?.()) break;
      try {
        status = await input.api.getStatus();
      } catch (error) {
        if (isRewardedAdsOffError(error)) throw error;
        // A failed re-read is not a failed ad: keep the last answer and look again.
      }
    }
  }
  if (status !== null && showsGrant(status)) {
    const pointsAdded = bonusPointsAdded(totalBefore, status.earnedPoints);
    return {
      minted: true,
      remainingToday: status.remainingToday,
      permitId: permit.permitId,
      ...(pointsAdded === undefined ? {} : { pointsAdded }),
    };
  }
  if (watched) {
    // The last read showed no grant, so its total is from before the grant too.
    const earnedPointsBefore = totalBefore ?? status?.earnedPoints;
    return {
      minted: false,
      reason: "reconciliation_pending",
      permitId: permit.permitId,
      ...(earnedPointsBefore === undefined ? {} : { earnedPointsBefore }),
    };
  }
  if (outcome.outcome === "no_fill") {
    return {
      minted: false,
      reason: "no_fill",
      permitId: permit.permitId,
    };
  }
  return {
    minted: false,
    reason: "dismissed_early",
    permitId: permit.permitId,
  };
}
