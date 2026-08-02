import { authEmailErrorMessages, authSendErrorMessages } from "@mobile/i18n/toastMessages";

/**
 * Email/password failures keep the user on the email form; copy depends on the
 * kind. Lives apart from emailPasswordAuth.ts so screens can import the copy
 * map statically without pulling firebase/auth into the bundle (same split as
 * authSendErrorKind.ts for the phone flow).
 */
/**
 * Raised by changeEmailPassword when Firebase has no signed-in user. Declared
 * here (firebase-free module) so both the error mapper and the auth module can
 * share it without pulling firebase/auth into the static bundle.
 */
export const NO_CURRENT_USER_CODE = "gogocash/no-current-user";

export type EmailAuthErrorKind =
  | "invalid-credentials"
  | "email-in-use"
  | "weak-password"
  | "invalid-email"
  | "requires-recent-login"
  | "rate-limit"
  | "generic";

/** Screen-facing copy per error kind (rate-limit/generic reuse the OTP copy). */
export const emailAuthErrorCopy: Record<EmailAuthErrorKind, string> = {
  "invalid-credentials": authEmailErrorMessages.invalidCredentials,
  "email-in-use": authEmailErrorMessages.emailInUse,
  "weak-password": authEmailErrorMessages.weakPassword,
  "invalid-email": authEmailErrorMessages.invalidEmail,
  "requires-recent-login": authEmailErrorMessages.requiresRecentLogin,
  "rate-limit": authSendErrorMessages.rateLimit,
  generic: authSendErrorMessages.generic,
};

/**
 * Map Firebase auth errors to screen-facing kinds. Wrong-password and
 * unknown-user deliberately collapse into ONE kind — distinct messages would
 * let an attacker probe which emails have accounts.
 */
export function toEmailAuthErrorKind(error: unknown): EmailAuthErrorKind {
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case "auth/wrong-password":
    case "auth/invalid-credential":
    case "auth/user-not-found":
      return "invalid-credentials";
    case "auth/email-already-in-use":
      return "email-in-use";
    case "auth/weak-password":
      return "weak-password";
    case "auth/invalid-email":
    case "auth/missing-email":
      return "invalid-email";
    // Changing the password on a stale session (or one Firebase never
    // restored) needs a fresh sign-in first — surface that instead of a
    // generic failure so the user knows the fix.
    case "auth/requires-recent-login":
    case NO_CURRENT_USER_CODE:
      return "requires-recent-login";
    case "auth/too-many-requests":
      return "rate-limit";
    default:
      return "generic";
  }
}
