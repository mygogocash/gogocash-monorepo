/**
 * Sign-in SDKs return to the app on their own URLs and consume them in the
 * AppDelegate, but under Expo 58's scene life cycle Expo also hands every
 * opened URL to the router, whatever the AppDelegate returned. The router would
 * read them as pages and show "not found" in the middle of sign-in.
 */

/** LINE Login on iOS: `line3rdp.<bundle id>://authorize?…` (plugins/withLineIosLogin.js). */
export function isLineSdkCallbackUrl(url: string): boolean {
  return /^line3rdp\.[^:/]+:/i.test(url.trim());
}

/** Firebase Auth's reCAPTCHA / OAuth return: `<encoded app id or reversed client id>://firebaseauth/…`. */
export function isFirebaseAuthCallbackUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/firebaseauth(?:[/?#]|$)/i.test(url.trim());
}

/** Meta's Facebook Login return: `fb<app id>://authorize…`. */
export function isFacebookSdkCallbackUrl(url: string): boolean {
  return /^fb\d+:/i.test(url.trim());
}

export function isNativeAuthCallbackUrl(url: string): boolean {
  return isLineSdkCallbackUrl(url) || isFirebaseAuthCallbackUrl(url) || isFacebookSdkCallbackUrl(url);
}
