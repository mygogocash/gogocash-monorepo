/**
 * What deleting an account does to a store subscription, per platform.
 *
 * App Review rejected iOS 1.0.12 (49) under guideline 2.3.10 for naming Google
 * Play inside the app (#5116). The iOS app names only the App Store and the
 * web; Android and the web keep naming every store. English is the i18n key:
 * each line has its Thai and Vietnamese in the mobile overlay.
 */
const FAQ_ALL_STORES =
  "No. Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel the subscription first.";
const FAQ_IOS =
  "No. Deleting your GoGoCash account does not cancel App Store or web subscription billing. Manage or cancel the subscription first.";
const WARNING_ALL_STORES =
  "Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel GoGoPass first.";
const WARNING_IOS =
  "Deleting your GoGoCash account does not cancel App Store or web subscription billing. Manage or cancel GoGoPass first.";

/** The membership FAQ answer to "Does account deletion cancel my subscription?". */
export function membershipDeletionFaqAnswer(os: string): string {
  return os === "ios" ? FAQ_IOS : FAQ_ALL_STORES;
}

/** The warning on Delete account while GoGoPass billing is active. */
export function goGoPassDeletionWarning(os: string): string {
  return os === "ios" ? WARNING_IOS : WARNING_ALL_STORES;
}
