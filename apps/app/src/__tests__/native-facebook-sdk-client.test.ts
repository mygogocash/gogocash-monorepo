import { beforeEach, describe, expect, it, vi } from "vitest";

const nativeModulesState: Record<string, unknown> = {};

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get NativeModules() {
      return nativeModulesState;
    },
  };
});

describe("nativeFacebookSdkClient", () => {
  beforeEach(() => {
    vi.resetModules();
    for (const key of Object.keys(nativeModulesState)) {
      delete nativeModulesState[key];
    }
  });

  it("fails closed when the login bridge is absent", async () => {
    const { openNativeFacebookLogin } =
      await import("@mobile/auth/nativeFacebookSdkClient");

    expect(() => openNativeFacebookLogin(["email"])).toThrow(
      "Native Facebook sign-in is unavailable on this build.",
    );
  });

  it("fails closed when the access-token bridge is absent", async () => {
    const { readNativeFacebookAccessToken } =
      await import("@mobile/auth/nativeFacebookSdkClient");

    expect(() => readNativeFacebookAccessToken()).toThrow(
      "Native Facebook sign-in is unavailable on this build.",
    );
  });

  it("turns a synchronous access-token bridge failure into a rejection", async () => {
    nativeModulesState.FBAccessToken = {
      getCurrentAccessToken() {
        throw new Error("token bridge failed");
      },
    };
    const { readNativeFacebookAccessToken } =
      await import("@mobile/auth/nativeFacebookSdkClient");

    await expect(readNativeFacebookAccessToken()).rejects.toThrow(
      "token bridge failed",
    );
  });
});
