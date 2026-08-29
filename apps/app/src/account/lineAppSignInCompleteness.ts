import { Platform } from "react-native";

import { isLineInAppBrowser } from "@mobile/auth/lineMiniApp";

/**
 * #2112 — LINE mini-app members land on the store-app login screen with no
 * phone. iOS LINE stays off (Guideline 4.8 / Sign in with Apple still off).
 * Android can use the native LINE SDK once that binary ships. Until then —
 * and on iPhone — phone OTP is the identifier they can add today:
 * `/profile/verify-phone` already works inside LINE's webview.
 *
 * Email + password can log them in after they attach it from the homepage or
 * Profile (`POST /auth/link/email-password`). A password with no email still
 * cannot. LINE identities keep a synthetic `line_<id>` uid.
 */

function hasTrimmedValue(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export const lineAppLoginNoticeTitle = "Shopping with us on LINE?";
export const lineAppLoginNoticeBody =
  "If you shop with us on LINE, do not create a new sign-in here. Open the LINE mini-app, go to Profile, tap Link Phone Number, then come back and sign in with that number. You keep the same account and cashback.";

export const lineMiniAppSetupTitle = "Sign in on the GoGoCash app";
export const lineMiniAppSetupBody =
  "Your LINE account has no phone number yet. Link a phone number here, then sign in on the app with that number. You keep this same account and cashback.";
export const lineMiniAppSetupAction = "Link Phone Number";

export function detectLineMiniAppRuntime(
  platformOs: string = Platform.OS,
  userAgent: string | null | undefined = typeof navigator === "undefined"
    ? ""
    : navigator.userAgent,
): boolean {
  return platformOs === "web" && isLineInAppBrowser(userAgent);
}

export function shouldShowLineAppLoginNotice(
  authMode: "login" | "register",
  platformOs: string = Platform.OS,
  userAgent: string | null | undefined = typeof navigator === "undefined"
    ? ""
    : navigator.userAgent,
): boolean {
  // #2133 option C: the duplicate-account warning is for LINE shoppers in
  // LINE's in-app browser / mini-app. Desktop Safari/Chrome stay quiet.
  // Login is the live create-account surface; register still exists as a
  // route, so the same LINE IAB gate applies there.
  if (authMode !== "login" && authMode !== "register") {
    return false;
  }
  return detectLineMiniAppRuntime(platformOs, userAgent);
}

export function shouldPromptLineMiniAppNativeSignInSetup(input: {
  inLineMiniApp: boolean;
  phone: string | null | undefined;
}): boolean {
  if (!input.inLineMiniApp) {
    return false;
  }
  // Phone OTP is the identifier the store app can actually redeem. An email on
  // a LINE-only account is not a Firebase password credential, so it does not
  // unlock native email sign-in. Keep prompting until a number is linked.
  return !hasTrimmedValue(input.phone);
}
