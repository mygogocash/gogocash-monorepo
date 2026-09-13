/**
 * Deep links from Admin Panel → Customer App.
 *
 * Configure `NEXT_PUBLIC_APP_URL` to the Customer App base URL for the
 * current environment (ai-test: https://app-ai-test.gogocash.co,
 * staging: https://app-staging.gogocash.co). Defaults to localhost for dev.
 */

const APP_BASE = (
  process.env.NEXT_PUBLIC_APP_URL || "http://localhost:19006"
).replace(/\/$/, "");

export const appLinks = {
  home: (): string => APP_BASE,
  path: (path: string): string =>
    /^https?:\/\//i.test(path)
      ? path
      : `${APP_BASE}${path.startsWith("/") ? path : `/${path}`}`,
  offer: (offerId: string | number): string => `${APP_BASE}/shop/${offerId}`,
  /**
   * A member's invite link, in the short `?ref=CODE` form the customer app
   * builds and the API resolves (`resolveReferrerCard`). Mirrors
   * `buildReferralCodeInviteUrl` there; the legacy `?referral_id=` form is not
   * offered here because admin only ever shows a link for a member who already
   * has a code.
   */
  invite: (referralCode: string): string =>
    `${APP_BASE}/?ref=${encodeURIComponent(referralCode)}`,
  user: (userId: string): string => `${APP_BASE}/profile/${userId}`,
  login: (): string => `${APP_BASE}/login`,
} as const;

export const APP_BASE_URL = APP_BASE;
