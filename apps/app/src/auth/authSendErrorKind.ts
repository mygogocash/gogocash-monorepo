import { authSendErrorMessages } from "@mobile/i18n/toastMessages";

/** OTP-send failures keep the user on the phone step; copy depends on the error kind. */
export type SendErrorKind =
  | "rate-limit"
  | "security-check"
  | "redirect-state"
  | "invalid-phone"
  | "unlinked-phone"
  | "not-configured"
  | "generic";

export const sendErrorCopy: Record<SendErrorKind, string> = {
  "rate-limit": authSendErrorMessages.rateLimit,
  "security-check": authSendErrorMessages.securityCheck,
  "redirect-state": authSendErrorMessages.redirectStateLost,
  "invalid-phone": authSendErrorMessages.invalidPhone,
  "unlinked-phone": authSendErrorMessages.unlinkedPhone,
  "not-configured": authSendErrorMessages.notConfigured,
  generic: authSendErrorMessages.generic,
};

export const FIREBASE_NOT_CONFIGURED_CODE = "gogocash/firebase-not-configured";

const SECURITY_CHECK_CODES = new Set([
  "auth/invalid-app-credential",
  "auth/captcha-check-failed",
  "auth/missing-recaptcha-token",
  "auth/unauthorized-domain",
  // Play Integrity / app attestation (sideload + Seeker DICE failures).
  "auth/app-not-authorized",
  "auth/missing-client-identifier",
]);

export function toSendErrorKind(error: unknown): SendErrorKind {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "auth/too-many-requests") {
    return "rate-limit";
  }
  if (typeof code === "string" && SECURITY_CHECK_CODES.has(code)) {
    return "security-check";
  }
  if (code === "auth/invalid-phone-number") {
    return "invalid-phone";
  }
  if (code === FIREBASE_NOT_CONFIGURED_CODE) {
    return "not-configured";
  }

  const message = error instanceof Error ? error.message : "";
  if (message.includes("Firebase is not configured")) {
    return "not-configured";
  }
  // Firebase helper page / partitioned sessionStorage (#990).
  if (
    message.includes("missing initial state") ||
    message.includes("storage-partitioned")
  ) {
    return "redirect-state";
  }
  // Play Integrity token rejected with a vague code (logcat 17028).
  if (
    message.toLowerCase().includes("play_integrity") ||
    message.toLowerCase().includes("not authorized to use firebase authentication")
  ) {
    return "security-check";
  }

  return "generic";
}

const OTP_INVALID_CODE_ERROR_CODES = new Set([
  "auth/invalid-verification-code",
  "auth/missing-verification-code",
]);

const OTP_CODE_EXPIRED_ERROR_CODE = "auth/code-expired";

/** True when Firebase says the digits are wrong / missing — not expired. */
export function isOtpInvalidCodeError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && OTP_INVALID_CODE_ERROR_CODES.has(code);
}

/** True when the SMS session expired — user must Resend, not retype. */
export function isOtpCodeExpiredError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === OTP_CODE_EXPIRED_ERROR_CODE;
}

/** True only when the failure is genuinely about the entered code / session —
 * anything else (backend exchange, network, session persist) must not blame
 * the input. Includes expired so Profile verify-phone can keep one OTP bucket. */
export function isOtpCodeError(error: unknown): boolean {
  return isOtpInvalidCodeError(error) || isOtpCodeExpiredError(error);
}
