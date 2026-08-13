import {
  NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
  type NativeFirebaseAuthUnavailableReason,
} from "@mobile/auth/authSendErrorKind";

/**
 * The single seam through which every native sign-in path reaches
 * @react-native-firebase/auth.
 *
 * #1782 — three call sites (phone send, phone confirm, native Google) each
 * resolved the module with their own try/catch and threw their own bare-string
 * message. That is why the issue arrived as an untyped `Error`, and why the
 * member-facing copy for one path could contradict the state of another: phone
 * told members to use Google, while Google was failing on the identical lookup
 * one function away.
 *
 * RNFB reachability is a single point of failure for ALL native sign-in, so it
 * gets exactly one implementation, one error identity, and one probe.
 */

export const NATIVE_FIREBASE_AUTH_UNAVAILABLE_MESSAGE =
  "Native Firebase sign-in is unavailable in this build.";

type RnfbAuthModule = typeof import("@react-native-firebase/auth");
type RnfbAuth = ReturnType<RnfbAuthModule["getAuth"]>;

export type NativeFirebaseAuthHandle = {
  rnfbAuth: RnfbAuthModule;
  auth: RnfbAuth;
};

const SAFE_NATIVE_CAUSE_TOKEN = /^[A-Za-z][A-Za-z0-9_./:-]{0,127}$/;

function unavailable(
  reason: NativeFirebaseAuthUnavailableReason,
  cause: unknown,
): Error {
  return Object.assign(new Error(NATIVE_FIREBASE_AUTH_UNAVAILABLE_MESSAGE), {
    cause,
    code: NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
    reason,
  });
}

function nativeCauseContext(error: unknown): Record<string, string> {
  const cause = (error as { cause?: unknown } | null)?.cause;
  const code = (cause as { code?: unknown } | null)?.code;
  const name = cause instanceof Error ? cause.name : undefined;

  return {
    ...(typeof code === "string" && SAFE_NATIVE_CAUSE_TOKEN.test(code)
      ? { native_cause_code: code }
      : {}),
    ...(typeof name === "string" && SAFE_NATIVE_CAUSE_TOKEN.test(name)
      ? { native_cause_name: name }
      : {}),
  };
}

/**
 * Resolves the module and the default app's auth instance, or throws a coded,
 * reason-tagged error.
 *
 * Two try blocks on purpose: a failed import means the JS module is not in this
 * bundle at all, while a failed getAuth() means it is present but no default
 * Firebase app is reachable. Callers must NOT wrap this in their own catch that
 * discards the reason — that is the defect #1782 was filed for.
 */
export async function loadNativeFirebaseAuth(): Promise<NativeFirebaseAuthHandle> {
  let rnfbAuth: RnfbAuthModule;
  try {
    rnfbAuth = await import("@react-native-firebase/auth");
  } catch (cause) {
    throw unavailable("module-missing", cause);
  }

  let auth: RnfbAuth;
  try {
    auth = rnfbAuth.getAuth();
  } catch (cause) {
    throw unavailable("default-app-missing", cause);
  }

  return { rnfbAuth, auth };
}

/**
 * Cached so the auth screen can gate what it advertises without paying a native
 * module resolution per render. Resolution is idempotent — `getAuth()` returns
 * the existing default-app instance — and on a healthy binary this is work the
 * sign-in tap would do anyway, just earlier.
 *
 * Caches the PROMISE, not the result: concurrent callers during mount share one
 * resolution instead of racing three.
 */
let probe: Promise<NativeFirebaseAuthUnavailableReason | null> | null = null;

/**
 * `null` means native Firebase auth is reachable. A reason means every native
 * sign-in path — phone OTP and Google alike — will fail on this binary.
 *
 * Never rejects: a UI gate that throws would take down the sign-in screen over
 * the very condition it exists to report.
 */
export function probeNativeFirebaseAuth(): Promise<NativeFirebaseAuthUnavailableReason | null> {
  probe ??= loadNativeFirebaseAuth().then(
    () => null,
    (error: unknown) => {
      const reason = (error as { reason?: unknown } | null)?.reason;
      // An unrecognized rejection is still a failed lookup. Report the honest
      // "module loaded, app unreachable" rather than inventing a third state.
      const resolved =
        reason === "module-missing" ? "module-missing" : "default-app-missing";
      reportProbeFailure(error, resolved);
      return resolved;
    },
  );
  return probe;
}

/**
 * The probe must not be silent.
 *
 * Gating the UI on this probe would otherwise LOSE observability: the Google
 * button just quietly vanishes, and if the member never tries phone OTP there is
 * no occurrence at all — exactly the signal #1782 needs in order to identify the
 * affected build. So a failed probe reports itself once per session.
 *
 * This fires without the member touching anything, which is the point: a broken
 * build announces itself on first sight of the sign-in screen instead of waiting
 * for someone to type a phone number. `platform` and `app_version` are stamped by
 * the telemetry client and are what separate Expo Go from a store binary.
 *
 * Dynamically imported so this module stays safe to pull into any bundle, and
 * fire-and-forget because a telemetry failure must never decide whether sign-in
 * renders.
 */
function reportProbeFailure(
  error: unknown,
  reason: NativeFirebaseAuthUnavailableReason,
): void {
  void import("@mobile/observability/client")
    .then(({ captureHandledException }) => {
      captureHandledException(error, {
        feature: "native-firebase-auth",
        step: "availability-probe",
        $exception_fingerprint: "native_firebase_auth_unavailable",
        reason,
        ...nativeCauseContext(error),
      });
    })
    .catch(() => {
      // Telemetry is not allowed to break the sign-in screen.
    });
}

export function resetNativeFirebaseAuthProbeForTests(): void {
  probe = null;
}
