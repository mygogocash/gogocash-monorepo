import { createGoogleMobileAdsAdapter } from "./rewardedAdGoogleAdapter";
import {
  createNativeRewardedAdPlatformClient,
  type LoadRewardedAdSdk,
  type RewardedAdSdkAdapter,
} from "./rewardedAdClient.nativeFactory";

async function defaultLoadRewardedAdSdk(): Promise<RewardedAdSdkAdapter> {
  const module = await import("react-native-google-mobile-ads");
  return createGoogleMobileAdsAdapter(module);
}

async function defaultRequestTracking(): Promise<void> {
  try {
    const Tracking = await import("expo-tracking-transparency");
    const { status } = await Tracking.getTrackingPermissionsAsync();
    if (status === Tracking.PermissionStatus.UNDETERMINED) {
      await Tracking.requestTrackingPermissionsAsync();
    }
  } catch {
    // Old binaries / Expo Go have no ATT module. Non-personalised ads still load.
  }
}

export function createRewardedAdPlatformClient(
  loadSdk: LoadRewardedAdSdk = defaultLoadRewardedAdSdk,
  requestTracking: () => Promise<void> = defaultRequestTracking,
) {
  return createNativeRewardedAdPlatformClient({
    beforeInitialize: requestTracking,
    loadSdk,
  });
}

export const rewardedAdPlatformClient = createRewardedAdPlatformClient();
