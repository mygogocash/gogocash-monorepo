import { createUnsupportedRewardedAdClient } from "./rewardedAdClient.unsupported";

// Path B (#2307): iOS stays out of ATT/SKAdNetwork. This file must not import
// an ad SDK — a runtime Platform.OS branch would keep the native module in
// the iOS bundle graph.
export function createRewardedAdPlatformClient() {
  return createUnsupportedRewardedAdClient("iOS");
}

export const rewardedAdPlatformClient = createRewardedAdPlatformClient();
