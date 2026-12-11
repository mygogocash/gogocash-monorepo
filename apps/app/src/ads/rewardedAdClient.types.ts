export type RewardedAdErrorCode =
  | "unsupported_platform"
  | "not_configured"
  | "no_fill"
  | "load_failed"
  | "operation_in_progress"
  | "reward_unverified";

export class RewardedAdError extends Error {
  constructor(
    public readonly code: RewardedAdErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "RewardedAdError";
  }
}

export type RewardedAdOutcome =
  | { outcome: "rewarded"; grantId: string }
  | { outcome: "dismissed_early" }
  | { outcome: "no_fill" };

export type RewardedAdConfiguration = {
  adUnitId: string;
  nonPersonalised: boolean;
  userId: string;
};

export type RewardedAdShowGuard = {
  expectedUserId: string;
  placementId: string;
  permitId: string;
};

export type RewardedAdLoadRequest = {
  permitId: string;
};

export type RewardedAdPlatformClient = {
  supportsRewardedAd: boolean;
  /**
   * True only in the web build's client: no ad can play here, but the phone
   * app plays them, so the Quest tab's Watch ads slot links to the app stores
   * instead (web option A, founder, 11 Dec 2026). It never plays or pays.
   */
  storeAppOnly?: boolean;
  configure(config: RewardedAdConfiguration): Promise<void>;
  load(request: RewardedAdLoadRequest): Promise<void>;
  show(guard: RewardedAdShowGuard): Promise<RewardedAdOutcome>;
};

export function shouldMountRewardedAdsSurface(input: {
  enabled: boolean;
  supportsRewardedAd: boolean;
}): boolean {
  return input.enabled === true && input.supportsRewardedAd === true;
}
