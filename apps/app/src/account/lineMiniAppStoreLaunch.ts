/**
 * #2116 — LINE mini-app homepage: announce App Store + Google Play and get
 * members to attach a store-app identifier before they download.
 *
 * Phone OTP is the identifier that already works on the live app. Email +
 * password is the second path: attach while signed in here, then email-login
 * on the store app without minting a second account.
 */

import { Platform } from "react-native";

export const APP_STORE_LISTING_URL = "https://apps.apple.com/app/id6795988412";
export const PLAY_STORE_LISTING_URL =
  "https://play.google.com/store/apps/details?id=co.gogocash.app";

export const lineMiniAppStoreLaunchTitle =
  "GoGoCash is on the App Store and Google Play";
export const lineMiniAppStoreLaunchBody =
  "Download the app now on the App Store or Google Play. Before you download, link a phone number or an email and password so you can sign in with the same account and cashback.";
export const lineMiniAppStoreLaunchAppStoreAction = "Apple Store";
export const lineMiniAppStoreLaunchPlaySoon = "Play Store";
export const lineMiniAppStoreLaunchPhoneAction = "Link Phone Number";
export const lineMiniAppStoreLaunchEmailAction =
  "Link email and create a password";
export const lineMiniAppStoreLaunchReadyTitle =
  "You're ready for the GoGoCash app";
export const lineMiniAppStoreLaunchReadyBody =
  "Sign in with your linked phone or email. Same cashback.";

export const LINE_MINI_APP_STORE_LAUNCH_DISMISSED_KEY =
  "gogocash.lineMiniAppStoreLaunchDismissed";

function hasTrimmedValue(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Show only inside the LINE mini-app runtime. Native and ordinary mobile web
 * stay unchanged. Play is live — the card advertises both store listings.
 * Dismissal is persisted per-client once closed.
 */
export function shouldShowLineMiniAppStoreLaunch(input: {
  inLineMiniApp: boolean;
  dismissed?: boolean;
}): boolean {
  return input.inLineMiniApp && input.dismissed !== true;
}

export function lineMiniAppHasStoreSignInIdentifier(input: {
  phone: string | null | undefined;
  hasEmailPassword?: boolean;
}): boolean {
  return hasTrimmedValue(input.phone) || input.hasEmailPassword === true;
}

export function readLineMiniAppStoreLaunchDismissedSync(): boolean {
  try {
    if (Platform.OS === "web") {
      return (
        globalThis.localStorage?.getItem(
          LINE_MINI_APP_STORE_LAUNCH_DISMISSED_KEY,
        ) === "1"
      );
    }
    return false;
  } catch {
    return false;
  }
}

export async function readLineMiniAppStoreLaunchDismissed(): Promise<boolean> {
  try {
    if (Platform.OS === "web") {
      return (
        globalThis.localStorage?.getItem(
          LINE_MINI_APP_STORE_LAUNCH_DISMISSED_KEY,
        ) === "1"
      );
    }
    const secureStore = await import("expo-secure-store");
    return (
      (await secureStore.getItemAsync?.(
        LINE_MINI_APP_STORE_LAUNCH_DISMISSED_KEY,
      )) === "1"
    );
  } catch {
    return false;
  }
}

export async function writeLineMiniAppStoreLaunchDismissed(): Promise<void> {
  try {
    if (Platform.OS === "web") {
      globalThis.localStorage?.setItem(
        LINE_MINI_APP_STORE_LAUNCH_DISMISSED_KEY,
        "1",
      );
      return;
    }
    const secureStore = await import("expo-secure-store");
    await secureStore.setItemAsync?.(
      LINE_MINI_APP_STORE_LAUNCH_DISMISSED_KEY,
      "1",
    );
  } catch {
    // Non-fatal: the card may reappear next launch.
  }
}
