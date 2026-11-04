import { beforeEach, describe, expect, it, vi } from "vitest";

import { NATIVE_FACEBOOK_CLEANUP_PENDING_KEY } from "@mobile/auth/nativeFacebookSessionMarker";

const platformState = { OS: "web" as "web" | "ios" | "android" };
const secureStoreItems = new Map<string, string>();
const secureStoreGetItem = vi.fn(
  async (key: string) => secureStoreItems.get(key) ?? null,
);
const secureStoreSetItem = vi.fn(async (key: string, value: string) => {
  secureStoreItems.set(key, value);
});
const secureStoreDeleteItem = vi.fn(async (key: string) => {
  secureStoreItems.delete(key);
});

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

vi.mock("expo-secure-store", () => ({
  deleteItemAsync: (key: string) => secureStoreDeleteItem(key),
  getItemAsync: (key: string) => secureStoreGetItem(key),
  isAvailableAsync: vi.fn(async () => true),
  setItemAsync: (key: string, value: string) => secureStoreSetItem(key, value),
}));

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
const rnfbGetAuth = vi.fn(
  (): { kind: string; currentUser: { uid: string } | null } => ({
    kind: "rnfb-auth",
    currentUser: { uid: "u1" },
  }),
);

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

const initializeNativeFacebookSdk = vi.fn(async () => {});
const logoutNativeFacebookSdk = vi.fn(async () => {});

vi.mock("@mobile/auth/nativeFacebookSdkInitializer", () => ({
  initializeNativeFacebookSdk: () => initializeNativeFacebookSdk(),
  logoutNativeFacebookSdk: () => logoutNativeFacebookSdk(),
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
    rnfbSignOut.mockReset();
    rnfbSignOut.mockResolvedValue(undefined);
    rnfbGetAuth.mockReset();
    rnfbGetAuth.mockReturnValue({ kind: "rnfb-auth", currentUser: { uid: "u1" } });
    googleSignOut.mockClear();
    googleConfigure.mockClear();
    googleHasPreviousSignIn.mockReset();
    googleHasPreviousSignIn.mockReturnValue(true);
    initializeNativeFacebookSdk.mockReset();
    initializeNativeFacebookSdk.mockResolvedValue(undefined);
    logoutNativeFacebookSdk.mockReset();
    logoutNativeFacebookSdk.mockResolvedValue(undefined);
    secureStoreItems.clear();
    secureStoreGetItem.mockReset();
    secureStoreGetItem.mockImplementation(
      async (key: string) => secureStoreItems.get(key) ?? null,
    );
    secureStoreSetItem.mockReset();
    secureStoreSetItem.mockImplementation(
      async (key: string, value: string) => {
        secureStoreItems.set(key, value);
      },
    );
    secureStoreDeleteItem.mockReset();
    secureStoreDeleteItem.mockImplementation(async (key: string) => {
      secureStoreItems.delete(key);
    });
    getApps.mockReturnValue([]);
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      "web-client.apps.googleusercontent.com",
    );
    vi.stubEnv(
      "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
      "ios-client.apps.googleusercontent.com",
    );
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "facebook");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_APP_ID", "1234567890");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN", "public-client-token");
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
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
  });

  it("signOutFirebaseClient > given native never used JS Firebase > then tears down RNFB + Google without initializing JS SDK", async () => {
    // After native Google/phone login, logout must not initialize the Firebase
    // JS SDK (empty-Referer Identity Toolkit after #1058) — only RNFB + Google.
    platformState.OS = "ios";
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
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
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
    expect(rnfbSignOut).not.toHaveBeenCalled();

    releaseLogin();
    await login;
    await cleanup;
    expect(googleSignOut).toHaveBeenCalledOnce();
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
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
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
  });

  /** What RNFB 26's native signOut rejects with when no Firebase user is signed in (iOS and Android). */
  function rnfbNoCurrentUserError(): Error {
    return Object.assign(
      new Error("[auth/no-current-user] No user currently signed in."),
      { code: "auth/no-current-user", namespace: "auth" },
    );
  }

  it.each(["ios", "android"] as const)(
    "signOutFirebaseClient > given %s and no Firebase user signed in (a LINE member, or a Firebase session that already ended) > then logout completes",
    async (os) => {
      platformState.OS = os;
      rnfbGetAuth.mockReturnValue({ kind: "rnfb-auth", currentUser: null });
      rnfbSignOut.mockRejectedValue(rnfbNoCurrentUserError());
      const { signOutFirebaseClient } =
        await import("@mobile/auth/firebaseClient");

      await expect(signOutFirebaseClient()).resolves.toBeUndefined();
      expect(rnfbSignOut).toHaveBeenCalledTimes(1);
    },
  );

  it("signOutFirebaseClient > given native RNFB signOut fails for another reason > then teardown still reports it", async () => {
    platformState.OS = "ios";
    rnfbSignOut.mockRejectedValueOnce(
      Object.assign(new Error("[auth/internal-error] keychain write failed"), {
        code: "auth/internal-error",
      }),
    );
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await expect(signOutFirebaseClient()).rejects.toThrow(
      "Firebase provider sign-out failed",
    );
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
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
  });

  it("signOutFirebaseClient > given Android after OTA reload > then configures Google and tears down both native sessions", async () => {
    platformState.OS = "android";
    secureStoreItems.set(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY, "1");
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(googleConfigure).toHaveBeenCalledWith({
      webClientId: "web-client.apps.googleusercontent.com",
      iosClientId: "ios-client.apps.googleusercontent.com",
    });
    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
    expect(logoutNativeFacebookSdk).toHaveBeenCalledTimes(1);
    expect(initializeNativeFacebookSdk).toHaveBeenCalledTimes(1);
    expect(secureStoreItems.size).toBe(0);
    expect(jsSignOut).not.toHaveBeenCalled();
  });

  it("keeps Facebook cleanup debt until awaited native logout completes", async () => {
    platformState.OS = "android";
    secureStoreItems.set(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY, "1");
    let releaseLogout!: () => void;
    logoutNativeFacebookSdk.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseLogout = resolve;
        }),
    );
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    const signOut = signOutFirebaseClient();
    await vi.waitFor(() => {
      expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    });
    expect(secureStoreItems.get(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY)).toBe("1");

    releaseLogout();
    await signOut;
    expect(secureStoreItems.size).toBe(0);
  });

  it("signOutFirebaseClient > given no prior Google session > then skips Google signOut", async () => {
    platformState.OS = "ios";
    googleHasPreviousSignIn.mockReturnValue(false);
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(googleConfigure).toHaveBeenCalled();
    expect(googleSignOut).not.toHaveBeenCalled();
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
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
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
  });

  it("still tears down RNFB when Facebook SDK logout throws", async () => {
    platformState.OS = "android";
    secureStoreItems.set(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY, "1");
    logoutNativeFacebookSdk.mockRejectedValueOnce(
      new Error("facebook logout failed"),
    );
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await expect(signOutFirebaseClient()).rejects.toThrow(
      "Firebase provider sign-out failed",
    );
    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
    expect(secureStoreItems.size).toBe(1);
  });

  it("still clears an older Facebook session after Android OTA config is removed", async () => {
    platformState.OS = "android";
    secureStoreItems.set(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY, "1");
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "");
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(logoutNativeFacebookSdk).toHaveBeenCalledTimes(1);
    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
    expect(secureStoreItems.size).toBe(0);
  });

  it("skips Meta safely in an unconfigured Android build with no cleanup debt", async () => {
    platformState.OS = "android";
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "");
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await signOutFirebaseClient();

    expect(initializeNativeFacebookSdk).not.toHaveBeenCalled();
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
  });

  it("reports marker read failure but still tears down Google and RNFB", async () => {
    platformState.OS = "android";
    secureStoreGetItem.mockRejectedValueOnce(new Error("marker read failed"));
    const { signOutFirebaseClient } =
      await import("@mobile/auth/firebaseClient");

    await expect(signOutFirebaseClient()).rejects.toThrow(
      "Firebase provider sign-out failed",
    );
    expect(initializeNativeFacebookSdk).not.toHaveBeenCalled();
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
    expect(googleSignOut).toHaveBeenCalledTimes(1);
    expect(rnfbSignOut).toHaveBeenCalledTimes(1);
  });
});
