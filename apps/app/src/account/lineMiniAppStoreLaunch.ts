/**
 * #2116 — LINE mini-app homepage: announce App Store + Google Play and get
 * members to attach a store-app identifier before they download.
 *
 * Phone OTP is the identifier that already works on the live app. Email +
 * password is the second path: attach while signed in here, then email-login
 * on the store app without minting a second account.
 */

export const APP_STORE_LISTING_URL = "https://apps.apple.com/app/id6795988412";
export const PLAY_STORE_LISTING_URL =
  "https://play.google.com/store/apps/details?id=co.gogocash.app";

export const lineMiniAppStoreLaunchTitle =
  "GoGoCash is on the App Store and Google Play";
export const lineMiniAppStoreLaunchBody =
  "Download the app now on the App Store or Google Play. Before you download, link a phone number or an email and password so you can sign in with the same account and cashback.";
export const lineMiniAppStoreLaunchAppStoreAction = "Get it on the App Store";
export const lineMiniAppStoreLaunchPlaySoon = "Get it on Google Play";
export const lineMiniAppStoreLaunchPhoneAction = "Link Phone Number";
export const lineMiniAppStoreLaunchEmailAction =
  "Link email and create a password";
export const lineMiniAppStoreLaunchReadyTitle =
  "You're ready for the GoGoCash app";
export const lineMiniAppStoreLaunchReadyBody =
  "Sign in on the app with your linked phone number or email. Same account, same cashback.";

function hasTrimmedValue(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Show only inside the LINE mini-app runtime. Native and ordinary mobile web
 * stay unchanged. Play is live — the card advertises both store listings.
 */
export function shouldShowLineMiniAppStoreLaunch(input: {
  inLineMiniApp: boolean;
}): boolean {
  return input.inLineMiniApp;
}

export function lineMiniAppHasStoreSignInIdentifier(input: {
  phone: string | null | undefined;
  hasEmailPassword?: boolean;
}): boolean {
  return hasTrimmedValue(input.phone) || input.hasEmailPassword === true;
}
