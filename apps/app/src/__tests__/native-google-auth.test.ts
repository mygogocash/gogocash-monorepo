import { beforeEach, describe, expect, it, vi } from "vitest";

const configure = vi.fn();
const signIn = vi.fn();
const getTokens = vi.fn();
const hasPlayServices = vi.fn();

vi.mock("@react-native-google-signin/google-signin", () => ({
  GoogleSignin: {
    configure: (...args: unknown[]) => configure(...args),
    signIn: (...args: unknown[]) => signIn(...args),
    getTokens: (...args: unknown[]) => getTokens(...args),
    hasPlayServices: (...args: unknown[]) => hasPlayServices(...args),
  },
}));

const getAuth = vi.fn(() => ({ kind: "rnfb-auth" }));
const signInWithCredential = vi.fn();
const credential = vi.fn((idToken: string, accessToken?: string) => ({
  kind: "google-credential",
  idToken,
  accessToken,
}));

vi.mock("@react-native-firebase/auth", () => ({
  GoogleAuthProvider: {
    credential: (idToken: string, accessToken?: string) =>
      credential(idToken, accessToken),
  },
  getAuth: () => getAuth(),
  signInWithCredential: (...args: unknown[]) => signInWithCredential(...args),
}));

describe("nativeGoogleAuth", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    configure.mockReset();
    signIn.mockReset();
    getTokens.mockReset();
    hasPlayServices.mockReset();
    getAuth.mockClear();
    signInWithCredential.mockReset();
    credential.mockClear();
    hasPlayServices.mockResolvedValue(true);
    vi.resetModules();
  });

  it("signInWithNativeGoogle > given empty webClientId > throws GoogleSignInNotConfiguredError", async () => {
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "");
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID", "");

    const { GoogleSignInNotConfiguredError, signInWithNativeGoogle } =
      await import("@mobile/auth/nativeGoogleAuth");

    await expect(signInWithNativeGoogle()).rejects.toBeInstanceOf(
      GoogleSignInNotConfiguredError,
    );
    expect(configure).not.toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("signInWithNativeGoogle > given webClientId > uses RNFB credential exchange (not JS SDK) and returns idToken", async () => {
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      "web-client.apps.googleusercontent.com",
    );
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
      "ios-client.apps.googleusercontent.com",
    );

    signIn.mockResolvedValue({
      type: "success",
      data: { idToken: "google-native-id-token" },
    });
    getTokens.mockResolvedValue({
      idToken: "google-native-id-token",
      accessToken: "google-native-access-token",
    });
    const getIdToken = vi.fn().mockResolvedValue("firebase-id-token");
    signInWithCredential.mockResolvedValue({
      user: { getIdToken },
    });

    const { signInWithNativeGoogle } =
      await import("@mobile/auth/nativeGoogleAuth");

    await expect(signInWithNativeGoogle()).resolves.toEqual({
      idToken: "firebase-id-token",
    });

    expect(configure).toHaveBeenCalledWith({
      webClientId: "web-client.apps.googleusercontent.com",
      iosClientId: "ios-client.apps.googleusercontent.com",
    });
    expect(signIn).toHaveBeenCalled();
    expect(getTokens).toHaveBeenCalledOnce();
    expect(credential).toHaveBeenCalledWith(
      "google-native-id-token",
      "google-native-access-token",
    );
    expect(signInWithCredential).toHaveBeenCalledWith(
      { kind: "rnfb-auth" },
      {
        kind: "google-credential",
        idToken: "google-native-id-token",
        accessToken: "google-native-access-token",
      },
    );
    expect(getIdToken).toHaveBeenCalled();
  });

  it("fails closed when Google does not return an access token for the native bridge", async () => {
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      "web-client.apps.googleusercontent.com",
    );
    signIn.mockResolvedValue({
      type: "success",
      data: { idToken: "google-native-id-token" },
    });
    getTokens.mockResolvedValue({
      idToken: "google-native-id-token",
      accessToken: "",
    });

    const { signInWithNativeGoogle } =
      await import("@mobile/auth/nativeGoogleAuth");

    await expect(signInWithNativeGoogle()).rejects.toThrow(
      /tokens required for Firebase/i,
    );
    expect(credential).not.toHaveBeenCalled();
    expect(signInWithCredential).not.toHaveBeenCalled();
  });

  it("waits for older provider cleanup before mutating Google or RNFB state", async () => {
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      "web-client.apps.googleusercontent.com",
    );
    signIn.mockResolvedValue({
      type: "success",
      data: { idToken: "google-native-id-token" },
    });
    getTokens.mockResolvedValue({
      idToken: "google-native-id-token",
      accessToken: "google-native-access-token",
    });
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("firebase-id-token") },
    });
    let releaseCleanup!: () => void;
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const { runAuthProviderLifecycle } =
      await import("@mobile/auth/authProviderLifecycle");
    const cleanup = runAuthProviderLifecycle(() => cleanupGate);
    const { signInWithNativeGoogle } =
      await import("@mobile/auth/nativeGoogleAuth");

    const login = signInWithNativeGoogle();
    await Promise.resolve();
    expect(signIn).not.toHaveBeenCalled();
    expect(signInWithCredential).not.toHaveBeenCalled();

    releaseCleanup();
    await cleanup;
    await expect(login).resolves.toEqual({ idToken: "firebase-id-token" });
    expect(signIn).toHaveBeenCalledOnce();
    expect(signInWithCredential).toHaveBeenCalledOnce();
  });

  it("signInWithNativeGoogle > given user cancels account picker > throws GoogleSignInCancelledError", async () => {
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      "web-client.apps.googleusercontent.com",
    );
    signIn.mockResolvedValue({ type: "cancelled" });

    const { GoogleSignInCancelledError, signInWithNativeGoogle } =
      await import("@mobile/auth/nativeGoogleAuth");

    await expect(signInWithNativeGoogle()).rejects.toMatchObject({
      name: "GoogleSignInCancelledError",
      code: "auth/user-cancelled",
    });
    expect(signInWithCredential).not.toHaveBeenCalled();
    void GoogleSignInCancelledError;
  });

  it("signInWithNativeGoogle > given RNFB module missing > throws a clear unavailable error", async () => {
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      "web-client.apps.googleusercontent.com",
    );
    vi.doMock("@react-native-firebase/auth", () => {
      throw new Error("Native module RNFBAppModule not found");
    });

    signIn.mockResolvedValue({
      type: "success",
      data: { idToken: "google-native-id-token" },
    });

    const { signInWithNativeGoogle } =
      await import("@mobile/auth/nativeGoogleAuth");

    /*
     * #1782 — this used to assert a Google-specific string thrown from a
     * Google-specific catch. It is the SAME failure phone OTP hits, and keeping
     * them separate is what let the phone path recommend Google as a remedy while
     * Google was dying on the identical lookup.
     *
     * Now asserted as the shared identity: whoever triages sees one issue for
     * "this binary cannot reach RNFB", not two unrelated strings.
     */
    const error = await signInWithNativeGoogle().catch(
      (thrown: unknown) => thrown,
    );
    const {
      NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
      nativeFirebaseAuthUnavailableReason,
    } = await import("@mobile/auth/authSendErrorKind");

    expect((error as { code?: string }).code).toBe(
      NATIVE_FIREBASE_AUTH_UNAVAILABLE_CODE,
    );
    expect(nativeFirebaseAuthUnavailableReason(error)).toBe("module-missing");
  });
});
