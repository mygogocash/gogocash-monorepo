import { beforeEach, describe, expect, it, vi } from "vitest";

import { NATIVE_LINE_CLEANUP_PENDING_KEY } from "@mobile/auth/nativeLineSessionMarker";

const platformState = { OS: "android" as "android" | "ios" | "web" };
const lifecycleEvents: string[] = [];
const setup = vi.fn();
const login = vi.fn();
const logout = vi.fn();
const getProfile = vi.fn();
const secureStoreItems = new Map<string, string>();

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
  deleteItemAsync: async (key: string) => {
    secureStoreItems.delete(key);
  },
  getItemAsync: async (key: string) => secureStoreItems.get(key) ?? null,
  isAvailableAsync: async () => true,
  setItemAsync: async (key: string, value: string) => {
    secureStoreItems.set(key, value);
  },
}));

vi.mock("@xmartlabs/react-native-line", () => {
  lifecycleEvents.push("line-sdk-root-import");
  return {
    default: {
      getProfile: (...args: unknown[]) => getProfile(...args),
      login: (...args: unknown[]) => login(...args),
      logout: (...args: unknown[]) => logout(...args),
      setup: (...args: unknown[]) => setup(...args),
    },
  };
});

describe("nativeLineAuth", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    platformState.OS = "android";
    lifecycleEvents.length = 0;
    secureStoreItems.clear();
    setup.mockReset();
    setup.mockResolvedValue(undefined);
    login.mockReset();
    logout.mockReset();
    logout.mockResolvedValue(undefined);
    getProfile.mockReset();
  });

  function configureLine() {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "google,line");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");
  }

  it("android with allowlist and channel id > then true", async () => {
    configureLine();
    const { isNativeLineSignInEnabled } =
      await import("@mobile/auth/nativeLineAuth");
    expect(isNativeLineSignInEnabled()).toBe(true);
  });

  it("android missing the allowlist > then false, so the button stays hidden", async () => {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "google");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");
    const { isNativeLineSignInEnabled } =
      await import("@mobile/auth/nativeLineAuth");
    expect(isNativeLineSignInEnabled()).toBe(false);
  });

  it("iOS never loads the LINE TurboModule", async () => {
    configureLine();
    platformState.OS = "ios";
    const {
      NativeLineNotConfiguredError,
      isNativeLineSignInEnabled,
      signInWithNativeLine,
    } = await import("@mobile/auth/nativeLineAuth");

    expect(isNativeLineSignInEnabled()).toBe(false);
    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineNotConfiguredError,
    );
    expect(lifecycleEvents).not.toContain("line-sdk-root-import");
    expect(setup).not.toHaveBeenCalled();
  });

  it("fails closed before loading the LINE SDK when config is incomplete", async () => {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "line");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "");
    const {
      NativeLineNotConfiguredError,
      isNativeLineSignInEnabled,
      signInWithNativeLine,
    } = await import("@mobile/auth/nativeLineAuth");

    expect(isNativeLineSignInEnabled()).toBe(false);
    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineNotConfiguredError,
    );
    expect(lifecycleEvents).not.toContain("line-sdk-root-import");
    expect(setup).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it("exchanges a LINE access token and profile without Firebase", async () => {
    configureLine();
    login.mockResolvedValue({
      accessToken: { accessToken: "line-access-token" },
      userProfile: {
        displayName: "Mina",
        pictureUrl: "https://profile.line-scdn.net/mina.png",
        userId: "U123",
      },
    });

    const { signInWithNativeLine } = await import("@mobile/auth/nativeLineAuth");

    await expect(signInWithNativeLine()).resolves.toEqual({
      accessToken: "line-access-token",
      profile: {
        displayName: "Mina",
        pictureUrl: "https://profile.line-scdn.net/mina.png",
        userId: "U123",
      },
    });
    expect(setup).toHaveBeenCalledWith({ channelId: "2008237916" });
    expect(login).toHaveBeenCalledWith({ scopes: ["profile"] });
    expect(logout).not.toHaveBeenCalled();
    expect(secureStoreItems.get(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe("1");
  });

  it("maps LOGIN_CANCELLED to a silent user-cancelled error", async () => {
    configureLine();
    login.mockRejectedValue(
      Object.assign(new Error("Login was cancelled by the user"), {
        code: "LOGIN_CANCELLED",
      }),
    );

    const { NativeLineSignInCancelledError, signInWithNativeLine } =
      await import("@mobile/auth/nativeLineAuth");

    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineSignInCancelledError,
    );
    expect(logout).toHaveBeenCalledOnce();
  });

  it("maps CANCEL to a silent user-cancelled error", async () => {
    configureLine();
    login.mockRejectedValue(
      Object.assign(new Error("CANCEL"), { code: "CANCEL" }),
    );

    const { NativeLineSignInCancelledError, signInWithNativeLine } =
      await import("@mobile/auth/nativeLineAuth");

    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineSignInCancelledError,
    );
    await expect(signInWithNativeLine()).rejects.toMatchObject({
      code: "auth/user-cancelled",
    });
  });

  it("does not revoke the LINE token before the caller can exchange it", async () => {
    configureLine();
    login.mockResolvedValue({
      accessToken: { accessToken: "keep-this-token" },
      userProfile: { userId: "Ukeep" },
    });

    const { signInWithNativeLine } = await import("@mobile/auth/nativeLineAuth");
    const result = await signInWithNativeLine();

    expect(result.accessToken).toBe("keep-this-token");
    expect(logout).not.toHaveBeenCalled();
  });

  it("GoGoCash logout after a cold start still setups then revokes LINE", async () => {
    configureLine();
    secureStoreItems.set(NATIVE_LINE_CLEANUP_PENDING_KEY, "1");

    const { logoutNativeLineSdk } =
      await import("@mobile/auth/nativeLineSdkClient");
    await logoutNativeLineSdk();

    expect(setup).toHaveBeenCalledWith({ channelId: "2008237916" });
    expect(logout).toHaveBeenCalledOnce();
    expect(secureStoreItems.has(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe(false);
  });
});
