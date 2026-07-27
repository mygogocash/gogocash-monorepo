// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";

import {
  clearNativeReturnAutoStarted,
  markNativeReturnAutoStarted,
  readNativeReturnAutoStarted,
} from "@mobile/auth/nativeReturnOAuthGuard";

describe("nativeReturnOAuthGuard", () => {
  afterEach(() => {
    sessionStorage.clear();
  });

  it("mark/read/clear > given google > round-trips the per-provider flag", () => {
    expect(readNativeReturnAutoStarted("google")).toBe(false);
    markNativeReturnAutoStarted("google");
    expect(readNativeReturnAutoStarted("google")).toBe(true);
    expect(readNativeReturnAutoStarted("facebook")).toBe(false);
    clearNativeReturnAutoStarted("google");
    expect(readNativeReturnAutoStarted("google")).toBe(false);
  });
});
