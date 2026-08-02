import { authSendErrorMessages } from "@mobile/i18n/toastMessages";

/** OTP-send failures keep the user on the phone step; copy depends on the error kind. */
export type SendErrorKind =
  | "rate-limit"
  | "sms-unavailable"
  | "security-check"
  | "redirect-state"
  | "invalid-phone"
  | "unlinked-phone"
  | "not-configured"
  | "generic";

export const sendErrorCopy: Record<SendErrorKind, string> = {
  "rate-limit": authSendErrorMessages.rateLimit,
  "sms-unavailable": authSendErrorMessages.smsUnavailable,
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
  // Browser-key HTTP referrer lockdown (#1058) rejecting native JS SDK calls
  // that send an empty Referer. Prefer RNFB on native; map the leftover UX.
  "auth/requests-from-referer-<empty>-are-blocked",
]);

const REFERER_BLOCKED_MESSAGE_PATTERN =
  /requests-from-referer-<empty>-are-blocked/i;

/**
 * Firebase's SMS anti-abuse layer. `-39` is its internal TOO_MANY_ATTEMPTS /
 * quota-exceeded status; the web SDK has no message template for it, so it
 * arrives as the unmapped code `auth/error-code:-39` ("Firebase: Error
 * (auth/error-code:-39)."), and the native SDKs wrap the same status in the
 * message text. It also fires for whole carriers/regions Firebase has
 * temporarily suspended, so it is not necessarily this user's attempt count.
 */
const SMS_UNAVAILABLE_CODES = new Set([
  "auth/error-code:-39",
  "auth/quota-exceeded",
]);
const SMS_UNAVAILABLE_MESSAGE_PATTERN = /error[\s_-]?code:?\s*-?39\b/i;

function isSmsUnavailableError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && SMS_UNAVAILABLE_CODES.has(code)) {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return SMS_UNAVAILABLE_MESSAGE_PATTERN.test(message);
}

export function toSendErrorKind(error: unknown): SendErrorKind {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "auth/too-many-requests") {
    return "rate-limit";
  }
  if (isSmsUnavailableError(error)) {
    return "sms-unavailable";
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
  if (REFERER_BLOCKED_MESSAGE_PATTERN.test(message)) {
    return "security-check";
  }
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

/**
 * Firebase reports an elapsed SMS window under TWO codes, not one.
 *
 * `auth/code-expired` is the documented one. `auth/session-expired` is what the
 * JS SDK actually throws when the `ConfirmationResult`'s verification session
 * outlives its window — same user-visible cause, same remedy, and it carries the
 * byte-identical message "The sms code has expired. Please re-send the
 * verification code to try again."
 *
 * Recognising only the first is why #1283 existed: the second fell through
 * `toExpectedPhoneAuthOutcome` to null, so an ordinary "took too long to type
 * the code" became an Error Tracking issue with an auto-generated fingerprint
 * and a GitHub issue, while the member saw the generic failure copy instead of
 * the Resend affordance.
 */
const OTP_CODE_EXPIRED_ERROR_CODES = new Set([
  "auth/code-expired",
  "auth/session-expired",
]);

/** True when Firebase says the digits are wrong / missing — not expired. */
export function isOtpInvalidCodeError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && OTP_INVALID_CODE_ERROR_CODES.has(code);
}

/** True when the SMS session expired — user must Resend, not retype. */
export function isOtpCodeExpiredError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && OTP_CODE_EXPIRED_ERROR_CODES.has(code);
}

/** True only when the failure is genuinely about the entered code / session —
 * anything else (backend exchange, network, session persist) must not blame
 * the input. Includes expired so Profile verify-phone can keep one OTP bucket. */
export function isOtpCodeError(error: unknown): boolean {
  return isOtpInvalidCodeError(error) || isOtpCodeExpiredError(error);
}

export type PhoneAuthOperationStep =
  | "send"
  | "confirm"
  | "exchange"
  | "persist";

export type ExpectedPhoneAuthOutcome =
  | "invalid-phone"
  | "sms-unavailable"
  | "code"
  | "code-expired";

/**
 * Maps Firebase's user-correctable phone-auth rejections to typed funnel
 * outcomes. These still emit `login_failed`, but must not enter exception
 * tracking; network, configuration, SDK, exchange, and persistence failures
 * deliberately return null so they remain real exceptions.
 */
export function toExpectedPhoneAuthOutcome(
  error: unknown,
  step: PhoneAuthOperationStep,
): ExpectedPhoneAuthOutcome | null {
  if (step === "send") {
    const sendKind = toSendErrorKind(error);
    if (sendKind === "invalid-phone") {
      return "invalid-phone";
    }
    // Firebase SMS quota / regional suspension is a provider-side refusal, not
    // a defect on our side: there is no stack to fix and no repro to chase.
    // `login_failed` still carries the kind, so SMS deliverability stays
    // measurable in the funnel without reopening an Error Tracking issue.
    if (sendKind === "sms-unavailable") {
      return "sms-unavailable";
    }
  }
  if (step !== "confirm") {
    return null;
  }
  if (isOtpCodeExpiredError(error)) {
    return "code-expired";
  }
  if (isOtpInvalidCodeError(error)) {
    return "code";
  }
  return null;
}
