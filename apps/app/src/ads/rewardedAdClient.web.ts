import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";
import { createUnsupportedRewardedAdClient } from "./rewardedAdClient.unsupported";

// AdMob has no web SDK, so the web experience degrades explicitly: callers
// keep the existing earn surfaces and never mount a rewarded-ad host. The
// Quest tab's Watch ads slot points to the app stores instead (storeAppOnly).
export function createRewardedAdPlatformClient(): RewardedAdPlatformClient {
  return { ...createUnsupportedRewardedAdClient("web"), storeAppOnly: true };
}

export const rewardedAdPlatformClient = createRewardedAdPlatformClient();
