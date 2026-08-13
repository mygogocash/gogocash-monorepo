// @vitest-environment happy-dom

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authSettings = vi.hoisted(() => ({ forceRecaptchaFlowForTesting: false }));
const getAuth = vi.fn(() => ({ kind: "rnfb-auth", settings: authSettings }));
const signInWithPhoneNumber = vi.fn();
const signInWithCredential = vi.fn();
const phoneAuthCredential = vi.fn(
  (verificationId: string, code: string) => ({
    providerId: "phone",
    verificationId,
    verificationCode: code,
  }),
);
const rnfbModuleState = vi.hoisted(() => ({ available: true }));

vi.mock("@react-native-firebase/auth", () => ({
  getAuth: () => {
    if (!rnfbModuleState.available) {
      // Simulates a binary without the native module (e.g. an APK built
      // before this feature): RNFB throws when resolving the default app.
      throw new Error("Native module RNFBAppModule not found");
    }
    return getAuth();
  },
  signInWithPhoneNumber: (...args: unknown[]) => signInWithPhoneNumber(...args),
  signInWithCredential: (...args: unknown[]) => signInWithCredential(...args),
  PhoneAuthProvider: {
    credential: (...args: [string, string]) => phoneAuthCredential(...args),
  },
}));

function integrityFailure(code = "auth/app-not-authorized") {
  return Object.assign(
    new Error(
      "This app is not authorized to use Firebase Authentication. [ Invalid app info in play_integrity_token ]"
    ),
    { code }
  );
}

describe("nativePhoneAuth > sendNativePhoneOtp", () => {
  beforeEach(() => {
    vi.resetModules();
    rnfbModuleState.available = true;
    authSettings.forceRecaptchaFlowForTesting = false;
    getAuth.mockClear();
    signInWithPhoneNumber.mockReset();
    signInWithCredential.mockReset();
    phoneAuthCredential.mockClear();
  });

  it("given the RNFB module is present > then delegates to modular signInWithPhoneNumber", async () => {
    const confirmation = { confirm: vi.fn() };
    signInWithPhoneNumber.mockResolvedValue(confirmation);

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66999999999")).resolves.toBe(confirmation);
    expect(signInWithPhoneNumber).toHaveBeenCalledWith(
      { kind: "rnfb-auth", settings: authSettings },
      "+66999999999"
    );
    expect(authSettings.forceRecaptchaFlowForTesting).toBe(false);
  });

  it("given the RNFB native module is missing > then throws the clear unavailable message", async () => {
    rnfbModuleState.available = false;

    const { sendNativePhoneOtp, NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE } = await import(
      "@mobile/auth/nativePhoneAuth"
    );

    // #1782 — deliberately NOT phone-specific any more. Native Google fails on
    // the identical RNFB lookup, so one shared identity is the honest shape; the
    // per-path strings are what let phone advertise Google as a remedy.
    expect(NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE).toBe(
      "Native Firebase sign-in is unavailable in this build."
    );
    await expect(sendNativePhoneOtp("+66999999999")).rejects.toThrow(
      "Native Firebase sign-in is unavailable in this build."
    );
  });

  /*
   * #1782 — the thrown error used to be a bare `Error`, so the auth screen showed
   * generic retry copy (useless: nothing on this binary can make phone OTP work)
   * and PostHog filed it as an untyped issue titled "Error".
   *
   * `default-app-missing` specifically: getAuth() rejecting means the module IS
   * linked but no default Firebase app was initialized — the binary was prebuilt
   * without a google services file, so app.config.js omitted the RNFB plugins.
   * That is a different defect, with a different owner, from the module being
   * absent entirely (Expo Go, or JS delivered onto a pre-RNFB runtime).
   */
  it("given getAuth rejects > then tags the failure as default-app-missing so triage can tell the two builds apart", async () => {
    rnfbModuleState.available = false;

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");
    const {
      NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
      nativeFirebaseAuthUnavailableReason,
    } = await import("@mobile/auth/authSendErrorKind");

    const error = await sendNativePhoneOtp("+66999999999").catch(
      (thrown: unknown) => thrown,
    );

    expect((error as { code?: string }).code).toBe(
      NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
    );
    expect(nativeFirebaseAuthUnavailableReason(error)).toBe("default-app-missing");
  });

  it("tags the same failure on the confirm path, which throws it too", async () => {
    rnfbModuleState.available = false;

    const { confirmNativePhoneOtp } = await import(
      "@mobile/auth/nativePhoneAuth"
    );
    const { nativeFirebaseAuthUnavailableReason } = await import(
      "@mobile/auth/authSendErrorKind"
    );

    const error = await confirmNativePhoneOtp(
      { confirm: vi.fn(), verificationId: "vid-1" },
      "123456",
    ).catch((thrown: unknown) => thrown);

    expect(nativeFirebaseAuthUnavailableReason(error)).toBe("default-app-missing");
  });

  it("given Play Integrity fails (Seeker / sideload) > then retries once with forceRecaptcha", async () => {
    const confirmation = { confirm: vi.fn() };
    signInWithPhoneNumber
      .mockRejectedValueOnce(integrityFailure())
      .mockImplementationOnce(async () => {
        expect(authSettings.forceRecaptchaFlowForTesting).toBe(true);
        return confirmation;
      });

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66634129852")).resolves.toBe(confirmation);
    expect(signInWithPhoneNumber).toHaveBeenCalledTimes(2);
    // Flag cleared after the retry so Play Integrity stays default for other flows.
    expect(authSettings.forceRecaptchaFlowForTesting).toBe(false);
  });

  it("given a non-integrity send failure > then does not force reCAPTCHA or retry", async () => {
    const rateLimited = Object.assign(new Error("blocked"), {
      code: "auth/too-many-requests",
    });
    signInWithPhoneNumber.mockRejectedValueOnce(rateLimited);

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66634129852")).rejects.toMatchObject({
      code: "auth/too-many-requests",
    });
    expect(signInWithPhoneNumber).toHaveBeenCalledTimes(1);
    expect(authSettings.forceRecaptchaFlowForTesting).toBe(false);
  });

  it("given integrity failure and reCAPTCHA retry also fails > then rethrows the retry error", async () => {
    const retryError = Object.assign(new Error("captcha failed"), {
      code: "auth/captcha-check-failed",
    });
    signInWithPhoneNumber
      .mockRejectedValueOnce(integrityFailure("auth/missing-client-identifier"))
      .mockRejectedValueOnce(retryError);

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66634129852")).rejects.toMatchObject({
      code: "auth/captcha-check-failed",
    });
    expect(signInWithPhoneNumber).toHaveBeenCalledTimes(2);
    expect(authSettings.forceRecaptchaFlowForTesting).toBe(false);
  });
});

describe("nativePhoneAuth > confirmNativePhoneOtp", () => {
  beforeEach(() => {
    vi.resetModules();
    rnfbModuleState.available = true;
    getAuth.mockClear();
    signInWithCredential.mockReset();
    phoneAuthCredential.mockClear();
  });

  it("given verificationId on confirmation > then signs in with PhoneAuthProvider credential (not confirmation.confirm)", async () => {
    // RNFB iOS confirmationResultConfirm reads authVerificationID from
    // NSUserDefaults and can hard-crash when that key is missing. Prefer the
    // explicit verificationId from the JS confirmation object.
    const confirm = vi.fn().mockRejectedValue(new Error("confirm() must not be used"));
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("native-phone-id-token") },
    });

    const { confirmNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        { confirm, verificationId: "verification-id-from-send" },
        "654321",
      ),
    ).resolves.toEqual({ idToken: "native-phone-id-token" });

    expect(phoneAuthCredential).toHaveBeenCalledWith(
      "verification-id-from-send",
      "654321",
    );
    expect(signInWithCredential).toHaveBeenCalledWith(
      { kind: "rnfb-auth", settings: authSettings },
      {
        providerId: "phone",
        verificationId: "verification-id-from-send",
        verificationCode: "654321",
      },
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it("given missing verificationId > then throws a clear error instead of calling confirm()", async () => {
    const confirm = vi.fn();

    const { confirmNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp({ confirm }, "654321"),
    ).rejects.toThrow(/verificationId/i);
    expect(confirm).not.toHaveBeenCalled();
    expect(signInWithCredential).not.toHaveBeenCalled();
  });

  it("given sign-in returns no getIdToken > then throws the no-credential message", async () => {
    signInWithCredential.mockResolvedValue({ user: {} });

    const { confirmNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");
    const { PHONE_OTP_NO_CREDENTIAL_MESSAGE } = await import(
      "@mobile/auth/firebasePhoneAuth"
    );

    await expect(
      confirmNativePhoneOtp(
        { confirm: vi.fn(), verificationId: "vid" },
        "111111",
      ),
    ).rejects.toThrow(PHONE_OTP_NO_CREDENTIAL_MESSAGE);
  });

  it("given the RNFB native module is missing > then throws the clear unavailable message", async () => {
    rnfbModuleState.available = false;

    const { confirmNativePhoneOtp, NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        { confirm: vi.fn(), verificationId: "vid" },
        "111111",
      ),
    ).rejects.toThrow(NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE);
  });
});

describe("useFirebasePhoneRecaptcha (native)", () => {
  beforeEach(() => {
    vi.resetModules();
    rnfbModuleState.available = true;
    authSettings.forceRecaptchaFlowForTesting = false;
    signInWithPhoneNumber.mockReset();
  });

  it("given a phone number > then sends the OTP through the RNFB wrapper (no verifier needed)", async () => {
    const confirmation = { confirm: vi.fn() };
    signInWithPhoneNumber.mockResolvedValue(confirmation);

    const { useFirebasePhoneRecaptcha } = await import(
      "@mobile/auth/useFirebasePhoneRecaptcha.native"
    );
    const { result } = renderHook(() => useFirebasePhoneRecaptcha());

    await expect(
      result.current.sendPhoneOtpWithRecaptcha("+66999999999")
    ).resolves.toBe(confirmation);
    expect(result.current.recaptchaModal).toBeNull();
  });
});

describe("platform file resolution (Metro extension-order pitfall)", () => {
  it("the native hook uses .native.ts — a .native.tsx variant loses to the base .ts on Android", async () => {
    // Metro tries platform variants PER EXTENSION in sourceExts order
    // (ts before tsx): for ".ts" it checks .android.ts → .native.ts → .ts.
    // A base .ts therefore beats a .native.tsx sibling, and Android silently
    // bundles the WEB hook — exactly the APK 40 field failure (the web path
    // threw 'Firebase is not configured' on device, 2026-07-10).
    const { existsSync } = await import("node:fs");
    const { resolve, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const authDir = resolve(dirname(fileURLToPath(import.meta.url)), "../auth");

    expect(existsSync(`${authDir}/useFirebasePhoneRecaptcha.native.ts`)).toBe(true);
    expect(existsSync(`${authDir}/useFirebasePhoneRecaptcha.native.tsx`)).toBe(false);
    expect(existsSync(`${authDir}/useFirebasePhoneRecaptcha.web.ts`)).toBe(true);
    expect(existsSync(`${authDir}/useFirebasePhoneRecaptcha.ts`)).toBe(true);
  });
});
