/**
 * When a sign-in method cannot finish inside an embedded browser, hand the
 * member to Safari/Chrome — and carry their invite with them.
 *
 * Founder decision 2026-08-31: an invite link should land people on the web app
 * rather than the LINE mini app, because a web sign-up yields a phone number and
 * a LINE-only account does not. The rule they chose is "stay if LINE's browser
 * can finish it, jump if it cannot", not "always jump" — a needless bounce out
 * of LINE costs more sign-ups than it saves.
 *
 * What can and cannot finish in an embedded webview is not a preference:
 * Google, Apple and Facebook all run through Firebase popup/redirect, which
 * Meta and Google refuse from in-app browsers. Phone OTP, email/password and
 * LINE itself are first-party or native to LINE, so they work in place.
 */

import { isRestrictedInAppBrowser } from "@mobile/account/socialLinkInAppBrowser";

/** Every way in that the sign-up screen offers. */
export type SignInMethod =
  | "apple"
  | "email"
  | "facebook"
  | "google"
  | "line"
  | "phone";

/**
 * The methods that die in an embedded webview. Kept as an explicit set rather
 * than "everything except phone/email/line" so adding a provider forces a
 * deliberate decision about which side of this line it falls on.
 */
const NEEDS_A_REAL_BROWSER: ReadonlySet<string> = new Set<SignInMethod>([
  "apple",
  "facebook",
  "google",
]);

/**
 * `provider` is a plain string, not `SignInMethod`, so a provider added later
 * (telegram, wallet, whatever comes next) defaults to staying put rather than
 * bouncing members out of LINE on a guess. Opting a new provider IN is a
 * one-line, deliberate change; opting out by accident is not possible.
 */
export function shouldFinishSignInInExternalBrowser(input: {
  provider: string;
  userAgent: string | null | undefined;
}): boolean {
  if (!NEEDS_A_REAL_BROWSER.has(input.provider)) {
    return false;
  }
  return isRestrictedInAppBrowser(input.userAgent);
}

/** The raw referrer id form: a Mongo ObjectId straight off a legacy link. */
const REFERRAL_ID_PATTERN = /^[0-9a-f]{24}$/i;
/** The short Crockford Base32 code the API mints (see common/referral-code.ts). */
const REFERRAL_CODE_PATTERN = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{6}$/;

/**
 * Build the URL to reopen in the real browser.
 *
 * Safari is a different browser with its own storage, so the pending invite
 * sitting in LINE's `localStorage` does NOT travel with the member. Unless the
 * code rides on the query string, jumping out to finish sign-in silently drops
 * the referral — reintroducing, one layer up, the exact failure this change set
 * exists to remove. The receiving document's `startReferralCapture()` reads it
 * straight back out.
 *
 * Returns null for anything that is not http(s), so a hostile or malformed
 * `href` can never be handed to `window.open`.
 */
export function buildSignInBreakoutUrl(input: {
  href: string;
  referralId?: string | null;
}): string | null {
  let url: URL;
  try {
    url = new URL(input.href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }

  // Drop whatever query the embedded browser was carrying (LIFF/OAuth return
  // markers, stale params) and rebuild only what the new document needs.
  url.search = "";

  const referral = input.referralId?.trim() ?? "";
  if (REFERRAL_ID_PATTERN.test(referral)) {
    url.searchParams.set("referral_id", referral);
  } else if (REFERRAL_CODE_PATTERN.test(referral.toUpperCase())) {
    url.searchParams.set("ref", referral.toUpperCase());
  }

  return url.toString();
}

/**
 * Shown when the breakout itself is refused — a blocked popup, or LIFF missing
 * from a non-LINE embedded browser. Deliberately different from the Profile
 * copy, which ends "tap Link again": someone here is trying to sign up, and
 * telling them to tap a Link button they have never seen is worse than useless.
 */
export const SIGN_IN_BREAKOUT_BLOCKED_MESSAGE =
  "This sign-in cannot finish in this browser. Open GoGoCash in Safari or Chrome and sign in there — or use your phone number, which works here.";
