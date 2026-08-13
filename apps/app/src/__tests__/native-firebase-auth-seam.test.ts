import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #1782 — RNFB reachability is a single point of failure for EVERY native sign-in
 * path: phone OTP mints its credential through it, and so does native Google.
 * Before this seam existed, three call sites each resolved the module with their
 * own try/catch and threw their own bare string, which produced two defects:
 *
 *   1. PostHog got an untyped `Error` with no fingerprint (this issue's title).
 *   2. The phone path told members to "Sign in with Google" while Google was
 *      failing on the identical lookup one function away.
 *
 * These tests pin the seam itself: one identity, and a probe the UI can gate on.
 */

const rnfbState = vi.hoisted(() => ({ available: true }));
const captureHandledException = vi.hoisted(() => vi.fn());

vi.mock("@mobile/observability/client", () => ({ captureHandledException }));

vi.mock("@react-native-firebase/auth", () => ({
  getAuth: () => {
    if (!rnfbState.available) {
      throw Object.assign(new Error("No Firebase App '[DEFAULT]' has been created"), {
        code: "app/no-app",
      });
    }
    return { kind: "rnfb-auth" };
  },
}));

describe("native Firebase auth seam (#1782)", () => {
  beforeEach(async () => {
    vi.resetModules();
    rnfbState.available = true;
    captureHandledException.mockReset();
    const { resetNativeFirebaseAuthProbeForTests } = await import(
      "@mobile/auth/nativeFirebaseAuthModule"
    );
    resetNativeFirebaseAuthProbeForTests();
  });

  it("resolves the module and the default app when the binary can reach RNFB", async () => {
    const { loadNativeFirebaseAuth } = await import(
      "@mobile/auth/nativeFirebaseAuthModule"
    );

    const { auth } = await loadNativeFirebaseAuth();

    expect(auth).toEqual({ kind: "rnfb-auth" });
  });

  it("throws one coded, reason-tagged error when the default app is unreachable", async () => {
    rnfbState.available = false;
    const { loadNativeFirebaseAuth } = await import(
      "@mobile/auth/nativeFirebaseAuthModule"
    );
    const {
      NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
      nativeFirebaseAuthUnavailableReason,
    } = await import("@mobile/auth/authSendErrorKind");

    const error = await loadNativeFirebaseAuth().catch(
      (thrown: unknown) => thrown,
    );

    expect((error as { code?: string }).code).toBe(
      NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
    );
    expect(nativeFirebaseAuthUnavailableReason(error)).toBe(
      "default-app-missing",
    );
    expect((error as Error & { cause?: unknown }).cause).toMatchObject({
      code: "app/no-app",
      message: "No Firebase App '[DEFAULT]' has been created",
    });
  });

  describe("probeNativeFirebaseAuth", () => {
    it("reports null when native sign-in is reachable", async () => {
      const { probeNativeFirebaseAuth } = await import(
        "@mobile/auth/nativeFirebaseAuthModule"
      );

      await expect(probeNativeFirebaseAuth()).resolves.toBeNull();
    });

    it("reports the reason instead of rejecting, so a UI gate cannot crash the sign-in screen", async () => {
      rnfbState.available = false;
      const { probeNativeFirebaseAuth } = await import(
        "@mobile/auth/nativeFirebaseAuthModule"
      );

      // Resolves — never rejects. A gate that throws would take down the very
      // screen it exists to protect.
      await expect(probeNativeFirebaseAuth()).resolves.toBe(
        "default-app-missing",
      );
    });

    /*
     * Gating the UI on the probe would otherwise LOSE observability: the Google
     * button quietly vanishes, and a member who never tries phone OTP produces no
     * occurrence at all — removing the one signal #1782 still needs to identify
     * the affected build. The probe reports itself, so a broken build announces
     * itself on first sight of the sign-in screen.
     */
    it("reports a failed probe to Error Tracking without waiting for a member to try signing in", async () => {
      rnfbState.available = false;
      const { probeNativeFirebaseAuth } = await import(
        "@mobile/auth/nativeFirebaseAuthModule"
      );

      await probeNativeFirebaseAuth();
      // The report is fire-and-forget behind a dynamic import.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(captureHandledException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          feature: "native-firebase-auth",
          step: "availability-probe",
          $exception_fingerprint: "native_firebase_auth_unavailable",
          native_cause_code: "app/no-app",
          native_cause_name: "Error",
          reason: "default-app-missing",
        }),
      );
    });

    it("stays silent on a healthy binary", async () => {
      const { probeNativeFirebaseAuth } = await import(
        "@mobile/auth/nativeFirebaseAuthModule"
      );

      await probeNativeFirebaseAuth();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(captureHandledException).not.toHaveBeenCalled();
    });

    it("reports once per session, not once per caller", async () => {
      rnfbState.available = false;
      const { probeNativeFirebaseAuth } = await import(
        "@mobile/auth/nativeFirebaseAuthModule"
      );

      await Promise.all([
        probeNativeFirebaseAuth(),
        probeNativeFirebaseAuth(),
        probeNativeFirebaseAuth(),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The promise cache is what bounds this. Without it, every render that
      // consulted the gate would emit another occurrence.
      expect(captureHandledException).toHaveBeenCalledTimes(1);
    });

    it("resolves once and shares it, so concurrent mount callers do not each pay a native lookup", async () => {
      const { probeNativeFirebaseAuth } = await import(
        "@mobile/auth/nativeFirebaseAuthModule"
      );

      const [a, b, c] = await Promise.all([
        probeNativeFirebaseAuth(),
        probeNativeFirebaseAuth(),
        probeNativeFirebaseAuth(),
      ]);

      expect([a, b, c]).toEqual([null, null, null]);
      // Same promise identity — the cache holds the in-flight promise, not just
      // the settled value, so a burst during mount collapses into one resolution.
      expect(probeNativeFirebaseAuth()).toBe(probeNativeFirebaseAuth());
    });
  });

  /*
   * The consequence that matters for members: phone OTP and native Google must
   * report the SAME identity, because they fail together. If these ever diverge,
   * one path can start recommending the other as a remedy again.
   */
  it("gives phone OTP the shared failure identity", async () => {
    rnfbState.available = false;
    const { nativeFirebaseAuthUnavailableReason } = await import(
      "@mobile/auth/authSendErrorKind"
    );
    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    const phoneError = await sendNativePhoneOtp("+66999999999").catch(
      (thrown: unknown) => thrown,
    );

    expect(nativeFirebaseAuthUnavailableReason(phoneError)).toBe(
      "default-app-missing",
    );
    expect((phoneError as Error).message).toBe(
      "Native Firebase sign-in is unavailable in this build.",
    );
  });
});
