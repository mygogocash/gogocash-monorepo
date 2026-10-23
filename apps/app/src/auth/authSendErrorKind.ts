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
  | "native-sdk-unavailable"
  | "generic";

export const sendErrorCopy: Record<SendErrorKind, string> = {
  "rate-limit": authSendErrorMessages.rateLimit,
  "sms-unavailable": authSendErrorMessages.smsUnavailable,
  "security-check": authSendErrorMessages.securityCheck,
  "redirect-state": authSendErrorMessages.redirectStateLost,
  "invalid-phone": authSendErrorMessages.invalidPhone,
  "unlinked-phone": authSendErrorMessages.unlinkedPhone,
  "not-configured": authSendErrorMessages.notConfigured,
  "native-sdk-unavailable": authSendErrorMessages.nativePhoneUnavailable,
  generic: authSendErrorMessages.generic,
};

export const FIREBASE_NOT_CONFIGURED_CODE = "gogocash/firebase-not-configured";

/**
 * #1782 — the running binary cannot reach @react-native-firebase/auth.
 *
 * This is NOT phone-specific, which is what the first pass at this got wrong.
 * RNFB is the credential path for native phone OTP *and* native Google (see
 * nativeGoogleAuth), and neither has a fallback: the JS SDK needs an
 * ApplicationVerifier native cannot supply, and Google's JS path is blocked by
 * the #1058 referrer lockdown. So on an affected binary there is no working
 * native sign-in method at all, and copy that sends a member from one of these
 * paths to the other is telling them to try a door that is equally locked.
 *
 * Carried as an explicit code so the user copy and the Error Tracking name stop
 * depending on message text, and declared HERE rather than in the loader so the
 * classifier and the auth screen can read it without pulling the native
 * module's graph into the web bundle.
 */
export const NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE =
  "gogocash/native-firebase-auth-unavailable";

/**
 * WHERE the RNFB auth lookup died. #1782 arrived as an untyped `Error` with no
 * fingerprint, which PostHog titled "Error", so nothing about it was actionable.
 *
 * Each value states what was observed, NOT a guessed cause — the two are not the
 * same, and conflating them sends triage after the wrong defect:
 *
 * `module-missing`      — `import("@react-native-firebase/auth")` itself
 *                         rejected, i.e. the JS module is not in this bundle.
 *                         Metro resolves the package from package.json at build
 *                         time, so on a real app binary this should be
 *                         unreachable; seeing it means the bundle was built with
 *                         the package excluded or unresolvable. Defensive.
 * `default-app-missing` — the JS module loaded but `getAuth()` threw, so no
 *                         default Firebase app is reachable. This is the common
 *                         one and it covers SEVERAL causes: Expo Go and dev
 *                         clients (no native module linked, RNFB throws "Native
 *                         module RNFBAppModule not found" here — see
 *                         native-phone-otp.test.ts), a JS update delivered onto
 *                         a runtime built before RNFB landed, and a binary
 *                         prebuilt with no google services file so app.config.js
 *                         omitted the RNFB plugins.
 *
 * Separating those last three needs `platform` and `app_version`, which
 * observability/client.ts already stamps on every `$exception`. Do not read this
 * property as naming a root cause on its own.
 */
export type NativeFirebaseAuthUnavailableReason =
  | "module-missing"
  | "default-app-missing";

const NATIVE_FIREBASE_AUTH_UNAVAILABLE_REASONS = new Set<string>([
  "module-missing",
  "default-app-missing",
]);

/** Reads the discriminator off the thrown error; null when it is not ours. */
export function nativeFirebaseAuthUnavailableReason(
  error: unknown,
): NativeFirebaseAuthUnavailableReason | null {
  const reason = (error as { reason?: unknown } | null)?.reason;
  return typeof reason === "string" &&
    NATIVE_FIREBASE_AUTH_UNAVAILABLE_REASONS.has(reason)
    ? (reason as NativeFirebaseAuthUnavailableReason)
    : null;
}

/**
 * Telemetry context to spread into a phone-auth `captureHandledException`.
 *
 * Lives next to the reader rather than in one screen so every phone-auth surface
 * attaches the discriminator the same way — CustomerProfilePhoneScreen runs its
 * own verify-phone OTP flow and would otherwise have to copy it or ship the
 * untriageable exception #1782 was filed for. Empty for unrelated errors, so it
 * can be spread unconditionally.
 */
export function nativeFirebaseAuthUnavailableContext(error: unknown): {
  reason?: NativeFirebaseAuthUnavailableReason;
} {
  const reason = nativeFirebaseAuthUnavailableReason(error);
  return reason ? { reason } : {};
}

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
  // #1782 — distinct from "not-configured", which is a transient the member can
  // retry out of. This one never clears on this binary, so the copy must send
  // them to a different sign-in method instead of asking them to wait.
  if (code === NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE) {
    return "native-sdk-unavailable";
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

const USER_CANCELLED_AUTH_CODES = new Set([
  "auth/popup-closed-by-user",
  "auth/cancelled-popup-request",
]);

const USER_CANCELLED_AUTH_MESSAGE_PATTERN =
  /popup-closed-by-user|cancelled-popup-request/;

/**
 * True when the member dismissed the sign-in popup themselves
 * (`auth/popup-closed-by-user`) or a newer popup superseded the pending one
 * (`auth/cancelled-popup-request`). That is a user action, not a defect: there
 * is no stack to fix, so it must not become a PostHog Error Tracking issue.
 * Checks `code` first, then falls back to the message because some wrappers
 * only carry the code inside the text ("Firebase: Error (auth/…).").
 */
export function isUserCancelledAuthError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && USER_CANCELLED_AUTH_CODES.has(code)) {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return USER_CANCELLED_AUTH_MESSAGE_PATTERN.test(message);
}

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
  | "security-check"
  | "rate-limit"
  | "code"
  | "code-expired"
  | "network";

const FIREBASE_NETWORK_FAILURE_CODE = "auth/network-request-failed";

/**
 * True when the member's phone could not reach Firebase or the API at all.
 * Reads the shape instead of importing FirebaseLoginExchangeError: this module
 * stays a leaf, and firebaseLogin pulls in the consent storage chain.
 */
function isDeviceNetworkFailure(error: unknown): boolean {
  const shape = error as {
    code?: unknown;
    name?: unknown;
    status?: unknown;
  } | null;
  if (shape?.code === FIREBASE_NETWORK_FAILURE_CODE) {
    return true;
  }
  // exchangeFirebaseIdToken's transport failure: the request never left the
  // phone, so the API sent no status. A 429 or 5xx is the server answering.
  return shape?.name === "FirebaseLoginExchangeError" && shape.status === 0;
}

/**
 * Maps Firebase's user-correctable phone-auth rejections to typed funnel
 * outcomes. These still emit `login_failed`, but must not enter exception
 * tracking; configuration, SDK, exchange, and persistence failures
 * deliberately return null so they remain real exceptions.
 */
export function toExpectedPhoneAuthOutcome(
  error: unknown,
  step: PhoneAuthOperationStep,
): ExpectedPhoneAuthOutcome | null {
  // Founder decision (2026-10-23, option B): a phone that lost its connection
  // mid sign-in has no stack to fix, so it leaves Error Tracking; login_failed
  // still counts it. Persist only touches storage on the phone, so a network
  // code there would be a real defect and stays an exception.
  if (step !== "persist" && isDeviceNetworkFailure(error)) {
    return "network";
  }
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
    // Play Integrity / reCAPTCHA refusals and Firebase SMS rate limits are the
    // same class: provider-side, no stack to fix, already in login_failed.
    if (sendKind === "security-check") {
      return "security-check";
    }
    if (sendKind === "rate-limit") {
      return "rate-limit";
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

/**
 * Stable Error Tracking name for the phone-auth failures that stay exceptions.
 *
 * #1782 — the capture sites passed only `feature`/`step`, so every unexpected
 * phone-auth cause grouped on a minified frame (prod web ships no public source
 * maps, #1373) and PostHog titled the issue "Error". A build with no native
 * Firebase module, a blocked reCAPTCHA domain and a dead exchange were one
 * unresolvable issue.
 *
 * Takes the ALREADY-CLASSIFIED kind rather than the error, so the issue is named
 * for the same kind the member was shown and `login_failed` recorded — one
 * classification, used everywhere, instead of three independent ones that agree
 * only by construction. `SendErrorKind` is a closed set, so this cannot inflate
 * cardinality; every token stays inside `exceptionIdentityKey`'s safe-token
 * pattern and its 64-character budget. `reason` rides along as a property rather
 * than in the key, so the "unavailable" causes share one issue and stay
 * separable by breakdown.
 */
export function phoneAuthExceptionFingerprint(
  step: PhoneAuthOperationStep,
  kind: SendErrorKind,
): string {
  return `phone_otp_${step}_failed:${kind}`;
}
