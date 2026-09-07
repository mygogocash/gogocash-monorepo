import {
  RewardedAdError,
  type RewardedAdPlatformClient,
} from "./rewardedAdClient.types";

export function createUnsupportedRewardedAdClient(
  platformLabel: string,
): RewardedAdPlatformClient {
  const reject = async (): Promise<never> => {
    throw new RewardedAdError(
      "unsupported_platform",
      `Rewarded ads are unavailable on ${platformLabel}.`,
    );
  };
  return {
    supportsRewardedAd: false,
    configure: reject,
    load: reject,
    show: reject,
  };
}
