import { createUnsupportedRewardedAdClient } from "./rewardedAdClient.unsupported";

// AdMob has no web SDK, so the web experience degrades explicitly: callers
// keep the existing earn surfaces and never mount a rewarded-ad host.
export function createRewardedAdPlatformClient() {
  return createUnsupportedRewardedAdClient("web");
}

export const rewardedAdPlatformClient = createRewardedAdPlatformClient();
