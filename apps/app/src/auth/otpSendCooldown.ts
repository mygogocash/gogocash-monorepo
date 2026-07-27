/** Client-side gate after Firebase `auth/too-many-requests` to stop hammering SMS. */
export const OTP_RATE_LIMIT_COOLDOWN_SECONDS = 5 * 60;
/** Short gate after a failed app-verification challenge to prevent challenge loops. */
export const OTP_SECURITY_CHECK_COOLDOWN_SECONDS = 15;

export function nextOtpSendCooldownSeconds(
  errorKind: string | null,
  currentCooldownSeconds: number,
): number {
  if (errorKind === "rate-limit") {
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
  privacyAccepted,
  phoneDigitCount,
}: {
  /** Register mode must pass the Thai majority checkbox; login may omit (defaults true). */
  ageAttested?: boolean;
  cooldownSecondsRemaining: number;
  privacyAccepted: boolean;
  phoneDigitCount: number;
}): boolean {
  return (
    cooldownSecondsRemaining <= 0 &&
    privacyAccepted &&
    ageAttested &&
    phoneDigitCount >= 9
  );
}
