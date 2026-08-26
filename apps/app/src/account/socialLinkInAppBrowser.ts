import { isLineInAppBrowser } from "@mobile/auth/lineMiniApp";

/**
 * Facebook Login (and other OAuth popups) cannot complete inside an embedded
 * browser. Meta refuses Facebook Login from in-app webviews; LINE's LIFF
 * webview is one of those. The Profile "Link with Facebook" path used
 * `signInWithPopup`, which dies here and used to surface the generic
 * "couldn't finish that just now" toast (#2112 follow-up, IMG_1890).
 *
 * Anchored LINE matcher lives in `isLineInAppBrowser`. The others are the
 * common WebView tokens Facebook/Instagram/TikTok inject.
 */
const OTHER_IN_APP_BROWSER_UA =
  /FBAN|FBAV|FB_IAB|Instagram|Twitter|TikTok|BytedanceWebview/i;

export class SocialLinkInAppBrowserError extends Error {
  readonly code = "IN_APP_BROWSER";

  constructor(
    message = "This sign-in method can't finish in this browser. Open GoGoCash in Safari or Chrome, sign in, then tap Link again.",
  ) {
    super(message);
    this.name = "SocialLinkInAppBrowserError";
  }
}

export function isRestrictedInAppBrowser(
  userAgent: string | null | undefined,
): boolean {
  if (!userAgent) {
    return false;
  }
  return (
    isLineInAppBrowser(userAgent) || OTHER_IN_APP_BROWSER_UA.test(userAgent)
  );
}

const FIREBASE_POPUP_UNUSABLE_CODES = new Set([
  "auth/popup-blocked",
  "auth/operation-not-supported-in-this-environment",
]);

export function isFirebasePopupUnusableCode(code: string): boolean {
  return FIREBASE_POPUP_UNUSABLE_CODES.has(code);
}
