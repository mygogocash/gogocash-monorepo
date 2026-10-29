import {
  type ConfirmPhoneOtpOptions,
  PHONE_OTP_NO_CREDENTIAL_MESSAGE,
  type PhoneOtpConfirmation,
} from "@mobile/auth/firebasePhoneAuth";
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
  // #3665: the device's sign-in for this number before the request, read once
  // and kept for the Play Integrity retry below.
  const priorPhoneSignIn = await readPriorPhoneSignIn(auth, phoneE164);

  try {
    const confirmation = await rnfbAuth.signInWithPhoneNumber(auth, phoneE164);
    return Object.assign(confirmation, { phoneE164, priorPhoneSignIn });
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
      return Object.assign(confirmation, { phoneE164, priorPhoneSignIn });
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

/**
 * #2816: how recent the device's Firebase phone sign-in must be for its token
 * to be sent instead of a sign-in with the code the member typed. The API
 * accepts a sign-in that reaches an account through its number only for five
 * minutes after it was made (`auth_time` survives token refreshes), so an
 * older sign-in kept on the device would be refused there.
 */
const PHONE_SIGN_IN_REUSE_MAX_AGE_SECONDS = 120;

type NativePhoneUser = {
  phoneNumber?: string | null;
  getIdTokenResult?: (forceRefresh?: boolean) => Promise<{
    token?: unknown;
    claims?: { auth_time?: unknown; iat?: unknown } | null;
  }>;
};

type ExistingPhoneSignIn =
  | { kind: "fresh"; idToken: string; authTime: number }
  | { kind: "stale" }
  | { kind: "none" };

/**
 * #3665: the device's Firebase sign-in for this number as it stands before a
 * code is requested: its `auth_time` claim, read without a forced refresh.
 * `{ authTime: null }` when the device holds none for this number, and
 * undefined when the claim cannot be read, so no recovery is accepted later.
 */
async function readPriorPhoneSignIn(
  auth: { currentUser?: NativePhoneUser | null },
  phoneE164: string,
): Promise<{ authTime: number | null } | undefined> {
  const user = auth.currentUser;
  const signedPhone =
    typeof user?.phoneNumber === "string" ? user.phoneNumber : "";
  if (!user || !samePhoneE164(signedPhone, phoneE164)) {
    return { authTime: null };
  }
  if (typeof user.getIdTokenResult !== "function") {
    return undefined;
  }
  try {
    const result = await user.getIdTokenResult();
    const authTime = result?.claims?.auth_time;
    return typeof authTime === "number" ? { authTime } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The device's current Firebase sign-in for this number, if any, and whether
 * it is recent enough to reuse. Its age is `iat - auth_time` of a token
 * refreshed now. Both are Firebase's clock, so a wrong device clock cannot
 * make an old sign-in look new. A claim that is not a number, or an age below
 * zero, is never reused, and never signed out either.
 */
async function existingPhoneSignIn(
  auth: { currentUser?: NativePhoneUser | null },
  expectedE164: string | null | undefined,
): Promise<ExistingPhoneSignIn> {
  if (typeof expectedE164 !== "string" || expectedE164.trim().length === 0) {
    return { kind: "none" };
  }
  const user = auth.currentUser;
  const signedPhone =
    typeof user?.phoneNumber === "string" ? user.phoneNumber : "";
  if (!user || !samePhoneE164(signedPhone, expectedE164)) {
    return { kind: "none" };
  }
  if (typeof user.getIdTokenResult !== "function") {
    return { kind: "none" };
  }
  let token = "";
  let claims: { auth_time?: unknown; iat?: unknown } | null | undefined;
  try {
    const result = await user.getIdTokenResult(true);
    token = typeof result?.token === "string" ? result.token : "";
    claims = result?.claims;
  } catch {
    return { kind: "none" };
  }
  const authTime = claims?.auth_time;
  const issuedAt = claims?.iat;
  if (!token || typeof authTime !== "number" || typeof issuedAt !== "number") {
    return { kind: "none" };
  }
  const ageSeconds = issuedAt - authTime;
  if (0 <= ageSeconds && ageSeconds <= PHONE_SIGN_IN_REUSE_MAX_AGE_SECONDS) {
    return { kind: "fresh", idToken: token, authTime };
  }
  if (ageSeconds > PHONE_SIGN_IN_REUSE_MAX_AGE_SECONDS) {
    return { kind: "stale" };
  }
  return { kind: "none" };
}

/**
 * #3665: true when a recovered sign-in is newer than the one this device held
 * for the number when the code was requested. Both are Firebase `auth_time`
 * claims, so the device clock plays no part.
 */
function signedInSinceSend(
  authTime: number,
  prior: { authTime: number | null } | undefined,
): boolean {
  if (!prior) return false;
  return prior.authTime === null || authTime > prior.authTime;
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
 * already that same E.164 and signed in at most two minutes ago, reuse its ID
 * token. An older sign-in for that number is signed out and the typed code
 * makes a new one (#2816).
 *
 * #3665: with `freshSignIn` the typed code always signs in, even when the
 * device holds a sign-in for this number made in the last two minutes, so a
 * wrong code is never covered by an earlier sign-in. After auth/session-expired
 * only a sign-in for this number whose auth_time is newer than the one the
 * device held when the code was requested stands in (Android auto-verify). The
 * older-sign-in sign out is unchanged, and so is the recovery without
 * `freshSignIn`.
 */
export function confirmNativePhoneOtp(
  confirmation: PhoneOtpConfirmation,
  code: string,
  options: ConfirmPhoneOtpOptions = {},
): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(() =>
    confirmNativePhoneOtpOnce(confirmation, code, options),
  );
}

async function confirmNativePhoneOtpOnce(
  confirmation: PhoneOtpConfirmation,
  code: string,
  options: ConfirmPhoneOtpOptions,
): Promise<{ idToken: string }> {
  const verificationId =
    typeof confirmation.verificationId === "string"
      ? confirmation.verificationId.trim()
      : "";
  if (!verificationId) {
    throw new Error(NATIVE_PHONE_OTP_MISSING_VERIFICATION_ID_MESSAGE);
  }

  const { rnfbAuth, auth } = await loadNativeFirebaseAuth();
  const existing = await existingPhoneSignIn(auth, confirmation.phoneE164);
  if (existing.kind === "fresh" && !options.freshSignIn) {
    return { idToken: existing.idToken };
  }
  if (existing.kind === "stale") {
    // #2816: an old sign-in for this number is still on the device. The API
    // would refuse its token, so sign it out and use the typed code instead.
    await rnfbAuth.signOut(auth).catch(() => undefined);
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
      const recovered = await existingPhoneSignIn(auth, confirmation.phoneE164);
      if (
        recovered.kind === "fresh" &&
        (!options.freshSignIn ||
          signedInSinceSend(recovered.authTime, confirmation.priorPhoneSignIn))
      ) {
        return { idToken: recovered.idToken };
      }
    }
    throw error;
  }
}
