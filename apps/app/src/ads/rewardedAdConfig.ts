/** Google's public sample rewarded unit. Never use this on a production host. */
export const GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID =
  "ca-app-pub-3940256099942544/5224354917";

export function resolveRewardedAdUnitId(input: {
  configured?: string | null;
  appEnv?: string;
  isProductionDestination?: boolean;
}): string | null {
  const configured = input.configured?.trim() ?? "";
  const production =
    input.appEnv?.trim().toLowerCase() === "production" ||
    input.isProductionDestination === true;
  if (production && configured === GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID) {
    return null;
  }
  if (configured) return configured;
  return production ? null : GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID;
}
