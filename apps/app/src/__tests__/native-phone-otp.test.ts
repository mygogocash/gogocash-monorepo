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

  it("#3665: given this number is signed in > then the confirmation carries that sign-in's auth_time, read before the request", async () => {
    const getIdTokenResult = vi.fn().mockResolvedValue({
      token: "kept-sign-in-token",
      claims: { auth_time: 1_800_000_000, iat: 1_800_000_010 },
    });
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
      getIdTokenResult,
    };
    signInWithPhoneNumber.mockImplementationOnce(async () => {
      // The request itself signs in again: the reading must stay the older one.
      authInstance.currentUser = {
        phoneNumber: "+66634129852",
        getIdToken: vi.fn().mockResolvedValue("new-sign-in-token"),
        getIdTokenResult: vi.fn().mockResolvedValue({
          token: "new-sign-in-token",
          claims: { auth_time: 1_800_000_500, iat: 1_800_000_505 },
        }),
      };
      return { confirm: vi.fn() };
    });

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66634129852")).resolves.toMatchObject({
      phoneE164: "+66634129852",
      priorPhoneSignIn: { authTime: 1_800_000_000 },
    });
    // Read once, before the request, without a forced refresh.
    expect(getIdTokenResult).toHaveBeenCalledTimes(1);
    expect(getIdTokenResult).not.toHaveBeenCalledWith(true);
  });

  it("#3665: given no one is signed in > then the confirmation records that the device held no sign-in for this number", async () => {
    signInWithPhoneNumber.mockResolvedValue({ confirm: vi.fn() });

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66634129852")).resolves.toMatchObject({
      priorPhoneSignIn: { authTime: null },
    });
  });

  it("#3665: given the device's phone is formatted > then the prior-sign-in read still records that sign-in's auth_time", async () => {
    // Spacing is not a different number. A strict string compare would record
    // "no sign-in" and later accept any fresh recovery.
    const getIdTokenResult = vi.fn().mockResolvedValue({
      token: "kept-sign-in-token",
      claims: { auth_time: 1_800_000_000, iat: 1_800_000_010 },
    });
    authInstance.currentUser = {
      phoneNumber: "+66 63 412 9852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
      getIdTokenResult,
    };
    signInWithPhoneNumber.mockResolvedValue({ confirm: vi.fn() });

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66634129852")).resolves.toMatchObject({
      priorPhoneSignIn: { authTime: 1_800_000_000 },
    });
    expect(getIdTokenResult).toHaveBeenCalledTimes(1);
    expect(getIdTokenResult).not.toHaveBeenCalledWith(true);
  });

  it("#3665: given the signed-in user has no getIdTokenResult > then the prior read is missing, and a later fresh sign-in is not recovered", async () => {
    // Missing means the claim cannot be read. Recording "no sign-in" instead
    // would let a sign-in the device already held stand in for the typed code.
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
    };
    signInWithPhoneNumber.mockResolvedValue({
      confirm: vi.fn(),
      verificationId: "vid-send",
    });
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("typed-code-id-token") },
    });
    signOut.mockClear();

    const { sendNativePhoneOtp, confirmNativePhoneOtp } =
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

    const confirmation = await sendNativePhoneOtp("+66634129852");
    expect(confirmation.priorPhoneSignIn).toBeUndefined();

    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("auto-verify-id-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "auto-verify-id-token",
        claims: { auth_time: 1_800_000_060, iat: 1_800_000_060 },
      }),
    };
    signInWithCredential.mockReset();
    signInWithCredential.mockRejectedValue(
      Object.assign(new Error("The sms code has expired."), {
        code: "auth/session-expired",
      }),
    );

    await expect(
      confirmNativePhoneOtp(confirmation, "049235", { freshSignIn: true }),
    ).rejects.toMatchObject({ code: "auth/session-expired" });
    expect(signOut).not.toHaveBeenCalled();
  });

  it("#3665: given another number is signed in > then the confirmation records that the device held no sign-in for this number", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66999999999",
      getIdToken: vi.fn().mockResolvedValue("other-user-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "other-user-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_010 },
      }),
    };
    signInWithPhoneNumber.mockResolvedValue({ confirm: vi.fn() });

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66634129852")).resolves.toMatchObject({
      priorPhoneSignIn: { authTime: null },
    });
  });

  it("#3665: given the token read fails > then the confirmation has no sign-in reading, so no recovery is accepted", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
      getIdTokenResult: vi.fn().mockRejectedValue(new Error("offline")),
    };
    signInWithPhoneNumber.mockResolvedValue({ confirm: vi.fn() });

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    const confirmation = await sendNativePhoneOtp("+66634129852");
    expect(confirmation.priorPhoneSignIn).toBeUndefined();
  });

  it("#3665: given the sign-in has no numeric auth_time > then the confirmation has no sign-in reading", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "kept-sign-in-token",
        claims: { auth_time: null, iat: 1_800_000_010 },
      }),
    };
    signInWithPhoneNumber.mockResolvedValue({ confirm: vi.fn() });

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    const confirmation = await sendNativePhoneOtp("+66634129852");
    expect(confirmation.priorPhoneSignIn).toBeUndefined();
  });

  it("#3665: given Play Integrity fails and the retry sends > then the retry keeps the reading taken before the first request", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "kept-sign-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_010 },
      }),
    };
    signInWithPhoneNumber
      .mockImplementationOnce(async () => {
        authInstance.currentUser = {
          phoneNumber: "+66634129852",
          getIdToken: vi.fn().mockResolvedValue("new-sign-in-token"),
          getIdTokenResult: vi.fn().mockResolvedValue({
            token: "new-sign-in-token",
            claims: { auth_time: 1_800_000_500, iat: 1_800_000_505 },
          }),
        };
        throw integrityFailure();
      })
      .mockImplementationOnce(async () => ({ confirm: vi.fn() }));

    const { sendNativePhoneOtp } = await import("@mobile/auth/nativePhoneAuth");

    await expect(sendNativePhoneOtp("+66634129852")).resolves.toMatchObject({
      priorPhoneSignIn: { authTime: 1_800_000_000 },
    });
    expect(signInWithPhoneNumber).toHaveBeenCalledTimes(2);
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

  it("#3665: given a sign-in aged exactly zero seconds > then it is still reused", async () => {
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

  it("given freshSignIn and a wrong code while this number signed in a moment ago > then the code is refused, not covered by that sign-in (#3665)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "kept-sign-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_030 },
      }),
    };
    signInWithCredential.mockRejectedValue(
      Object.assign(new Error("The verification code is invalid."), {
        code: "auth/invalid-verification-code",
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
        "000000",
        { freshSignIn: true },
      ),
    ).rejects.toMatchObject({ code: "auth/invalid-verification-code" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given freshSignIn and the right code while this number signed in a moment ago > then the code makes a new sign-in (#3665)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "kept-sign-in-token",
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
        { freshSignIn: true },
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
  });

  it("#3665: given freshSignIn and Android auto-verify signed in this number after the code was requested > then session-expired recovers that sign-in (#2083)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("auto-verify-id-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "auto-verify-id-token",
        claims: { auth_time: 1_800_000_060, iat: 1_800_000_070 },
      }),
    };
    signInWithCredential.mockRejectedValue(
      Object.assign(new Error("The sms code has expired."), {
        code: "auth/session-expired",
      }),
    );

    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");

    // The device held an older sign-in when the code was requested (auth_time 1_800_000_000).
    await expect(
      confirmNativePhoneOtp(
        {
          confirm: vi.fn(),
          verificationId: "vid",
          phoneE164: "+66634129852",
          priorPhoneSignIn: { authTime: 1_800_000_000 },
        },
        "049235",
        { freshSignIn: true },
      ),
    ).resolves.toEqual({ idToken: "auto-verify-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
  });

  it("#3665: given freshSignIn and Android auto-verify signed in this number > given the device held no sign-in for it when the code was requested > then session-expired recovers that sign-in (#2083)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("auto-verify-id-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "auto-verify-id-token",
        claims: { auth_time: 1_800_000_060, iat: 1_800_000_070 },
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
          priorPhoneSignIn: { authTime: null },
        },
        "049235",
        { freshSignIn: true },
      ),
    ).resolves.toEqual({ idToken: "auto-verify-id-token" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
  });

  it("PIN: given freshSignIn and an older sign-in for this number > then it is still signed out and the typed code signs in (#2816, #3665)", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("old-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "old-sign-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_121 },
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
        { freshSignIn: true },
      ),
    ).resolves.toEqual({ idToken: "typed-code-id-token" });
    expect(signOut).toHaveBeenCalledWith(authInstance);
  });

  it("#3665: given freshSignIn and session-expired > given the recovered sign-in has the auth_time the device held when the code was requested > then the original error is thrown", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("held-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "held-sign-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_005 },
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
          priorPhoneSignIn: { authTime: 1_800_000_000 },
        },
        "049235",
        { freshSignIn: true },
      ),
    ).rejects.toMatchObject({ code: "auth/session-expired" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
  });

  it("#3665: given freshSignIn and session-expired > given no sign-in reading for the code request > then the original error is thrown, even for a fresh sign-in", async () => {
    authInstance.currentUser = {
      phoneNumber: "+66634129852",
      getIdToken: vi.fn().mockResolvedValue("kept-sign-in-token"),
      getIdTokenResult: vi.fn().mockResolvedValue({
        token: "kept-sign-in-token",
        claims: { auth_time: 1_800_000_000, iat: 1_800_000_010 },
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
        { freshSignIn: true },
      ),
    ).rejects.toMatchObject({ code: "auth/session-expired" });
    expect(signInWithCredential).toHaveBeenCalledTimes(1);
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
