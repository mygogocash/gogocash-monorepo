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
      /** What the ad paid, from the status that showed the grant; absent when the server does not say. */
      pointsPerAd?: number;
    }
  | {
      minted: false;
      reason: "dismissed_early" | "no_fill" | "reconciliation_pending";
      permitId: string;
    };

type RewardedAdsSessionApi = {
  requestPermit(
    request: RewardedAdsPermitRequest,
  ): Promise<RewardedAdsPermitResponse>;
  getStatus(): Promise<RewardedAdsStatusResponse>;
};

function grantLooksNew(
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
  await input.client.configure({
    adUnitId,
    nonPersonalised: true,
    userId,
  });
  await input.client.load({ permitId: permit.permitId });
  input.onAdLoaded?.();
  const outcome = await input.client.show({
    expectedUserId: userId,
    placementId,
    permitId: permit.permitId,
  });
  input.onAdFinished?.(outcome.outcome);
  const status = await input.api.getStatus();
  if (grantLooksNew(status, startedAtMs)) {
    return {
      minted: true,
      remainingToday: status.remainingToday,
      permitId: permit.permitId,
      ...(status.pointsPerAd === undefined
        ? {}
        : { pointsPerAd: status.pointsPerAd }),
    };
  }
  if (outcome.outcome === "rewarded") {
    return {
      minted: false,
      reason: "reconciliation_pending",
      permitId: permit.permitId,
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
