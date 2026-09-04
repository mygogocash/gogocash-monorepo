/** Google's public sample rewarded units. Never use these on a production host. */
export const GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID =
  "ca-app-pub-3940256099942544/5224354917";
export const GOOGLE_SAMPLE_IOS_REWARDED_UNIT_ID =
  "ca-app-pub-3940256099942544/1712485313";

const SAMPLE_UNIT_IDS = new Set([
  GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID,
  GOOGLE_SAMPLE_IOS_REWARDED_UNIT_ID,
]);

export function resolveRewardedAdUnitId(input: {
  configured?: string | null;
  appEnv?: string;
  isProductionDestination?: boolean;
  sampleUnitId?: string;
}): string | null {
  const configured = input.configured?.trim() ?? "";
  const sample = input.sampleUnitId ?? GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID;
  const production =
    input.appEnv?.trim().toLowerCase() === "production" ||
    input.isProductionDestination === true;
  if (production && SAMPLE_UNIT_IDS.has(configured)) {
    return null;
  }
  if (configured) return configured;
  return production ? null : sample;
}

export function resolvePlatformRewardedAdUnitId(input: {
  platformOS: string;
  androidUnitId?: string | null;
  iosUnitId?: string | null;
  appEnv?: string;
  isProductionDestination?: boolean;
}): string | null {
  const isIos = input.platformOS === "ios";
  return resolveRewardedAdUnitId({
    appEnv: input.appEnv,
    configured: isIos ? input.iosUnitId : input.androidUnitId,
    isProductionDestination: input.isProductionDestination,
    sampleUnitId: isIos
      ? GOOGLE_SAMPLE_IOS_REWARDED_UNIT_ID
      : GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID,
  });
}
