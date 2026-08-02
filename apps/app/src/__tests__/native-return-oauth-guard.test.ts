// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearNativeReturnAutoStarted,
  markNativeReturnAutoStarted,
  readNativeReturnAutoStarted,
} from "@mobile/auth/nativeReturnOAuthGuard";

describe("nativeReturnOAuthGuard", () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.useRealTimers();
  });

  it("mark/read/clear > given google > round-trips the per-provider flag", () => {
    expect(readNativeReturnAutoStarted("google")).toBe(false);
    markNativeReturnAutoStarted("google", "attempt-a");
    expect(readNativeReturnAutoStarted("google", "attempt-a")).toBe(true);
    expect(readNativeReturnAutoStarted("google", "attempt-b")).toBe(false);
    expect(readNativeReturnAutoStarted("facebook")).toBe(false);
    clearNativeReturnAutoStarted("google");
    expect(readNativeReturnAutoStarted("google")).toBe(false);
  });

  it("attempt marker expires instead of suppressing a newer browser login", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T00:00:00Z"));
    markNativeReturnAutoStarted("google", "attempt-a");
    vi.advanceTimersByTime(10 * 60 * 1_000);

    expect(readNativeReturnAutoStarted("google", "attempt-a")).toBe(false);
  });
});
