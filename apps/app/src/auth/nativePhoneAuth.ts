import type { PhoneOtpConfirmation } from "@mobile/auth/firebasePhoneAuth";
import { PHONE_OTP_NO_CREDENTIAL_MESSAGE } from "@mobile/auth/phoneOtpMessages";
import { isOtpCodeExpiredError } from "@mobile/auth/authSendErrorKind";
import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import { loadNativeFirebaseAuth } from "@mobile/auth/nativeFirebaseAuthModule";

/**
 * #1782 — re-exported so existing callers keep one import, but the identity now
 * lives in the shared seam. Phone was never the only path through RNFB: native
 * Google fails on the identical lookup, so a phone-specific message was already
 * the wrong shape for the failure it described.
 */
export { NATIVE_FIREBASE_AUTH_UNAVAILABLE_MESSAGE as NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE } from "@mobile/auth/nativeFirebaseAuthModule";

export const NATIVE_PHONE_OTP_MISSING_VERIFICATION_ID_MESSAGE =
  "Phone OTP confirmation is missing verificationId.";

const PLAY_INTEGRITY_PHONE_AUTH_CODES = new Set([
  "auth/app-not-authorized",
  "auth/missing-client-identifier",
  "auth/invalid-app-credential",
]);

/**
 * True when Firebase phone send failed because Play Integrity / app attestation
 * could not authorize the binary. Sideloaded preview APKs and some devices
 * (e.g. Solana Seeker DICE attestation failures) hit this path; the browser
 * reCAPTCHA flow can still succeed.
 */
export function isPlayIntegrityPhoneAuthFailure(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && PLAY_INTEGRITY_PHONE_AUTH_CODES.has(code)) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  const lower = message.toLowerCase();
  return (
    lower.includes("play_integrity") ||
    lower.includes("play integrity") ||
    lower.includes("not authorized to use firebase authentication")
  );
}

/**
 * Native phone OTP via @react-native-firebase/auth. Play Integrity is the
 * default app verification; when it fails (sideload / Seeker attestation), we
 * force the browser reCAPTCHA flow once and retry. The RNFB module is loaded
 * lazily so web bundles and the unit runner never touch the native module, and
 * a binary without it fails with a clear message instead of a crash.
 */
export function sendNativePhoneOtp(
  phoneE164: string,
): Promise<PhoneOtpConfirmation> {
  return runAuthProviderLifecycle(() => sendNativePhoneOtpOnce(phoneE164));
}

async function sendNativePhoneOtpOnce(
  phoneE164: string,
): Promise<PhoneOtpConfirmation> {
  // Unguarded on purpose: the shared seam already throws the coded,
  // reason-tagged error, and re-catching it here is exactly what erased the
  // discriminator in #1782. signInWithPhoneNumber's own (async) auth errors pass
  // through untouched below.
  const { rnfbAuth, auth } = await loadNativeFirebaseAuth();

  try {
    const confirmation = await rnfbAuth.signInWithPhoneNumber(auth, phoneE164);
    return Object.assign(confirmation, { phoneE164 });
  } catch (error) {
    if (!isPlayIntegrityPhoneAuthFailure(error)) {
      throw error;
    }

    // Modular AuthSettings typings omit forceRecaptchaFlowForTesting; the
    // native Settings object exposes it (see RNFB Auth Settings.ts).
    const settings = auth.settings as unknown as {
      forceRecaptchaFlowForTesting: boolean;
    };
    settings.forceRecaptchaFlowForTesting = true;
    try {
      const confirmation = await rnfbAuth.signInWithPhoneNumber(
        auth,
        phoneE164,
      );
      return Object.assign(confirmation, { phoneE164 });
    } finally {
      settings.forceRecaptchaFlowForTesting = false;
    }
  }
}

function e164Digits(value: string): string {
  return value.replace(/\D/g, "");
}

function samePhoneE164(left: string, right: string): boolean {
  const a = e164Digits(left);
  const b = e164Digits(right);
  return a.length >= 8 && a === b;
}

async function idTokenIfCurrentUserMatchesPhone(
  auth: {
    currentUser?: {
      phoneNumber?: string | null;
      getIdToken?: () => Promise<string>;
    } | null;
  },
  expectedE164: string | null | undefined,
): Promise<string | null> {
  if (typeof expectedE164 !== "string" || expectedE164.trim().length === 0) {
    return null;
  }
  const user = auth.currentUser;
  const signedPhone =
    typeof user?.phoneNumber === "string" ? user.phoneNumber : "";
  if (!user || !samePhoneE164(signedPhone, expectedE164)) {
    return null;
  }
  if (typeof user.getIdToken !== "function") {
    return null;
  }
  return user.getIdToken();
}

/**
 * Confirms a native phone OTP using the JS confirmation's verificationId.
 *
 * Do not call `confirmation.confirm()` on iOS: RNFB's native
 * `confirmationResultConfirm` rebuilds the credential from NSUserDefaults
 * (`authVerificationID`) instead of the JS verificationId. When that key is
 * missing, ObjC can hard-crash outside the JS try/catch (app dies after OTP).
 *
 * Android Play Services can Instant-Verify / SMS-Retrieve and
 * `signInWithCredential` inside RNFB *before* JS runs confirm. A second
 * confirm then throws `auth/session-expired` (#2083). If currentUser is
 * already that same E.164, reuse its ID token.
 */
export function confirmNativePhoneOtp(
  confirmation: PhoneOtpConfirmation,
  code: string,
): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(() =>
    confirmNativePhoneOtpOnce(confirmation, code),
  );
}

async function confirmNativePhoneOtpOnce(
  confirmation: PhoneOtpConfirmation,
  code: string,
): Promise<{ idToken: string }> {
  const verificationId =
    typeof confirmation.verificationId === "string"
      ? confirmation.verificationId.trim()
      : "";
  if (!verificationId) {
    throw new Error(NATIVE_PHONE_OTP_MISSING_VERIFICATION_ID_MESSAGE);
  }

  const { rnfbAuth, auth } = await loadNativeFirebaseAuth();
  const already = await idTokenIfCurrentUserMatchesPhone(
    auth,
    confirmation.phoneE164,
  );
  if (already) {
    return { idToken: already };
  }

  const phoneCredential = rnfbAuth.PhoneAuthProvider.credential(
    verificationId,
    code,
  );
  try {
    const userCredential = await rnfbAuth.signInWithCredential(
      auth,
      phoneCredential,
    );
    if (
      !userCredential?.user ||
      typeof userCredential.user.getIdToken !== "function"
    ) {
      throw new Error(PHONE_OTP_NO_CREDENTIAL_MESSAGE);
    }

    const idToken = await userCredential.user.getIdToken();
    return { idToken };
  } catch (error) {
    if (isOtpCodeExpiredError(error)) {
      const recovered = await idTokenIfCurrentUserMatchesPhone(
        auth,
        confirmation.phoneE164,
      );
      if (recovered) {
        return { idToken: recovered };
      }
    }
    throw error;
  }
}
