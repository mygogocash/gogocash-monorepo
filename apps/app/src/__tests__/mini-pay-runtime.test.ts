import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isMiniPayRuntime,
  readMiniPayEthereumProvider,
} from "@mobile/auth/miniPayRuntime";
import * as minipaySiwe from "@mobile/auth/minipaySiwe";

/*
 * #5364 moved the MiniPay runtime check out of minipaySiwe.ts into its own
 * module, so the build-header reader can use it without a require cycle. These
 * pin the parts of the check the existing minipay-siwe cases did not reach.
 */

const originalOS = Platform.OS;

afterEach(() => {
  (Platform as { OS: string }).OS = originalOS;
  vi.unstubAllGlobals();
});

describe("MiniPay runtime check (#5364)", () => {
  it("minipaySiwe still exports the same check", () => {
    expect(minipaySiwe.isMiniPayRuntime).toBe(isMiniPayRuntime);
    expect(minipaySiwe.readMiniPayEthereumProvider).toBe(
      readMiniPayEthereumProvider,
    );
  });

  it("does not hand back a wallet that is not MiniPay", () => {
    vi.stubGlobal("window", {
      ethereum: { isMetaMask: true, request: vi.fn() },
    });
    expect(readMiniPayEthereumProvider()).toBeNull();
  });

  it("does not hand back a provider that cannot take requests", () => {
    vi.stubGlobal("window", { ethereum: { isMiniPay: true } });
    expect(readMiniPayEthereumProvider()).toBeNull();
    expect(isMiniPayRuntime()).toBe(false);
  });

  it.each(["android", "ios"])(
    "a %s build is never MiniPay, whatever the window holds",
    (os) => {
      (Platform as { OS: string }).OS = os;
      vi.stubGlobal("window", {
        ethereum: { isMiniPay: true, request: vi.fn() },
      });
      expect(readMiniPayEthereumProvider()).toBeNull();
      expect(isMiniPayRuntime()).toBe(false);
    },
  );
});
