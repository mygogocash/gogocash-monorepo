import { beforeEach, describe, expect, it, vi } from "vitest";

import { NATIVE_FACEBOOK_CLEANUP_PENDING_KEY } from "@mobile/auth/nativeFacebookSessionMarker";

const platformState = { OS: "android" as "android" | "ios" };
const lifecycleEvents: string[] = [];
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
const secureStoreIsAvailable = vi.fn(async () => true);
const logInWithPermissions = vi.fn();
const getCurrentAccessToken = vi.fn();

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get NativeModules() {
      return {
        FBAccessToken: {
          getCurrentAccessToken: (
            callback: (token: { accessToken?: string } | null) => void,
          ) => {
            lifecycleEvents.push("fbsdk-token-native");
            void Promise.resolve(getCurrentAccessToken()).then(callback);
          },
        },
        FBLoginManager: {
          logInWithPermissions: (permissions: string[]) => {
            lifecycleEvents.push("fbsdk-login-native");
            return logInWithPermissions(permissions);
          },
        },
      };
    },
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

vi.mock("expo-secure-store", () => ({
  deleteItemAsync: (key: string) => secureStoreDeleteItem(key),
  getItemAsync: (key: string) => secureStoreGetItem(key),
  isAvailableAsync: () => secureStoreIsAvailable(),
  setItemAsync: (key: string, value: string) => secureStoreSetItem(key, value),
}));

const initializeNativeFacebookSdk = vi.fn(async () => {});
const logoutNativeFacebookSdk = vi.fn(async () => {});

vi.mock("react-native-fbsdk-next", () => {
  lifecycleEvents.push("fbsdk-root-import");
  throw new Error("Facebook package root must not be evaluated");
});

vi.mock("@mobile/auth/nativeFacebookSdkInitializer", () => ({
  initializeNativeFacebookSdk: () => initializeNativeFacebookSdk(),
  logoutNativeFacebookSdk: () => logoutNativeFacebookSdk(),
}));

const facebookCredential = { providerId: "facebook.com" };
const credential = vi.fn((_accessToken: string) => facebookCredential);
const getAuth = vi.fn(() => ({ kind: "rnfb-auth" }));
const signInWithCredential = vi.fn();
const rnfbSignOut = vi.fn();

vi.mock("@react-native-firebase/auth", () => ({
  FacebookAuthProvider: {
    credential: (accessToken: string) => credential(accessToken),
  },
  getAuth: () => getAuth(),
  signInWithCredential: (auth: unknown, value: unknown) =>
    signInWithCredential(auth, value),
  signOut: (auth: unknown) => rnfbSignOut(auth),
}));

describe("nativeFacebookAuth", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    platformState.OS = "android";
    lifecycleEvents.length = 0;
    initializeNativeFacebookSdk.mockReset();
    initializeNativeFacebookSdk.mockImplementation(async () => {
      lifecycleEvents.push("facebook-init");
    });
    logoutNativeFacebookSdk.mockReset();
    logoutNativeFacebookSdk.mockResolvedValue(undefined);
    logInWithPermissions.mockReset();
    getCurrentAccessToken.mockReset();
    credential.mockClear();
    getAuth.mockClear();
    signInWithCredential.mockReset();
    rnfbSignOut.mockReset();
    rnfbSignOut.mockResolvedValue(undefined);
    secureStoreItems.clear();
    secureStoreGetItem.mockReset();
    secureStoreGetItem.mockImplementation(
      async (key: string) => secureStoreItems.get(key) ?? null,
    );
    secureStoreSetItem.mockReset();
    secureStoreSetItem.mockImplementation(
      async (key: string, value: string) => {
        lifecycleEvents.push("marker-write");
        secureStoreItems.set(key, value);
      },
    );
    secureStoreDeleteItem.mockReset();
    secureStoreDeleteItem.mockImplementation(async (key: string) => {
      secureStoreItems.delete(key);
    });
    secureStoreIsAvailable.mockReset();
    secureStoreIsAvailable.mockResolvedValue(true);
  });

  function configureFacebook() {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "facebook");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_APP_ID", "123456789");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN", "public-client-token");
  }

  it("fails closed before loading either native SDK when Facebook config is incomplete", async () => {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "facebook");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_APP_ID", "123456789");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN", "");

    const {
      NativeFacebookNotConfiguredError,
      isNativeFacebookSignInEnabled,
      signInWithNativeFacebook,
    } = await import("@mobile/auth/nativeFacebookAuth");

    expect(isNativeFacebookSignInEnabled()).toBe(false);
    await expect(signInWithNativeFacebook()).rejects.toBeInstanceOf(
      NativeFacebookNotConfiguredError,
    );
    expect(initializeNativeFacebookSdk).not.toHaveBeenCalled();
    expect(getAuth).not.toHaveBeenCalled();
  });

  it("keeps iOS disabled until its Limited Login nonce/token flow is implemented", async () => {
    configureFacebook();
    platformState.OS = "ios";

    const {
      NativeFacebookNotConfiguredError,
      isNativeFacebookSignInEnabled,
      signInWithNativeFacebook,
    } = await import("@mobile/auth/nativeFacebookAuth");

    expect(isNativeFacebookSignInEnabled()).toBe(false);
    await expect(signInWithNativeFacebook()).rejects.toBeInstanceOf(
      NativeFacebookNotConfiguredError,
    );
    expect(logInWithPermissions).not.toHaveBeenCalled();
  });

  it("uses the Meta SDK access token to create a Firebase credential", async () => {
    configureFacebook();
    logInWithPermissions.mockResolvedValue({ isCancelled: false });
    getCurrentAccessToken.mockResolvedValue({
      accessToken: "meta-access-token",
    });
    const getIdToken = vi.fn().mockResolvedValue("firebase-id-token");
    signInWithCredential.mockResolvedValue({ user: { getIdToken } });

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).resolves.toEqual({
      idToken: "firebase-id-token",
    });

    expect(initializeNativeFacebookSdk).toHaveBeenCalledOnce();
    expect(logInWithPermissions).toHaveBeenCalledWith([
      "public_profile",
      "email",
    ]);
    expect(getCurrentAccessToken).toHaveBeenCalledOnce();
    expect(credential).toHaveBeenCalledWith("meta-access-token");
    expect(signInWithCredential).toHaveBeenCalledWith(
      { kind: "rnfb-auth" },
      facebookCredential,
    );
    expect(getIdToken).toHaveBeenCalledOnce();
    expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    expect(rnfbSignOut).toHaveBeenCalledWith({ kind: "rnfb-auth" });
    expect(secureStoreItems.size).toBe(0);
    expect(lifecycleEvents).not.toContain("fbsdk-root-import");
    expect(lifecycleEvents.slice(0, 4)).toEqual([
      "marker-write",
      "facebook-init",
      "fbsdk-login-native",
      "fbsdk-token-native",
    ]);
  });

  it("maps a resolved Meta cancellation to the shared silent-cancel code", async () => {
    configureFacebook();
    logInWithPermissions.mockResolvedValue({ isCancelled: true });

    const { NativeFacebookSignInCancelledError, signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toMatchObject({
      code: "auth/user-cancelled",
      name: NativeFacebookSignInCancelledError.name,
    });
    expect(getCurrentAccessToken).not.toHaveBeenCalled();
    expect(signInWithCredential).not.toHaveBeenCalled();
    expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    expect(rnfbSignOut).not.toHaveBeenCalled();
    expect(secureStoreItems.size).toBe(0);
  });

  it("keeps cleanup debt until the awaited native logout completes", async () => {
    configureFacebook();
    logInWithPermissions.mockResolvedValue({ isCancelled: true });
    let releaseLogout!: () => void;
    logoutNativeFacebookSdk.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseLogout = resolve;
        }),
    );

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");
    const signIn = signInWithNativeFacebook();

    await vi.waitFor(() => {
      expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    });
    expect(secureStoreItems.get(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY)).toBe("1");

    releaseLogout();
    await expect(signIn).rejects.toMatchObject({ code: "auth/user-cancelled" });
    expect(secureStoreItems.size).toBe(0);
  });

  it("records cleanup intent before initializing or opening Meta", async () => {
    configureFacebook();
    secureStoreSetItem.mockRejectedValueOnce(
      new Error("cleanup marker unavailable"),
    );

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toThrow(
      "cleanup marker unavailable",
    );
    expect(initializeNativeFacebookSdk).not.toHaveBeenCalled();
    expect(logInWithPermissions).not.toHaveBeenCalled();
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
  });

  it("retains cleanup debt without calling Meta logout when deferred initialization fails", async () => {
    configureFacebook();
    initializeNativeFacebookSdk.mockRejectedValueOnce(
      new Error("deferred initialization failed"),
    );

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toThrow(
      "deferred initialization failed",
    );
    expect(logInWithPermissions).not.toHaveBeenCalled();
    expect(logoutNativeFacebookSdk).not.toHaveBeenCalled();
    expect(secureStoreItems.get(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY)).toBe("1");
  });

  it("clears interrupted Meta state before opening a new account picker", async () => {
    configureFacebook();
    secureStoreItems.set(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY, "1");
    logInWithPermissions.mockResolvedValue({ isCancelled: true });

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toMatchObject({
      code: "auth/user-cancelled",
    });
    expect(initializeNativeFacebookSdk).toHaveBeenCalledTimes(2);
    expect(logoutNativeFacebookSdk).toHaveBeenCalledTimes(2);
    expect(logoutNativeFacebookSdk.mock.invocationCallOrder[0]).toBeLessThan(
      logInWithPermissions.mock.invocationCallOrder[0]!,
    );
    expect(secureStoreItems.size).toBe(0);
  });

  it("cleans Meta state when opening its account picker rejects", async () => {
    configureFacebook();
    logInWithPermissions.mockRejectedValueOnce(
      new Error("Meta account picker failed"),
    );

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toThrow(
      "Meta account picker failed",
    );
    expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    expect(secureStoreItems.size).toBe(0);
  });

  it("fails before Firebase when Meta returns no access token", async () => {
    configureFacebook();
    logInWithPermissions.mockResolvedValue({ isCancelled: false });
    getCurrentAccessToken.mockResolvedValue(null);

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toThrow(
      "Facebook Sign-In did not return an access token.",
    );
    expect(credential).not.toHaveBeenCalled();
    expect(signInWithCredential).not.toHaveBeenCalled();
    expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    expect(rnfbSignOut).toHaveBeenCalledOnce();
    expect(secureStoreItems.size).toBe(0);
  });

  it("fails closed when either local provider session cannot be cleared", async () => {
    configureFacebook();
    logInWithPermissions.mockResolvedValue({ isCancelled: false });
    getCurrentAccessToken.mockResolvedValue({
      accessToken: "meta-access-token",
    });
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("firebase-id-token") },
    });
    logoutNativeFacebookSdk.mockRejectedValueOnce(
      new Error("meta cleanup failed"),
    );

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toThrow(
      "Facebook Sign-In provider cleanup failed.",
    );
    expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    expect(rnfbSignOut).toHaveBeenCalledOnce();
    expect(secureStoreItems.size).toBe(1);
  });

  it("clears Meta state when RNFirebase auth lookup fails after login", async () => {
    configureFacebook();
    logInWithPermissions.mockResolvedValue({ isCancelled: false });
    getAuth.mockImplementationOnce(() => {
      throw new Error("RNFirebase auth unavailable");
    });

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toThrow(
      "RNFirebase auth unavailable",
    );
    expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    expect(rnfbSignOut).not.toHaveBeenCalled();
  });

  it("preserves an undefined provider rejection while still clearing both sessions", async () => {
    configureFacebook();
    logInWithPermissions.mockResolvedValue({ isCancelled: false });
    getCurrentAccessToken.mockResolvedValue({
      accessToken: "meta-access-token",
    });
    signInWithCredential.mockRejectedValueOnce(undefined);

    const { signInWithNativeFacebook } =
      await import("@mobile/auth/nativeFacebookAuth");

    await expect(signInWithNativeFacebook()).rejects.toBeUndefined();
    expect(logoutNativeFacebookSdk).toHaveBeenCalledOnce();
    expect(rnfbSignOut).toHaveBeenCalledOnce();
  });

  it("parses the provider allowlist without accepting partial names", async () => {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "Facebook-Lite");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_APP_ID", "123456789");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN", "public-client-token");

    const { isNativeFacebookSignInEnabled } =
      await import("@mobile/auth/nativeFacebookAuth");

    expect(isNativeFacebookSignInEnabled()).toBe(false);

    vi.stubEnv(
      "EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS",
      " Facebook-Lite , FACEBOOK ",
    );
    expect(isNativeFacebookSignInEnabled()).toBe(true);
  });
});
