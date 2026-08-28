/**
 * #2116 — LINE mini-app homepage: announce the App Store launch and get
 * members to attach a store-app identifier before they download.
 *
 * Phone OTP is the identifier that already works on the live app. Email +
 * password is the second path: attach while signed in here, then email-login
 * on the store app without minting a second account.
 */

export const APP_STORE_LISTING_URL = "https://apps.apple.com/app/id6795988412";

export const lineMiniAppStoreLaunchTitle = "GoGoCash is on the App Store";
export const lineMiniAppStoreLaunchBody =
  "Download the iPhone app now. Google Play is coming soon. Before you download, link a phone number or an email and password so you can sign in with the same account and cashback.";
export const lineMiniAppStoreLaunchAppStoreAction = "Get it on the App Store";
export const lineMiniAppStoreLaunchPlaySoon = "Coming soon to Google Play";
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
 * Always hidden. The LINE mini-app App Store announcement ("You're ready for
 * the GoGoCash app") was removed from Home after production QA. Keep the card
 * and copy so the launch can be switched back on without rewriting i18n.
 */
export function shouldShowLineMiniAppStoreLaunch(_input: {
  inLineMiniApp: boolean;
}): boolean {
  return false;
}

export function lineMiniAppHasStoreSignInIdentifier(input: {
  phone: string | null | undefined;
  hasEmailPassword?: boolean;
}): boolean {
  return hasTrimmedValue(input.phone) || input.hasEmailPassword === true;
}
