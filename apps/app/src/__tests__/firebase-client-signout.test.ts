import { beforeEach, describe, expect, it, vi } from "vitest";

const platformState = { OS: "web" as "web" | "ios" | "android" };

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

const jsSignOut = vi.fn(async (_auth?: unknown) => {});
const jsGetAuth = vi.fn((_app?: unknown) => ({
  kind: "js-auth",
  currentUser: null,
}));
const initializeApp = vi.fn((_config?: unknown) => ({ name: "[DEFAULT]" }));
const getApps = vi.fn(() => []);

vi.mock("firebase/auth", () => ({
  browserLocalPersistence: { kind: "browserLocalPersistence" },
  getAuth: (app?: unknown) => jsGetAuth(app),
  setPersistence: vi.fn(async () => {}),
  signOut: (auth?: unknown) => jsSignOut(auth),
}));

vi.mock("firebase/app", () => ({
  getApps: () => getApps(),
  initializeApp: (config?: unknown) => initializeApp(config),
}));

const rnfbSignOut = vi.fn(async (_auth?: unknown) => {});
const rnfbGetAuth = vi.fn(() => ({
  kind: "rnfb-auth",
  currentUser: { uid: "u1" },
}));

vi.mock("@react-native-firebase/auth", () => ({
  getAuth: () => rnfbGetAuth(),
  signOut: (auth?: unknown) => rnfbSignOut(auth),
}));

const googleSignOut = vi.fn(async () => {});
const googleConfigure = vi.fn();
const googleHasPreviousSignIn = vi.fn(() => true);

vi.mock("@react-native-google-signin/google-signin", () => ({
  GoogleSignin: {
    configure: (...args: unknown[]) => googleConfigure(...args),
    hasPreviousSignIn: () => googleHasPreviousSignIn(),
    signOut: () => googleSignOut(),
  },
}));

describe("signOutFirebaseClient — dual SDK teardown", () => {
  beforeEach(() => {
    platformState.OS = "web";
    vi.unstubAllEnvs();
    vi.stubEnv("EXPO_PUBLIC_FIREBASE_API_KEY", "test-api-key");
    vi.stubEnv("EXPO_PUBLIC_FIREBASE_APP_ID", "1:123:web:abc");
    vi.stubEnv(
      "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
      "gogocash-7518f.firebaseapp.com",
    );
    vi.stubEnv("EXPO_PUBLIC_FIREBASE_PROJECT_ID", "gogocash-7518f");
    jsSignOut.mockClear();
    jsGetAuth.mockClear();
    initializeApp.mockClear();
    getApps.mockClear();
    rnfbSignOut.mockClear();
    rnfbGetAuth.mockClear();
    googleSignOut.mockClear();
    googleConfigure.mockClear();
    googleHasPreviousSignIn.mockReset();
    googleHasPreviousSignIn.mockReturnValue(true);
    getApps.mockReturnValue([]);
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      "web-client.apps.googleusercontent.com",
    );
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
      "ios-client.apps.googleusercontent.com",
    );
    vi.resetModules();
  });

  it("signOutFirebaseClient > given web > then signs out JS Firebase only", async () => {
    platformState.OS = "web";
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(jsSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).not.toHaveBeenCalled();
    expect(googleSignOut).not.toHaveBeenCalled();
  });

  it("signOutFirebaseClient > given native never used JS Firebase > then tears down RNFB + Google without initializing JS SDK", async () => {
    // After native Google/phone login, logout must not initialize the Firebase
    // JS SDK (empty-Referer Identity Toolkit after #1058) — only RNFB + Google.
    platformState.OS = "ios";
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
    expect(jsGetAuth).not.toHaveBeenCalled();
    expect(initializeApp).not.toHaveBeenCalled();
    expect(jsSignOut).not.toHaveBeenCalled();
  });

  it("waits for an in-flight provider login before native cleanup begins", async () => {
    platformState.OS = "ios";
    let releaseLogin!: () => void;
    const loginGate = new Promise<void>((resolve) => {
      releaseLogin = resolve;
    });
    const { runAuthProviderLifecycle } =
      await import("@mobile/auth/authProviderLifecycle");
    const login = runAuthProviderLifecycle(() => loginGate);
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    const cleanup = signOutFirebaseClient();
    await Promise.resolve();
    expect(googleSignOut).not.toHaveBeenCalled();
    expect(rnfbSignOut).not.toHaveBeenCalled();

    releaseLogin();
    await login;
    await cleanup;
    expect(googleSignOut).toHaveBeenCalledOnce();
    expect(rnfbSignOut).toHaveBeenCalledOnce();
  });

  it("signOutFirebaseClient > given native Google signOut throws > then still attempts RNFB signOut and reports incomplete teardown", async () => {
    platformState.OS = "ios";
    googleSignOut.mockRejectedValueOnce(new Error("google signOut failed"));
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await expect(signOutFirebaseClient()).rejects.toThrow(
      "Firebase provider sign-out failed",
    );
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
  });

  it("signOutFirebaseClient > given native after OTA reload > then configures Google before signOut", async () => {
    // OTA reload resets the Google Sign-In JS module while the native session
    // can survive. Restore SDK state defensively before probing that session;
    // physical-device crash attribution requires a native stack trace.
    platformState.OS = "ios";
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(googleConfigure).toHaveBeenCalledWith({
      webClientId: "web-client.apps.googleusercontent.com",
      iosClientId: "ios-client.apps.googleusercontent.com",
    });
    expect(googleConfigure.mock.invocationCallOrder[0]).toBeLessThan(
      googleSignOut.mock.invocationCallOrder[0]!,
    );
    expect(googleSignOut).toHaveBeenCalledTimes(1);
  });

  it("signOutFirebaseClient > given Android after OTA reload > then configures Google and tears down both native sessions", async () => {
    platformState.OS = "android";
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(googleConfigure).toHaveBeenCalledWith({
      webClientId: "web-client.apps.googleusercontent.com",
      iosClientId: "ios-client.apps.googleusercontent.com",
    });
    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
    expect(jsSignOut).not.toHaveBeenCalled();
  });

  it("signOutFirebaseClient > given no prior Google session > then skips Google signOut", async () => {
    platformState.OS = "ios";
    googleHasPreviousSignIn.mockReturnValue(false);
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(googleConfigure).toHaveBeenCalled();
    expect(googleSignOut).not.toHaveBeenCalled();
  });

  it("signOutFirebaseClient > given Google client IDs unset but a prior native session exists > then still configures and signs out", async () => {
    platformState.OS = "ios";
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "");
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID", "");
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(googleConfigure).toHaveBeenCalledWith({});
    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
  });
});
