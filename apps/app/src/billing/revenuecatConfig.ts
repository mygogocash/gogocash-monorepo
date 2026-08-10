export type RevenueCatPublicKeys = {
  android?: string;
  ios?: string;
  web?: string;
};

const PLATFORM_KEY_PREFIX = {
  android: "goog_",
  ios: "appl_",
  web: "rcb_",
} as const;

/**
 * RevenueCat client keys are public but platform-scoped. Prefix validation is
 * deliberate: it prevents a backend secret or another store's key from being
 * embedded into the customer bundle by a misnamed environment variable.
 */
export function resolveRevenueCatPublicApiKey(
  platform: string,
  keys: RevenueCatPublicKeys,
  appEnvironment = "",
  isProductionDestination = false,
): string | null {
  if (!(platform in PLATFORM_KEY_PREFIX)) return null;
  const supportedPlatform = platform as keyof typeof PLATFORM_KEY_PREFIX;
  const key = keys[supportedPlatform]?.trim() ?? "";
  if (!key) return null;
  if (key.startsWith("test_")) {
    return appEnvironment.trim().toLowerCase() === "production" ||
      isProductionDestination
      ? null
      : key;
  }
  return key.startsWith(PLATFORM_KEY_PREFIX[supportedPlatform]) ? key : null;
}

export function getRevenueCatPublicApiKey(
  platform: string,
  mobileEnv: MobileEnv = getMobileEnv(),
): string | null {
  return resolveRevenueCatPublicApiKey(
    platform,
    {
      android: process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY,
      ios: process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY,
      web: process.env.EXPO_PUBLIC_REVENUECAT_WEB_API_KEY,
    },
    mobileEnv.appEnv,
    isProductionMobileEnv(mobileEnv),
  );
}
import {
  getMobileEnv,
  isProductionMobileEnv,
  type MobileEnv,
} from "@mobile/config/env";
