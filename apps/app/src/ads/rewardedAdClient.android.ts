import { createGoogleMobileAdsAdapter } from "./rewardedAdGoogleAdapter";
import {
  createNativeRewardedAdPlatformClient,
  type LoadRewardedAdSdk,
  type RewardedAdSdkAdapter,
  type RewardedAdSession,
} from "./rewardedAdClient.nativeFactory";

export type { LoadRewardedAdSdk, RewardedAdSdkAdapter, RewardedAdSession };

async function defaultLoadRewardedAdSdk(): Promise<RewardedAdSdkAdapter> {
  const module = await import("react-native-google-mobile-ads");
  return createGoogleMobileAdsAdapter(module);
}

export function createRewardedAdPlatformClient(
  loadSdk: LoadRewardedAdSdk = defaultLoadRewardedAdSdk,
) {
  return createNativeRewardedAdPlatformClient({ loadSdk });
}

export const rewardedAdPlatformClient = createRewardedAdPlatformClient();
