import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";
import {
  isFirebasePopupUnusableCode,
  SocialLinkExternalBrowserRedirectStartedError,
  SocialLinkInAppBrowserError,
} from "@mobile/account/socialLinkInAppBrowser";
import {
  LineLoginNotConfiguredError,
  LineLoginRedirectStartedError,
} from "@mobile/auth/lineLogin";
import {
  SocialLinkError,
  type SocialLinkErrorCode,
} from "@mobile/auth/socialLinkClient";

/**
 * Outcome of one link/unlink attempt, as a code the UI maps to copy.
 *
 * Pure and dependency-light so the mapping — which decides what a member is told
 * after a failed link — is unit-testable without React or a provider SDK.
 */

export type SocialLinkFailureCode =
  | SocialLinkErrorCode
  | "IN_APP_BROWSER"
  | "PROVIDER_NOT_CONFIGURED"
  | "UNSUPPORTED_PLATFORM";

export type SocialLinkOutcome =
  | { status: "cancelled" }
  | { status: "failed"; code: SocialLinkFailureCode }
  | { status: "linked" }
  /** Handoff in flight: LINE login redirect or Safari/Chrome breakout. */
  | { status: "redirecting" }
  | { status: "unlinked" };

/** #4417: the member closed "Confirm it's you": nothing was linked and nothing needs saying. */
export class SocialLinkStepUpClosedError extends Error {
  constructor() {
    super("Social link step 1 closed");
    this.name = "SocialLinkStepUpClosedError";
  }
}

/** Providers signal a dismissed popup/SDK picker with one of these auth codes. */
const PROVIDER_CANCELLED_CODES = new Set([
  "auth/popup-closed-by-user",
  "auth/user-cancelled",
]);

function readErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : "";
}

export function toSocialLinkOutcome(error: unknown): SocialLinkOutcome {
  if (error instanceof SocialLinkStepUpClosedError) {
    return { status: "cancelled" };
  }
  // Ordered before the cancellation check on purpose: the redirect error carries
  // the same `auth/popup-closed-by-user` code (so sign-in callers stop spinning),
  // but a redirect is in-progress work, not an abandoned attempt.
  if (error instanceof LineLoginRedirectStartedError) {
    return { status: "redirecting" };
  }
  if (error instanceof SocialLinkExternalBrowserRedirectStartedError) {
    return { status: "redirecting" };
  }
  if (error instanceof LineLoginNotConfiguredError) {
    return { status: "failed", code: "PROVIDER_NOT_CONFIGURED" };
  }
  if (error instanceof SocialLinkInAppBrowserError) {
    return { status: "failed", code: "IN_APP_BROWSER" };
  }

  const code = readErrorCode(error);
  if (isFirebasePopupUnusableCode(code)) {
    return { status: "failed", code: "IN_APP_BROWSER" };
  }
  if (typeof code === "string" && PROVIDER_CANCELLED_CODES.has(code)) {
    return { status: "cancelled" };
  }
  if (code === FIREBASE_NOT_CONFIGURED_CODE) {
    return { status: "failed", code: "PROVIDER_NOT_CONFIGURED" };
  }
  if (error instanceof SocialLinkError) {
    return { status: "failed", code: error.code };
  }

  return { status: "failed", code: "LINK_FAILED" };
}

/**
 * English copy per failure, resolved through `tc()` at the call site.
 *
 * Each refusal says what the member can actually DO about it — "already linked
 * to another account" and "that is your only sign-in method" need different next
 * steps, and a single generic failure line would hide both.
 */
export const socialLinkFailureCopy: Record<SocialLinkFailureCode, string> = {
  DIFFERENT_ACCOUNT_LINKED:
    "A different account for this provider is already linked. Unlink it first, then try again.",
  IDENTITY_TAKEN:
    "This account is already linked to another GoGoCash profile. Sign in with that profile, or unlink it there first.",
  IN_APP_BROWSER:
    "This sign-in method can't finish in this browser. Open GoGoCash in Safari or Chrome, sign in, then tap Link again.",
  LAST_METHOD:
    "This is the only way you can sign in, so it cannot be unlinked. Add another sign-in method first.",
  LINK_FAILED: "We couldn't finish that just now. Please try again.",
  NOT_LINKED: "That account is not linked to your profile.",
  PRIMARY_METHOD:
    "This is how your account signs in, so it cannot be unlinked. Add another sign-in method first.",
  PROVIDER_MISMATCH:
    "That sign-in method doesn't match this option. Please use the matching option.",
  PROVIDER_NOT_CONFIGURED:
    "This sign-in method isn't available in this build yet. Try another option.",
  PROVIDER_UNAVAILABLE:
    "This sign-in method is temporarily unavailable. Please try again.",
  SESSION_REAUTH_REQUIRED:
    "Your session expired. Sign in again, then link your account.",
  STEP_UP_REQUIRED:
    "For your security, confirm it's you first, then try again.",
  SUPPORT_REQUIRED:
    "For your safety, our support team will confirm it's you before you add a new way to sign in.",
  UNSUPPORTED_PLATFORM:
    "Account linking is available on the GoGoCash website for now. Open your profile there to link this account.",
};
