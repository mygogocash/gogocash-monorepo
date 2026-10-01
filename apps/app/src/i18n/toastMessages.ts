import { isMaintenanceError } from "@mobile/api/maintenanceError";

/**
 * Canonical English strings for user-facing error toasts and inline error UI.
 * Pass through tc() at call sites for locale resolution.
 */
export const toastErrorMessages = {
  generic: "Something went wrong. Please try again.",
  copyFailed: "Could not copy. Please try again.",
  requestFailed: "Could not complete your request. Please try again.",
  submitRequestFailed: "Could not submit your request. Please try again.",
  withdrawalFailed: "Could not complete withdrawal. Please try again.",
  cashbackActivationFailed: "Could not activate cashback. Please try again.",
  // #1517 — a blocked checkout open used to say nothing at all. "Please try
  // again" is honest here: the session is kept, so the retry reuses it.
  checkoutOpenFailed: "Could not open checkout. Please try again.",
  signInFailed: "Could not sign in. Please try again.",
  verificationFailed: "Could not complete verification. Please try again.",
  saveEmailFailed: "Could not save your email. Please try again.",
  saveWithdrawalMethodFailed:
    "Could not save your withdrawal method. Please try again.",
  uploadPhotoFailed: "Could not upload photo. Please try again.",
  saveChoiceFailed: "Could not save your choice. Please try again.",
  saveGoGoTrackSettingsFailed:
    "Could not save GoGoTrack settings. Please try again.",
  loadCatalogFailed: "Could not load catalog. Please try again.",
  /**
   * The request never left the device. Deliberately does NOT follow the
   * "Could not <action>. Please try again." shape: naming the action blames a save that
   * was never attempted, and "try again" is useless advice while the connection is down.
   * Approved below so the call-site hygiene rule still covers it.
   */
  connectionFailed: "No connection. Check your internet, then try again.",
  /**
   * #3041 — the API is refusing writes for a maintenance window. Outside the
   * "Could not <action>" shape for the same reason as `connectionFailed`: the
   * action did not fail, it was never allowed to start, and the honest advice
   * is to wait a few minutes. One string for toasts, inline errors and the Shop
   * Now wall, so there is one translation to review. Approved below.
   */
  maintenance:
    "GoGoCash is having a short maintenance break. Please try again in a few minutes.",
} as const;

export type ToastErrorMessage =
  (typeof toastErrorMessages)[keyof typeof toastErrorMessages];

/** Auth OTP send failures — specific actionable copy outside the Could-not pattern. */
export const authSendErrorMessages = {
  // Firebase's abuse backoff can last hours — never promise a short wait.
  rateLimit: "Too many attempts. Please try again later.",
  // Firebase SMS anti-abuse / regional carrier block (auth/error-code:-39,
  // auth/quota-exceeded). Nothing the user did wrong, and no retry count clears
  // it — point at the email path instead of implying they hammered the button.
  smsUnavailable:
    "We can't send SMS codes right now. Please try again later or sign in with email.",
  securityCheck:
    "Security check failed. Please close and reopen the app, then try again.",
  // #990 — Firebase helper / partitioned sessionStorage after a broken redirect.
  redirectStateLost:
    "Sign-in was interrupted. Please try again from this page.",
  invalidPhone: "That phone number doesn't look valid. Check it and try again.",
  unlinkedPhone:
    "We can't sign you in with this phone number yet. Sign in with the method you used when creating your account, then link your phone from Profile > Verify Phone.",
  notConfigured: "Sign-in is temporarily unavailable. Please try again later.",
  // #1782 — this build cannot reach @react-native-firebase/auth, and nothing the
  // member does clears it: there is no web-SDK fallback on native.
  //
  // Corrected from an earlier version that said "Sign in with Google": native
  // Google goes through the SAME RNFB credential path (nativeGoogleAuth), so on
  // an affected binary that advice walked the member through the account picker
  // to an identical dead end. There is no working native method here, so an app
  // update is the only honest remedy — and the Google button is hidden on such a
  // binary (see useNativeFirebaseAuthAvailable) so this copy is not contradicted
  // by a control sitting next to it.
  nativePhoneUnavailable:
    "Sign-in isn't available in this version of the app. Please update GoGoCash from the store, then try again.",
  webOnly:
    "Social sign-in isn't available in the app yet. Open GoGoCash in your web browser to continue.",
  generic: toastErrorMessages.requestFailed,
} as const;

/** Email/password sign-in failures — see emailPasswordAuth.toEmailAuthErrorKind. */
export const authEmailErrorMessages = {
  // One message for wrong-password AND unknown-user: distinct copy would let
  // an attacker probe which emails have accounts. Migrated accounts with no
  // Firebase password credential ALSO land here (they can never type a working
  // password), so the copy points every one of them at the reset link rather
  // than looping them through retries — without revealing which case they hit.
  invalidCredentials:
    "Email or password is incorrect. Try again, or use “Forgot password?” to set a new one.",
  emailInUse: "That email already has an account. Sign in instead.",
  weakPassword: "Password must be at least 6 characters.",
  invalidEmail: "That email doesn't look valid. Check it and try again.",
  // updatePassword on a stale/absent Firebase session (auth/requires-recent-login).
  requiresRecentLogin:
    "For your security, please sign in again before changing your password.",
} as const;

/**
 * Email recovery NOTICES — successful outcomes, not errors, so they sit outside
 * the "Could not … Please try again." house pattern by design.
 */
export const authEmailNoticeMessages = {
  // Deliberately neutral: shown whether or not the email has an account, so a
  // reset request can never confirm which emails exist (enumeration guard).
  resetEmailSent:
    "If that email is registered, we've sent a link to reset your password.",
  /** Mirrors the OTP panel's destination row; the value beside it is masked. */
  resetEmailSentToLabel: "Link sent to",
  /**
   * #1865 — where to look next, and why not to sit on the link.
   *
   * Carries NO expiry figure on purpose: the Firebase reset-link TTL is a
   * console setting that appears nowhere in this repository, so any number here
   * would be copy the product has not agreed to honour. "Only valid for a short
   * time" is the strongest claim the code can actually back.
   */
  resetEmailInboxHint:
    "Check your inbox, then your spam folder. The link is only valid for a short time, so open it as soon as it arrives.",
  /** Sits above the mm:ss gate on the reset control. */
  resetEmailCooldownLabel: "You can request another link in",
  passwordChanged: "Password updated. Use it next time you sign in.",
  /**
   * Reset needs an address before Firebase can send anything.
   *
   * On the reset surface the address field is the only input and the send button
   * stays disabled until it has something, so this is a safety net rather than
   * the normal path. It no longer directs the member back to a field on another
   * surface — that phrasing was the dead end this flow was rebuilt to remove.
   */
  missingEmail: "Enter the email address for your account.",
} as const;

/**
 * Play Integrity refusals on money routes, matched by API error code (like
 * WITHDRAW_METHOD_DUPLICATE). Outside the Could-not pattern on purpose: the
 * remedy is on the device (update Google Play), or waiting out an outage, not
 * repeating the same tap. Mirrors the API's own refusal copy.
 */
export const playIntegrityErrorMessages = {
  deviceNotVerified:
    "We couldn't verify this device. Update Google Play and try again.",
  verificationUnavailable:
    "Device verification is temporarily unavailable. Please try again in a few minutes.",
} as const;

/** Approved messages that intentionally break the "Could not … Please try again." pattern. */
export const approvedNonStandardErrorMessages = [
  authSendErrorMessages.rateLimit,
  authSendErrorMessages.smsUnavailable,
  authSendErrorMessages.securityCheck,
  authSendErrorMessages.redirectStateLost,
  authSendErrorMessages.invalidPhone,
  authSendErrorMessages.unlinkedPhone,
  authSendErrorMessages.notConfigured,
  authSendErrorMessages.nativePhoneUnavailable,
  authSendErrorMessages.webOnly,
  authEmailErrorMessages.invalidCredentials,
  authEmailErrorMessages.emailInUse,
  authEmailErrorMessages.weakPassword,
  authEmailErrorMessages.invalidEmail,
  authEmailErrorMessages.requiresRecentLogin,
  toastErrorMessages.connectionFailed,
  toastErrorMessages.maintenance,
  playIntegrityErrorMessages.deviceNotVerified,
  playIntegrityErrorMessages.verificationUnavailable,
] as const;

/** Validates a user-facing error string follows the house pattern. */
export function isApprovedUserErrorMessage(message: string): boolean {
  if (message === toastErrorMessages.generic) {
    return true;
  }

  if (
    approvedNonStandardErrorMessages.includes(
      message as (typeof approvedNonStandardErrorMessages)[number],
    )
  ) {
    return true;
  }

  return (
    message.startsWith("Could not ") && message.endsWith(" Please try again.")
  );
}

/**
 * Never surface raw API/provider errors in toast or inline error UI.
 *
 * The transport failure is the single exception, and it is not really one: the message
 * returned is OUR string, chosen from the error's `code`, never anything the server or
 * provider wrote. It earns the special case because it is the only failure the member
 * can act on — a request that never left the device is not a failed save, and telling
 * someone to "try again" while they are offline sends them round the same wall.
 *
 * #3041 — the maintenance refusal is the second: also our own string, chosen from the
 * code, and the member can act on it (wait a few minutes) where "Could not <action>"
 * blames an action that was never allowed to start.
 *
 * Everything else keeps the caller's own fallback. In particular a 500 must NOT claim
 * the member is offline: that sends them to check a connection that is working fine.
 */
export function userErrorMessageFromUnknown(
  error: unknown,
  fallback: ToastErrorMessage = toastErrorMessages.generic,
): ToastErrorMessage {
  // Read the shape, do NOT import ApiError: this module is a leaf on purpose — every
  // error surface in the app imports it, and `@mobile/api/client` pulls in analytics,
  // which pulls in consent storage, which imports copy from here. That cycle left
  // module-level constants undefined at import time across a third of the suite.
  // `isMaintenanceError` reads the shape too, and imports only the contracts package.
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "NETWORK_ERROR") {
    return toastErrorMessages.connectionFailed;
  }
  if (isMaintenanceError(error)) {
    return toastErrorMessages.maintenance;
  }
  return fallback;
}
