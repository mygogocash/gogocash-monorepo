/** Client-side gate after Firebase `auth/too-many-requests` to stop hammering SMS. */
export const OTP_RATE_LIMIT_COOLDOWN_SECONDS = 5 * 60;
/** Short gate after a failed app-verification challenge to prevent challenge loops. */
export const OTP_SECURITY_CHECK_COOLDOWN_SECONDS = 15;

export function nextOtpSendCooldownSeconds(
  errorKind: string | null,
  currentCooldownSeconds: number,
): number {
  // Firebase's SMS quota / carrier suspension (`auth/error-code:-39`) clears on
  // its own clock, not on retries — gate it as hard as an explicit rate limit
  // so a stuck user cannot burn the abuse budget further.
  if (errorKind === "rate-limit" || errorKind === "sms-unavailable") {
    return Math.max(currentCooldownSeconds, OTP_RATE_LIMIT_COOLDOWN_SECONDS);
  }
  if (errorKind === "security-check") {
    return Math.max(currentCooldownSeconds, OTP_SECURITY_CHECK_COOLDOWN_SECONDS);
  }
  return currentCooldownSeconds;
}

export function canAttemptPhoneOtpSend({
  ageAttested = true,
  cooldownSecondsRemaining,
  phoneIsValid,
  privacyAccepted,
}: {
  /** Phone create/login surfaces must pass the Thai majority checkbox. */
  ageAttested?: boolean;
  cooldownSecondsRemaining: number;
  /** Result of country-aware E.164 validation, not a local digit-count guess. */
  phoneIsValid: boolean;
  privacyAccepted: boolean;
}): boolean {
  return (
    cooldownSecondsRemaining <= 0 &&
    privacyAccepted &&
    ageAttested &&
    phoneIsValid
  );
}
