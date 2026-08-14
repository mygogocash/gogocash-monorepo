/**
 * Which social login providers a platform may offer, and the one rule that must
 * never be violated regardless of who flips a switch in the admin panel.
 *
 * WHY THIS LIVES IN `contracts`. App Review rejected submission
 * 64251591-0394-46a3-a9d5-10d3111b83bd on 2026-08-13 under Guideline 4.8: iOS
 * offered Google with no equivalent login option. Once the availability matrix
 * becomes admin-editable, an admin could recreate that state — and for a LIVE
 * listing Apple can pull the app rather than merely reject an update.
 *
 * So the rule is enforced twice, on both sides of the wire, from this one
 * definition:
 *
 *   - The API rejects a write that violates it (409), so it never persists.
 *   - The client coerces a violating payload into a safe one, so a stale or
 *     tampered response cannot put an illegal screen in front of a reviewer.
 *
 * Two enforcement points because the API and the installed app ship on different
 * release cycles. A binary from six weeks ago must be unable to violate the rule
 * even if the server is wrong.
 */

export const AUTH_PLATFORMS = ["ios", "android", "web", "miniapp"] as const;
export type AuthPlatform = (typeof AUTH_PLATFORMS)[number];

export const AUTH_PROVIDER_IDS = [
  "apple",
  "google",
  "facebook",
  "line",
  "telegram",
] as const;
export type AuthProviderId = (typeof AUTH_PROVIDER_IDS)[number];

/**
 * Availability for ONE platform. Partial on purpose: an absent provider means
 * "no opinion recorded", which the consumer resolves against its own compiled
 * defaults. It does not mean "enabled".
 */
export type PlatformProviderAvailability = Partial<
  Record<AuthProviderId, boolean>
>;

export type AuthProviderAvailability = Partial<
  Record<AuthPlatform, PlatformProviderAvailability>
>;

/**
 * The provider that satisfies Guideline 4.8's "equivalent login option": it limits
 * collection to name and email, lets the user keep that email private, and does
 * not collect in-app interactions for advertising.
 */
export const IOS_EQUIVALENT_LOGIN_PROVIDER: AuthProviderId = "apple";

export const IOS_EQUIVALENT_LOGIN_RULE_MESSAGE =
  "iOS cannot offer a third-party login service unless Sign in with Apple is also enabled (App Store Review Guideline 4.8).";

function enabledProviders(
  availability: PlatformProviderAvailability,
): AuthProviderId[] {
  return AUTH_PROVIDER_IDS.filter((provider) => availability[provider] === true);
}

/**
 * True when this iOS availability set would offer a third-party login service
 * without the equivalent option — the exact shape that was rejected.
 *
 * Apple enabled alone is fine: it IS the qualifying option. Everything disabled
 * is fine too — phone OTP and email/password are a first-party account system,
 * which Guideline 4.8 does not cover.
 *
 * Only meaningful for iOS. Guideline 4.8 is an App Store rule with no Play or web
 * equivalent, so callers must not apply this to other platforms; doing so would
 * cost signups to satisfy a rule that does not exist there.
 */
export function violatesIosEquivalentLoginRule(
  availability: PlatformProviderAvailability,
): boolean {
  const enabled = enabledProviders(availability);
  if (enabled.length === 0) {
    return false;
  }
  if (availability[IOS_EQUIVALENT_LOGIN_PROVIDER] === true) {
    return false;
  }
  return true;
}

/**
 * Coerce an iOS availability set into a compliant one, for the client side where
 * rejecting is not an option — something has to render.
 *
 * Withdraws every third-party provider rather than silently enabling Apple.
 * Enabling Apple on a binary that lacks the native module would surface a button
 * that fails, which is a 2.1 App Completeness rejection: strictly worse than the
 * 4.8 problem being fixed. Degrading to phone plus email is a worse sign-in
 * screen and a shippable one.
 */
export function enforceIosEquivalentLoginRule(
  availability: PlatformProviderAvailability,
): PlatformProviderAvailability {
  if (!violatesIosEquivalentLoginRule(availability)) {
    return availability;
  }
  return Object.fromEntries(
    AUTH_PROVIDER_IDS.filter((provider) => provider in availability).map(
      (provider) => [provider, false],
    ),
  ) as PlatformProviderAvailability;
}

/** Narrowing helpers for untrusted payloads crossing the wire. */
export function isAuthPlatform(value: unknown): value is AuthPlatform {
  return (
    typeof value === "string" &&
    (AUTH_PLATFORMS as readonly string[]).includes(value)
  );
}

export function isAuthProviderId(value: unknown): value is AuthProviderId {
  return (
    typeof value === "string" &&
    (AUTH_PROVIDER_IDS as readonly string[]).includes(value)
  );
}
