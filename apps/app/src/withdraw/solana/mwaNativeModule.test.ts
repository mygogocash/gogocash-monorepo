import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * #2997 "the MWA module is present": the Android probe asks the TurboModule
 * registry for the module the MWA package reads with getEnforcing, without
 * importing the package. A binary built before B2 (an OTA onto an older
 * build) has no such module, so the Solana option stays hidden there.
 * Every other platform resolves the default file, which is always false and
 * never names the module (the web bundle must not contain it).
 */

const native = vi.hoisted(() => ({
  os: "android",
  get: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return native.os;
    },
  },
  TurboModuleRegistry: { get: native.get },
}));

describe("isMobileWalletNativeModulePresent (Android)", () => {
  afterEach(() => {
    native.os = "android";
    native.get.mockReset();
  });

  it("is true when the registry has SolanaMobileWalletAdapter", async () => {
    native.get.mockReturnValue({});
    const { isMobileWalletNativeModulePresent } = await import(
      "./mwaNativeModule.android"
    );
    expect(isMobileWalletNativeModulePresent()).toBe(true);
    expect(native.get).toHaveBeenCalledWith("SolanaMobileWalletAdapter");
  });

  it("is false when the binary has no such module", async () => {
    native.get.mockReturnValue(null);
    const { isMobileWalletNativeModulePresent } = await import(
      "./mwaNativeModule.android"
    );
    expect(isMobileWalletNativeModulePresent()).toBe(false);
  });

  it("is false when the registry throws", async () => {
    native.get.mockImplementation(() => {
      throw new Error("registry unavailable");
    });
    const { isMobileWalletNativeModulePresent } = await import(
      "./mwaNativeModule.android"
    );
    expect(isMobileWalletNativeModulePresent()).toBe(false);
  });
});

describe("isMobileWalletNativeModulePresent (default file)", () => {
  it("is always false and never probes", async () => {
    const { isMobileWalletNativeModulePresent } = await import(
      "./mwaNativeModule"
    );
    expect(isMobileWalletNativeModulePresent()).toBe(false);
    expect(native.get).not.toHaveBeenCalled();
  });
});
