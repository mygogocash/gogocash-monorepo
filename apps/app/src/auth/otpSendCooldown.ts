/** Client-side gate after Firebase `auth/too-many-requests` to stop hammering SMS. */
export const OTP_RATE_LIMIT_COOLDOWN_SECONDS = 5 * 60;
/** Short gate after a failed app-verification challenge to prevent challenge loops. */
export const OTP_SECURITY_CHECK_COOLDOWN_SECONDS = 15;
/**
 * Client gate between password-reset emails (#1865). Latched on EVERY attempt
 * that reaches the provider, so its presence can never reveal whether the
 * address has an account.
 *
 * 300s, matching OTP_RATE_LIMIT_COOLDOWN_SECONDS rather than the 15s
 * challenge-loop gate. The reset notice is deliberately neutral, so the member's
 * only real feedback is their inbox — and checking an inbox (including the spam
 * folder, on a phone, in another app) takes far longer than 15 seconds. A gate
 * that expires before the member has finished looking just invites a second
 * identical email and re-opens the "which link is the live one?" confusion this
 * panel exists to prevent. The tradeoff is real and deliberate: a member who
 * mistypes a *valid-looking* address waits five minutes to retry.
 */
export const PASSWORD_RESET_COOLDOWN_SECONDS = 5 * 60;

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
