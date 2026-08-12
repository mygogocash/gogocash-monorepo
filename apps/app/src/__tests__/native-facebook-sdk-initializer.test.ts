import { beforeEach, describe, expect, it, vi } from "vitest";

const platformState = { OS: "android" as "android" | "ios" };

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

describe("nativeFacebookSdkInitializer", () => {
  beforeEach(() => {
    platformState.OS = "android";
    vi.resetModules();
  });

  it("initializes the linked Android bridge after the caller's consent gate", async () => {
    const initialize = vi.fn(async () => {});
    const { initializeNativeFacebookSdk } =
      await import("@mobile/auth/nativeFacebookSdkInitializer");

    await initializeNativeFacebookSdk(() => ({
      initialize,
      logout: vi.fn(async () => {}),
    }));

    expect(initialize).toHaveBeenCalledOnce();
  });

  it("awaits provider logout through the linked Android bridge", async () => {
    const logout = vi.fn(async () => {});
    const { logoutNativeFacebookSdk } =
      await import("@mobile/auth/nativeFacebookSdkInitializer");

    await logoutNativeFacebookSdk(() => ({
      initialize: vi.fn(async () => {}),
      logout,
    }));

    expect(logout).toHaveBeenCalledOnce();
  });

  it("fails closed when the Android bridge is missing", async () => {
    const { initializeNativeFacebookSdk } =
      await import("@mobile/auth/nativeFacebookSdkInitializer");

    await expect(initializeNativeFacebookSdk(() => null)).rejects.toThrow(
      "deferred initializer is unavailable",
    );
  });

  it("never loads the Android bridge on iOS", async () => {
    platformState.OS = "ios";
    const loadNativeModule = vi.fn(() => ({
      initialize: vi.fn(async () => {}),
      logout: vi.fn(async () => {}),
    }));
    const { initializeNativeFacebookSdk } =
      await import("@mobile/auth/nativeFacebookSdkInitializer");

    await expect(initializeNativeFacebookSdk(loadNativeModule)).rejects.toThrow(
      "deferred initializer is unavailable",
    );
    expect(loadNativeModule).not.toHaveBeenCalled();
  });
});
