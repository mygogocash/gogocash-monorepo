import { afterEach, describe, expect, it, vi } from "vitest";

describe("isNativeLineSignInEnabled", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.doUnmock("react-native");
  });

  it("android with allowlist and channel id > then true", async () => {
    vi.resetModules();
    vi.doMock("react-native", () => ({ Platform: { OS: "android" } }));
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "google,line");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");
    const { isNativeLineSignInEnabled } =
      await import("@mobile/auth/nativeLineAuth");
    expect(isNativeLineSignInEnabled()).toBe(true);
  });

  it("android missing the allowlist > then false, so the button stays hidden", async () => {
    vi.resetModules();
    vi.doMock("react-native", () => ({ Platform: { OS: "android" } }));
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "google");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");
    const { isNativeLineSignInEnabled } =
      await import("@mobile/auth/nativeLineAuth");
    expect(isNativeLineSignInEnabled()).toBe(false);
  });

  it("iOS never enables native LINE while Sign in with Apple is off", async () => {
    vi.resetModules();
    vi.doMock("react-native", () => ({ Platform: { OS: "ios" } }));
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "line");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");
    const { isNativeLineSignInEnabled } =
      await import("@mobile/auth/nativeLineAuth");
    expect(isNativeLineSignInEnabled()).toBe(false);
  });
});
