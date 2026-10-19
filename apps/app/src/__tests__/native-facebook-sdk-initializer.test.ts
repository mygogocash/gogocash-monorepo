import { beforeEach, describe, expect, it, vi } from "vitest";

const platformState = { OS: "android" as "android" | "ios" };
const iosSdk = { initializeSDK: vi.fn(), linked: true, logOut: vi.fn() };

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get NativeModules() {
      if (!iosSdk.linked) return {};
      return {
        FBLoginManager: { logOut: () => iosSdk.logOut() },
        FBSettings: { initializeSDK: () => iosSdk.initializeSDK() },
      };
    },
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

describe("nativeFacebookSdkInitializer", () => {
  beforeEach(() => {
    platformState.OS = "android";
    iosSdk.linked = true;
    iosSdk.initializeSDK.mockReset();
    iosSdk.logOut.mockReset();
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

  it("iOS > starts Meta's SDK only when called (after the consent gate), never through the Android bridge", async () => {
    // plugins/withFacebookIosDeferredInit.js keeps the SDK from starting at launch;
    // this call is the only start.
    platformState.OS = "ios";
    const loadNativeModule = vi.fn(() => ({
      initialize: vi.fn(async () => {}),
      logout: vi.fn(async () => {}),
    }));
    const { initializeNativeFacebookSdk, logoutNativeFacebookSdk } =
      await import("@mobile/auth/nativeFacebookSdkInitializer");

    expect(iosSdk.initializeSDK).not.toHaveBeenCalled();
    await initializeNativeFacebookSdk(loadNativeModule);
    expect(iosSdk.initializeSDK).toHaveBeenCalledOnce();
    await logoutNativeFacebookSdk(loadNativeModule);
    expect(iosSdk.logOut).toHaveBeenCalledOnce();
    expect(loadNativeModule).not.toHaveBeenCalled();
  });

  it("iOS > fails closed on a binary without the Meta SDK", async () => {
    platformState.OS = "ios";
    iosSdk.linked = false;
    const { initializeNativeFacebookSdk, logoutNativeFacebookSdk } =
      await import("@mobile/auth/nativeFacebookSdkInitializer");

    await expect(initializeNativeFacebookSdk()).rejects.toThrow("unavailable");
    await expect(logoutNativeFacebookSdk()).rejects.toThrow("unavailable");
  });
});
