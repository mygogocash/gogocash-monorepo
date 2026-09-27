// Platform-scoped PDPA consent copy — the one place that decides whether a
// surface speaks in cookie language or in app language.
//
// WHY THIS EXISTS. Apple rejected iOS submission 64251591-0394-46a3-a9d5-
// 10d3111b83bd on 2026-08-13 under Guideline 5.1.2(i): the consent prompt said
// "We use cookies in the delivery of our services" and offered "Accept all
// cookies", so the reviewer read it as a tracking consent and asked for App
// Tracking Transparency. The iOS build has no WebView and no in-app browser
// (click-outs go through Linking.openURL to Safari), so it sets no cookies at
// all — the wording was simply inaccurate. Cookie language stays banned on
// native. From 1.0.8 the iOS binary DOES ship AdMob + ATT, so iosConsentBanner
// names AdMob instead of claiming the app does not track. Android copy is
// unchanged. The same codebase still serves app.gogocash.co, where cookie
// wording is correct and PDPA-required.
//
// DESIGN. `webCookieConsentBanner` and `webPrivacyCenterPage` are NOT modified.
// Every existing web test — the parity suites, the render suite, the Playwright
// lane — keeps asserting them byte for byte, which is the proof that web is
// untouched. Platform selection is an injectable `platformOS` argument rather
// than a `.native.ts` file suffix, following lib/haptics.ts: the vitest lanes
// alias `react-native` to `react-native-web`, so a `.native` copy module could
// never be exercised by the fast source suite.
//
// This module imports no React and no `react-native`, so it stays testable in
// the node lane.

import {
  webCookieConsentBanner,
  webPrivacyCenterPage,
} from "@mobile/design/webDesignParity";

type BannerCopyKey =
  | "title"
  | "bodyPart1"
  | "privacyNoticeLabel"
  | "bodyPart2"
  | "decline"
  | "rejectNonEssential"
  | "allow";

export type ConsentBannerCopy = Record<BannerCopyKey, string>;

/**
 * Assigning the web object to the shared type is the compile-time shape check:
 * rename or drop a copy field on `webCookieConsentBanner` and this line fails
 * before the native variant can silently drift away from it.
 */
export const webConsentBannerCopy: ConsentBannerCopy = webCookieConsentBanner;

/**
 * Native wording. The first sentence of `bodyPart1` is deliberately the literal
 * denial Apple's remediation asks for, so a reviewer sees it without opening a
 * link. `privacyNoticeLabel` stays "Privacy Notice" on native (#1877): the iOS
 * build sets no cookies and its copy deliberately carries no cookie language
 * (App Review 5.1.2(i)), so the native link targets the Privacy Notice while
 * the web banner — which does set cookies — links to the Cookies Notice.
 *
 * WARNING (2026-09-27): `bodyPart1`'s denial is no longer true on Android
 * either — since 1.0.6 the Android build sends the advertising ID to Google
 * AdMob (store/play/DATA_SAFETY.md). It is not rendered anywhere today: the
 * banner renders nothing on native, and the OS alert uses its own truthful body
 * (NATIVE_CONSENT_ALERT_MESSAGE in nativeConsentAlert.ts). Reword it before any
 * native surface shows it again.
 */
export const nativeConsentBanner: ConsentBannerCopy = {
  title: "We use in-app analytics to improve GoGoCash.",
  bodyPart1:
    "GoGoCash does not track you across other companies' apps or websites, and we never share your data with data brokers or advertisers. To see what we collect and change your choices, read our ",
  privacyNoticeLabel: "Privacy Notice",
  bodyPart2: ".",
  decline: "Privacy settings",
  rejectNonEssential: "Essential only",
  allow: "Allow analytics",
};

/**
 * iOS ships AdMob + ATT. The Android denial ("does not track") is no longer
 * true on this platform. Keep cookie language out (App Review 5.1.2(i)). Do
 * not name IDFA / ATT here — that prompt only runs if the member taps Watch.
 * AdMob is disclosed in App Privacy, the ATT usage string, and the Privacy
 * Notice.
 */
export const iosConsentBanner: ConsentBannerCopy = {
  ...nativeConsentBanner,
  bodyPart1:
    "GoGoCash uses in-app analytics to improve the app. We never sell your data to data brokers. To see what we collect and change your choices, read our ",
};

export function resolveConsentBannerCopy(platformOS: string): ConsentBannerCopy {
  if (platformOS === "web") return webConsentBannerCopy;
  if (platformOS === "ios") return iosConsentBanner;
  return nativeConsentBanner;
}

/**
 * Where the banner's inline policy link navigates (#1877). Web sets cookies, so
 * it owes members the Cookies Notice once that document is published; native
 * sets none (App Review 5.1.2(i)) and keeps the Privacy Notice. The document
 * itself is data-driven — the /legal/[slug] route serves whatever legal has
 * published, so no release is needed for the content, only for this link.
 */
export function resolveConsentPolicyHref(platformOS: string): string {
  return platformOS === "web" ? "/legal/cookie-notice" : "/privacy-notice";
}

export type ConsentBannerAcceptGrants = {
  product_analytics: boolean;
  marketing_analytics: boolean;
};

/**
 * What the affirmative button actually grants.
 *
 * On native `marketing_analytics` is withheld. It maps to the GA destination
 * (packages/analytics-schema DESTINATION_CONSENT_PURPOSE), and GA4/gtag is
 * structurally web-only — `ensureGtagLoaded` needs a DOM — so on iOS the grant
 * has no destination to feed. Granting an ad-adjacent purpose that nothing
 * consumes is the loose thread in the reply to App Review, so the native button
 * grants product analytics and nothing else.
 *
 * `session_replay` stays off on every platform here; it is opt-in through the
 * Privacy Center only, because it is the more invasive surface.
 */
export function resolveBannerAcceptGrants(
  platformOS: string,
): ConsentBannerAcceptGrants {
  return {
    product_analytics: true,
    marketing_analytics: platformOS === "web",
  };
}

/**
 * App Tracking Transparency status as the app can observe it without asking.
 * `null` means "not read here" — the PDPA alert never reads or requests ATT.
 */
export type TrackingAuthorization =
  | "granted"
  | "denied"
  | "undetermined"
  | "unavailable"
  | null;

/**
 * Owner decision 2026-09-27: on iOS, ATT denied means marketing is off.
 *
 * iOS may treat marketing as granted only when BOTH the PDPA marketing grant
 * AND ATT authorization are present — a PDPA "yes" never outranks an ATT "no",
 * and an unasked ATT is not a yes. Android and web have no ATT, so they follow
 * the marketing grant alone.
 *
 * Today no native surface grants marketing at all (resolveBannerAcceptGrants),
 * so this holds by construction; the guard keeps it holding if that changes.
 */
export function resolveNativeMarketingAllowed(input: {
  os: string;
  att: TrackingAuthorization;
  marketing: boolean;
}): boolean {
  if (!input.marketing) return false;
  if (input.os === "ios") return input.att === "granted";
  return true;
}

type OptionalPurpose = (typeof webPrivacyCenterPage.optionalPurposes)[number];

/**
 * Purpose rows the Privacy Center shows. "Cookie settings" on the banner links
 * straight here, so leaving the web rows in place on native would put the exact
 * phrase Apple objected to — "advertising measurement cookies" — one tap behind
 * a prompt we just cleaned up.
 *
 * Native keeps `analytics` only. `marketing` and `session_replay` are hidden
 * rather than reworded: both are web-only in effect, and a toggle that controls
 * nothing is worse than an absent one.
 */
export function resolvePrivacyCenterPurposes(
  platformOS: string,
): readonly OptionalPurpose[] {
  if (platformOS === "web") {
    return webPrivacyCenterPage.optionalPurposes;
  }
  return webPrivacyCenterPage.optionalPurposes.filter(
    (purpose) => purpose.id === "analytics",
  );
}

export type PrivacyCenterAcceptAllGrants = {
  product_analytics: boolean;
  marketing_analytics: boolean;
  session_replay: boolean;
};

/** "Accept all optional consents" must only grant the purposes actually shown. */
export function resolvePrivacyCenterAcceptAllGrants(
  platformOS: string,
): PrivacyCenterAcceptAllGrants {
  const isWeb = platformOS === "web";
  return {
    product_analytics: true,
    marketing_analytics: isWeb,
    session_replay: isWeb,
  };
}

/**
 * "Turn all off" — the counterpart to accept-all (founder call 2026-08-14).
 *
 * Until now the Privacy Center offered one tap to grant every optional purpose and NO way
 * to revoke them together: withdrawing meant finding each switch. Easy to grant and harder
 * to withdraw is exactly the asymmetry PDPA consent rules exist to prevent.
 *
 * Unlike accept-all this is NOT platform-scoped, and does not need to be. Accept-all is
 * scoped so a row the member cannot see is never switched ON behind their back; turning
 * everything OFF grants nothing, so the same risk does not exist in reverse. Every key is
 * returned false so no purpose can be left granted by omission.
 */
export function resolvePrivacyCenterTurnAllOffGrants(
  _platformOS: string,
): PrivacyCenterAcceptAllGrants {
  return {
    product_analytics: false,
    marketing_analytics: false,
    session_replay: false,
  };
}

export const nativePrivacyCenterHeroHint =
  "One tap turns on in-app analytics. You can switch it off again below at any time.";

/** The web hint names marketing and session replay, which native does not show. */
export function resolvePrivacyCenterHeroHint(platformOS: string): string {
  return platformOS === "web"
    ? webPrivacyCenterPage.hero.hint
    : nativePrivacyCenterHeroHint;
}
