import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const isAvailableAsync = vi.fn(async () => true);

vi.mock("expo-apple-authentication", () => ({
  isAvailableAsync: () => isAvailableAsync(),
}));

describe("useNativeAppleSignInAvailable / entitlement gate", () => {
  beforeEach(() => {
    vi.resetModules();
    isAvailableAsync.mockReset();
    isAvailableAsync.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.doUnmock("expo-constants");
    vi.doUnmock("react-native");
  });

  it("isAppleSignInEntitlementEnabled > false when extra flag is off", async () => {
    vi.doMock("expo-constants", () => ({
      default: {
        expoConfig: { extra: { appleSignInEntitlementEnabled: false } },
      },
    }));
    vi.doMock("react-native", () => ({
      Platform: { OS: "ios" },
    }));
    const { isAppleSignInEntitlementEnabled } = await import(
      "@mobile/auth/useNativeAppleSignInAvailable"
    );
    expect(isAppleSignInEntitlementEnabled()).toBe(false);
  });

  it("isAppleSignInEntitlementEnabled > true only when extra flag is exactly true", async () => {
    vi.doMock("expo-constants", () => ({
      default: {
        expoConfig: { extra: { appleSignInEntitlementEnabled: true } },
      },
    }));
    vi.doMock("react-native", () => ({
      Platform: { OS: "ios" },
    }));
    const { isAppleSignInEntitlementEnabled } = await import(
      "@mobile/auth/useNativeAppleSignInAvailable"
    );
    expect(isAppleSignInEntitlementEnabled()).toBe(true);
  });
});

describe("app.config Option A entitlement", () => {
  // Option A: Identifiers has Sign In with Apple on `co.gogocash.app`, so the
  // App Store profile carries `com.apple.developer.applesignin` and the binary
  // may claim it. All four sites move together — `ios.usesAppleSignIn` drives
  // signing, the vendor plugin writes the entitlement, the trailing
  // withOptionalAppleSignInEntitlement stops stripping it, and `extra` is what
  // JS reads to decide whether to advertise the button. A build with any one of
  // them out of step either fails to sign or ships a button that faults.
  it("ships usesAppleSignIn true and mirrors it in extra (Option A)", async () => {
    const { createRequire } = await import("node:module");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const require = createRequire(import.meta.url);
    const configPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../app.config.js",
    );
    delete require.cache[require.resolve(configPath)];
    const loadConfig = require(configPath) as (ctx: {
      config: Record<string, unknown>;
    }) => {
      ios?: { usesAppleSignIn?: boolean };
      extra?: { appleSignInEntitlementEnabled?: boolean };
      plugins?: unknown[];
    };
    const config = loadConfig({ config: {} });
    expect(config.ios?.usesAppleSignIn).toBe(true);
    expect(config.extra?.appleSignInEntitlementEnabled).toBe(true);
    expect(config.plugins).toContain("expo-apple-authentication");
    expect(config.plugins).toEqual(
      expect.arrayContaining([
        [
          "./plugins/withOptionalAppleSignInEntitlement",
          { enabled: true },
        ],
      ]),
    );
  });
});
