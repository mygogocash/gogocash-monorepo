import {
  PHONE_OTP_NO_CREDENTIAL_MESSAGE,
  type PhoneOtpConfirmation,
} from "@mobile/auth/firebasePhoneAuth";
import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import {
  NATIVE_PHONE_AUTH_UNAVAILABLE_CODE,
  type NativePhoneAuthUnavailableReason,
} from "@mobile/auth/authSendErrorKind";

export const NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE =
  "Native phone sign-in is unavailable in this build.";

/**
 * #1782 — one message used to cover two unrelated defects (no native module at
 * all vs. a module with no default Firebase app) and carried no code, so the
 * auth screen showed generic retry copy and PostHog filed it as an untyped
 * "Error". The message is unchanged; the code and reason are what make it
 * classifiable. See NativePhoneAuthUnavailableReason for what each one means.
 */
function nativePhoneAuthUnavailable(
  reason: NativePhoneAuthUnavailableReason,
): Error {
  return Object.assign(new Error(NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE), {
    code: NATIVE_PHONE_AUTH_UNAVAILABLE_CODE,
    reason,
  });
}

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
  // Separate try blocks on purpose: a failed import means the module is not in
  // this bundle/binary at all, while a failed getAuth() means it is present but
  // no default Firebase app was initialized. #1782 could not tell those apart.
  // signInWithPhoneNumber's own (async) auth errors pass through untouched.
  let rnfbAuth: typeof import("@react-native-firebase/auth");
  try {
    rnfbAuth = await import("@react-native-firebase/auth");
  } catch {
    throw nativePhoneAuthUnavailable("module-missing");
  }

  let auth: ReturnType<typeof import("@react-native-firebase/auth").getAuth>;
  try {
    auth = rnfbAuth.getAuth();
  } catch {
    throw nativePhoneAuthUnavailable("default-app-missing");
  }

  try {
    return await rnfbAuth.signInWithPhoneNumber(auth, phoneE164);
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
      return await rnfbAuth.signInWithPhoneNumber(auth, phoneE164);
    } finally {
      settings.forceRecaptchaFlowForTesting = false;
    }
  }
}

/**
 * Confirms a native phone OTP using the JS confirmation's verificationId.
 *
 * Do not call `confirmation.confirm()` on iOS: RNFB's native
 * `confirmationResultConfirm` rebuilds the credential from NSUserDefaults
 * (`authVerificationID`) instead of the JS verificationId. When that key is
 * missing, ObjC can hard-crash outside the JS try/catch (app dies after OTP).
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

  let rnfbAuth: typeof import("@react-native-firebase/auth");
  try {
    rnfbAuth = await import("@react-native-firebase/auth");
  } catch {
    throw nativePhoneAuthUnavailable("module-missing");
  }

  let auth: ReturnType<typeof import("@react-native-firebase/auth").getAuth>;
  try {
    auth = rnfbAuth.getAuth();
  } catch {
    throw nativePhoneAuthUnavailable("default-app-missing");
  }

  const phoneCredential = rnfbAuth.PhoneAuthProvider.credential(
    verificationId,
    code,
  );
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
}
