// @vitest-environment happy-dom

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authSettings = vi.hoisted(() => ({
  forceRecaptchaFlowForTesting: false,
}));
const authInstance = vi.hoisted(() => ({
  kind: "rnfb-auth" as const,
  settings: authSettings,
  currentUser: null as null | {
    phoneNumber: string | null;
    getIdToken: () => Promise<string>;
    getIdTokenResult?: (forceRefresh?: boolean) => Promise<{
      token: string;
      claims: Record<string, unknown>;
    }>;
  },
}));
const getAuth = vi.fn(() => authInstance);
const signInWithPhoneNumber = vi.fn();
const signInWithCredential = vi.fn();
const signOut = vi.fn(async (..._args: unknown[]) => undefined);
const phoneAuthCredential = vi.fn((verificationId: string, code: string) => ({
  providerId: "phone",
  verificationId,
  verificationCode: code,
}));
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
  signOut: (...args: unknown[]) => signOut(...args),
  PhoneAuthProvider: {
    credential: (...args: [string, string]) => phoneAuthCredential(...args),
  },
}));

function integrityFailure(code = "auth/app-not-authorized") {
  return Object.assign(
    new Error(
      "This app is not authorized to use Firebase Authentication. [ Invalid app info in play_integrity_token ]",
    ),
    { code },
  );
}

describe("nativePhoneAuth > sendNativePhoneOtp", () => {
  beforeEach(() => {
    vi.resetModules();
    rnfbModuleState.available = true;
    authSettings.forceRecaptchaFlowForTesting = false;
    getAuth.mockClear();
    authInstance.currentUser = null;
    signInWithPhoneNumber.mockReset();
    signInWithCredential.mockReset();
    phoneAuthCredential.mockClear();
  });

  it("given the RNFB module is present > then delegates to modular signInWithPhoneNumber", async () => {
    const confirmation = { confirm: vi.fn() };
    signInWithPhoneNumber.mockResolvedValue(confirmation);

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66999999999")).resolves.toBe(
      confirmation,
    );
    expect(confirmation).toMatchObject({ phoneE164: "+66999999999" });
    expect(signInWithPhoneNumber).toHaveBeenCalledWith(
      authInstance,
      "+66999999999",
    );
    expect(authSettings.forceRecaptchaFlowForTesting).toBe(false);
  });

  it("given the RNFB native module is missing > then throws the clear unavailable message", async () => {
    rnfbModuleState.available = false;

    const { sendNativePhoneOtp, NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE } =
      await import("@mobile/auth/nativePhoneAuth");

    // #1782 — deliberately NOT phone-specific any more. Native Google fails on
    // the identical RNFB lookup, so one shared identity is the honest shape; the
    // per-path strings are what let phone advertise Google as a remedy.
    expect(NATIVE_PHONE_AUTH_UNAVAILABLE_MESSAGE).toBe(
      "Native Firebase sign-in is unavailable in this build.",
    );
    await expect(sendNativePhoneOtp("+66999999999")).rejects.toThrow(
      "Native Firebase sign-in is unavailable in this build.",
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
    expect(nativeFirebaseAuthUnavailableReason(error)).toBe(
      "default-app-missing",
    );
  });

  it("tags the same failure on the confirm path, which throws it too", async () => {
    rnfbModuleState.available = false;

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");
    const { nativeFirebaseAuthUnavailableReason } =
      await import("@mobile/auth/authSendErrorKind");

    const error = await confirmNativePhoneOtp(
      { confirm: vi.fn(), verificationId: "vid-1" },
      "123456",
    ).catch((thrown: unknown) => thrown);

    expect(nativeFirebaseAuthUnavailableReason(error)).toBe(
      "default-app-missing",
    );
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

    await expect(sendNativePhoneOtp("+66634129852")).resolves.toBe(
      confirmation,
    );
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
    authInstance.currentUser = null;
    signInWithCredential.mockReset();
    signOut.mockClear();
    phoneAuthCredential.mockClear();
  });

  it("given verificationId on confirmation > then signs in with PhoneAuthProvider credential (not confirmation.confirm)", async () => {
    // RNFB iOS confirmationResultConfirm reads authVerificationID from
    // NSUserDefaults and can hard-crash when that key is missing. Prefer the
    // explicit verificationId from the JS confirmation object.
    const confirm = vi
      .fn()
      .mockRejectedValue(new Error("confirm() must not be used"));
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("native-phone-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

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
    expect(signInWithCredential).toHaveBeenCalledWith(authInstance, {
      providerId: "phone",
      verificationId: "verification-id-from-send",
      verificationCode: "654321",
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("given missing verificationId > then throws a clear error instead of calling confirm()", async () => {
    const confirm = vi.fn();

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(confirmNativePhoneOtp({ confirm }, "654321")).rejects.toThrow(
      /verificationId/i,
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(signInWithCredential).not.toHaveBeenCalled();
  });

  it("given sign-in returns no getIdToken > then throws the no-credential message", async () => {
    signInWithCredential.mockResolvedValue({ user: {} });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");
    const { PHONE_OTP_NO_CREDENTIAL_MESSAGE } =
      await import("@mobile/auth/firebasePhoneAuth");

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

  it("given Android auto-verify signed in the same number a moment ago > then returns a freshly refreshed token without signInWithCredential (#2083, #2816)", async () => {
    const getIdTokenResult = vi.fn().mockResolvedValue({
      token: "auto-verify-id-token",
      claims: { auth_time: 1_800_000_000, iat: 1_800_000_030 },
    });
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("auto-verify-id-token"),
      getIdTokenResult,
    };

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "auto-verify-id-token" });
    expect(signInWithCredential).not.toHaveBeenCalled();
    // A forced refresh, so `iat` is Firebase's clock now.
    expect(getIdTokenResult).toHaveBeenCalledWith(true);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given session-expired after auto-verify consumed the SMS > then recovers the matching currentUser that signed in a moment ago (#2083, #2816)", async () => {
    signInWithCredential.mockImplementation(async () => {
      authInstance.currentUser = {
        phoneNumber: "+66634129852",
        getIdToken: vi.fn().mockResolvedValue("recovered-id-token"),
        getIdTokenResult: vi.fn().mockResolvedValue({
          token: "recovered-id-token",
          claims: { auth_time: 1_800_000_000, iat: 1_800_000_005 },
        }),
      };
      throw Object.assign(new Error("The sms code has expired."), {
        code: "auth/session-expired",
      });
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66 634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "recovered-id-token" });
  });

  it("given a wrong code while a fresh sign-in for this number is on the device > then the wrong code is rejected, not recovered (#2083)", async () => {
    // Only an expired session means auto-verify already consumed the SMS. A
    // wrong code is a typing mistake and must reach the screen as a wrong code,
    // not be answered with the sign-in on the device.
    signInWithCredential.mockImplementation(async () => {
      authInstance.currentUser = {
        phoneNumber: "+66634129852",
        getIdToken: vi.fn().mockResolvedValue("auto-verify-id-token"),
        getIdTokenResult: vi.fn().mockResolvedValue({
          token: "auto-verify-id-token",
          claims: { auth_time: 1_800_000_000, iat: 1_800_000_005 },
        }),
      };
      throw Object.assign(new Error("The sms verification code is invalid."), {
        code: "auth/invalid-verification-code",
      });
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "000000",
      ),
    ).rejects.toMatchObject({ code: "auth/invalid-verification-code" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given session-expired for a different leftover user > then does not steal that session", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66999999999",
      getIdToken: vi.fn().mockResolvedValue("other-user-token"),
    };
    const expired = Object.assign(new Error("The sms code has expired."), {
      code: "auth/session-expired",
    });
    signInWithCredential.mockRejectedValue(expired);

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).rejects.toMatchObject({ code: "auth/session-expired" });
  });

  it("given a different number is signed in with a fresh sign-in > then it is not reused, and the typed code signs in (#2083)", async () => {
    // Another number's session is never this member's sign-in, however fresh:
    // reusing it would sign the member in as someone else. Unlike the leftover
    // user above, this one can be refreshed, so only the number check keeps it
    // out.
    authInstance.currentUser = {
      phoneNumber: "+66999999999",
      getIdToken: vi.fn().mockResolvedValue("other-user-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "other-user-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_030 },
      }),
    };
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given the confirmation carries no phone number while a user is signed in > then that user is neither reused nor signed out, and the typed code signs in (#2816)", async () => {
    // With no number there is nothing to match the signed-in user against, so
    // it is left alone.
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("signed-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "signed-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_030 },
      }),
    };
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        { confirm: vi.fn(), verificationId: "vid" },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given the signed-in user cannot refresh a token > then it is neither reused nor signed out, and the typed code signs in (#2816)", async () => {
    // No refresh means no claims to age. Fail closed, as for a failed refresh.
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("signed-in-token"),
    };
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given the device is still signed in to this number from an older sign-in > then signs it out and signs in with the typed code (#2816)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("old-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "old-sign-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_121 },
      }),
    };
    // #2816 LOW-3: a refused sign-out must not block the typed code.
    signOut.mockRejectedValueOnce(new Error("sign-out failed"));
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signOut).toHaveBeenCalledWith(authInstance);
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
  });

  it("given an older sign-in > then it is signed out before the typed code signs in (#2816)", async () => {
    // A sign-out still running when the typed code signs in could sign the new
    // sign-in out, so the typed code has to wait for it.
    const order: string[] = [];
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("old-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "old-sign-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_121 },
      }),
    };
    signOut.mockImplementationOnce(async () => {
      order.push("sign-out started");
      await new Promise((resolve) => setTimeout(resolve, 0));
      order.push("sign-out finished");
      return undefined;
    });
    signInWithCredential.mockImplementation(async () => {
      order.push("typed code signs in");
      return {
        user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
      };
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(order).toEqual([
      "sign-out started",
      "sign-out finished",
      "typed code signs in",
    ]);
  });

  it("given a sign-in aged exactly zero seconds > then it is still reused (#2816)", async () => {
    // The lower bound of the two-minute window. Excluding zero would drop an
    // auto-verify that Firebase timed in the same second as the sign-in.
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("zero-age-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "zero-age-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_000 },
      }),
    };

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "zero-age-token" });
    expect(signInWithCredential).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given a sign-in exactly 120 seconds old > then it is still reused (#2816)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("boundary-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "boundary-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_120 },
      }),
    };

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "boundary-token" });
    expect(signInWithCredential).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given session-expired and the matching user is an older sign-in > then rejects instead of reusing it (#2816)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("old-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "old-sign-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_900 },
      }),
    };
    signInWithCredential.mockRejectedValue(
      Object.assign(new Error("The sms code has expired."), {
        code: "auth/session-expired",
      }),
    );

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).rejects.toMatchObject({ code: "auth/session-expired" });
  });

  it("given the token refresh fails > then it neither reuses nor signs out that sign-in (#2816)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("old-sign-in-token"),
      getIdTokenResult: vi.fn().mockRejectedValue(new Error("offline")),
    };
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signOut).not.toHaveBeenCalled();
  });

  it.each([
    ["without auth_time or iat", {}],
    ["with null auth_time and iat", { auth_time: null, iat: null }],
    // Each row below has exactly one bad claim, so a check on the other claim
    // cannot mask a missing check on this one. A null auth_time reads as 0 in
    // `iat - auth_time`: an age past the window, which would sign it out.
    ["with a null auth_time", { auth_time: null, iat: 1_800_000_121 }],
    // A string iat coerces to an age of 30 seconds, which would be reused.
    ["with a string iat", { auth_time: 1_800_000_000, iat: "1800000030" }],
  ])(
    "#2816: given a device sign-in whose claims are %s > then it is neither reused nor signed out, and the typed code signs in",
    async (_label, claims) => {
      authInstance.currentUser = {
        phoneNumber: "+66634129852",
        getIdToken: vi.fn().mockResolvedValue("unclaimed-sign-in-token"),
        getIdTokenResult: vi.fn().mockResolvedValue({
          token: "unclaimed-sign-in-token",
          claims,
        }),
      };
      signInWithCredential.mockResolvedValue({
        user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
      });

      const { confirmNativePhoneOtp } =
        await import("@mobile/auth/nativePhoneAuth");

      await expect(
        confirmNativePhoneOtp(
          {
            confirm: vi.fn(),
            verificationId: "vid",
            phoneE164: "+66634129852",
          },
          "049235",
        ),
      ).resolves.toEqual({ idToken: "typed-code-id-token" });
      expect(signInWithCredential).toHaveBeenCalledTimes(1);
      expect(signOut).not.toHaveBeenCalled();
    },
  );

  it("#2816: given a device sign-in whose refresh returns no token and fresh claims > then it is neither reused nor signed out, and the typed code signs in", async () => {
    // Fresh claims with nothing to send. Reusing it would return an empty
    // token to the API as if it were the member's sign-in.
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("unclaimed-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_030 },
      }),
    };
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  // A refresh result that cannot be used must not throw out of confirm, be
  // reused or sign the member out: the claims object is null or absent, or the
  // token is not a string.
  it.each([
    ["null claims", { token: "unusable-sign-in-token", claims: null }],
    ["no claims", { token: "unusable-sign-in-token" }],
    [
      "a numeric token and fresh claims",
      {
        token: 1234567890,
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_030 },
      },
    ],
  ])(
    "#2816: given a device sign-in whose refresh returns %s > then it is neither reused nor signed out, and the typed code signs in",
    async (_label, refreshed) => {
      authInstance.currentUser = {
        phoneNumber: "+66634129852",
        getIdToken: vi.fn().mockResolvedValue("unusable-sign-in-token"),
        getIdTokenResult: vi.fn().mockResolvedValue(refreshed),
      };
      signInWithCredential.mockResolvedValue({
        user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
      });

      const { confirmNativePhoneOtp } =
        await import("@mobile/auth/nativePhoneAuth");

      await expect(
        confirmNativePhoneOtp(
          {
            confirm: vi.fn(),
            verificationId: "vid",
            phoneE164: "+66634129852",
          },
          "049235",
        ),
      ).resolves.toEqual({ idToken: "typed-code-id-token" });
      expect(signInWithCredential).toHaveBeenCalledTimes(1);
      expect(signOut).not.toHaveBeenCalled();
    },
  );

  it("#2816: given a device sign-in whose iat is one second before its auth_time > then it is not reused", async () => {
    // The lower bound of the window is zero, not minus one.
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("one-second-skew-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "one-second-skew-token",
        claims: { auth_time: 1_800_000_001, iat: 1_800_000_000 },
      }),
    };
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("#2816: given a device sign-in whose iat is before its auth_time > then it is not reused", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("clock-skew-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "clock-skew-token",
        claims: { auth_time: 1_800_000_100, iat: 1_800_000_000 },
      }),
    };
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
        },
        "049235",
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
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

    const { useFirebasePhoneRecaptcha } =
      await import("@mobile/auth/useFirebasePhoneRecaptcha.native");
    const { result } = renderHook(() => useFirebasePhoneRecaptcha());

    await expect(
      result.current.sendPhoneOtpWithRecaptcha("+66999999999"),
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

    expect(existsSync(`${authDir}/useFirebasePhoneRecaptcha.native.ts`)).toBe(
      true,
    );
    expect(existsSync(`${authDir}/useFirebasePhoneRecaptcha.native.tsx`)).toBe(
      false,
    );
    expect(existsSync(`${authDir}/useFirebasePhoneRecaptcha.web.ts`)).toBe(
      true,
    );
    expect(existsSync(`${authDir}/useFirebasePhoneRecaptcha.ts`)).toBe(true);
  });
});
