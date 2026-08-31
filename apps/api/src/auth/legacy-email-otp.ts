/**
 * Kill-switch for the legacy email-OTP endpoints (`POST /auth/send-otp`,
 * `POST /auth/verify-otp`).
 *
 * Those two routes have no caller in this repository — not the customer app,
 * not admin, not a script — yet they are reachable from the internet and will
 * email a login code to any address supplied. An unused door that sends mail on
 * a stranger's command should be shut.
 *
 * Founder decision 2026-08-31: lock rather than delete, so a consumer outside
 * this repository (should one exist) can be restored with a config change
 * instead of a revert.
 *
 * OPT-IN, and deliberately stricter than a truthiness check: only the exact
 * lowercase word opens it, so a typo, a leftover value or a half-migrated
 * config can never silently reopen the surface. Mirrors the
 * REFERRAL_BONUS_ENABLED idiom rather than the default-on WITHDRAWALS_ENABLED
 * one.
 */
export function isLegacyEmailOtpEnabled(
  raw: string | undefined = process.env.LEGACY_EMAIL_OTP_ENABLED,
): boolean {
  return raw === 'true';
}
