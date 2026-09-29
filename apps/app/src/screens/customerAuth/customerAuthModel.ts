import {
  authSendErrorMessages,
  toastErrorMessages,
} from "@mobile/i18n/toastMessages";
import type { PhoneOtpConfirmation } from "@mobile/auth/firebasePhoneAuth";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { splitWelcomeProviders } from "@mobile/screens/v2/auth/authWelcomeModel";

/*
 * Pure types, constants and formatters for CustomerAuthScreen. Nothing here
 * reads state, touches a provider or runs a side effect.
 */

export const otpResendDurationSeconds = 59;

export type AuthPhase = "phone" | "otp" | "email";
type FirebaseExchangeFailureKind =
  | "account-disabled"
  | "identity-verification"
  | "service-unavailable"
  | "unknown";
export type OtpFailureKind =
  | "code"
  | "code-expired"
  | "link-required"
  | "system"
  | FirebaseExchangeFailureKind;
export type SocialProvider = (typeof webAuthPage.socialProviders)[number];
export type AuthCountry = (typeof webAuthPage.countries)[number];
export type PhoneOtpAttemptSnapshot = {
  countryCode: AuthCountry["code"];
  maskedDestination: string;
  phoneE164: string;
};
export type PhoneOtpAttempt = PhoneOtpAttemptSnapshot & {
  confirmation: PhoneOtpConfirmation | null;
};

export function socialProviderLabel(providerId: string): string {
  switch (providerId) {
    case "google":
      return "Google";
    case "facebook":
      return "Facebook";
    case "apple":
      return "Apple";
    case "microsoft":
      return "Microsoft";
    case "x":
      return "X";
    case "line":
      return "LINE";
    case "telegram":
      return "Telegram";
    default:
      return "this provider";
  }
}

export function formatOtpCountdown(totalSeconds: number) {
  const clampedSeconds = Math.max(0, totalSeconds);
  const minutes = Math.floor(clampedSeconds / 60);
  const seconds = clampedSeconds % 60;

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function getOtpFailureCopy(failure: OtpFailureKind): string {
  switch (failure) {
    case "code":
      return webAuthPage.otp.errorAria;
    case "code-expired":
      return webAuthPage.otp.expiredAria;
    case "link-required":
      return authSendErrorMessages.unlinkedPhone;
    case "account-disabled":
      return "This account is disabled. Contact support.";
    case "identity-verification":
      return "We couldn't verify this sign-in. Please sign in again.";
    case "service-unavailable":
      // Matches the `mobileAuthSignInUnavailable` catalog value verbatim; `tc()`
      // is a reverse lookup on the English string, so a near-miss falls back to
      // English inside a Thai screen.
      return "Sign-in is temporarily unavailable. Please try again later.";
    case "unknown":
      return "We couldn't finish signing you in. Please try again.";
    default:
      return toastErrorMessages.signInFailed;
  }
}

export function createPhoneOtpAttemptSnapshot(
  country: AuthCountry,
  phoneDigits: string,
  phoneE164: string,
): PhoneOtpAttemptSnapshot {
  const maskedDestination =
    phoneDigits.length <= 4
      ? `${country.dialCode} ${phoneDigits}`
      : `${country.dialCode} ${"*".repeat(
          Math.max(2, phoneDigits.length - 4),
        )}${phoneDigits.slice(-4)}`;

  return {
    countryCode: country.code,
    maskedDestination: phoneDigits ? maskedDestination : country.dialCode,
    phoneE164,
  };
}

/** The D11 split under the view model's names (`providers.list` stays whole). */
export function splitWelcomeProviderGroups<T extends { id: string }>(
  list: readonly T[],
): { primaryProviders: T[]; moreProviders: T[] } {
  const { primary, more } = splitWelcomeProviders(list);
  return { primaryProviders: primary, moreProviders: more };
}
