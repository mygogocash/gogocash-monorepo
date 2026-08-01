import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearPendingFirebaseSocialRedirect,
  findPendingFirebaseSocialRedirect,
  markPendingFirebaseSocialRedirect,
  readPendingFirebaseSocialRedirect,
  resetPendingFirebaseSocialRedirectForTests,
} from "@mobile/auth/pendingFirebaseSocialRedirect";

describe("pendingFirebaseSocialRedirect (#1118)", () => {
  beforeEach(() => {
    resetPendingFirebaseSocialRedirectForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("given a redirect start > then the provider is marked pending until cleared", () => {
    markPendingFirebaseSocialRedirect("google", "attempt-a");

    expect(readPendingFirebaseSocialRedirect("google", "attempt-a")).toBe(true);
    expect(readPendingFirebaseSocialRedirect("google", "attempt-b")).toBe(false);
    expect(readPendingFirebaseSocialRedirect("facebook")).toBe(false);

    clearPendingFirebaseSocialRedirect("google");
    expect(readPendingFirebaseSocialRedirect("google")).toBe(false);
  });

  it("findPendingFirebaseSocialRedirect > resumes the marked non-Google provider", () => {
    markPendingFirebaseSocialRedirect("facebook", "attempt-fb");

    expect(
      findPendingFirebaseSocialRedirect(
        ["google", "facebook", "apple"],
        "attempt-fb",
      ),
    ).toBe("facebook");
  });

  // Unit (node) project has no Web Storage; this persistence path needs DOM storage.
  it.skipIf(typeof globalThis.sessionStorage === "undefined")(
    "given a redirect start > then the flag survives a memory clear via sessionStorage",
    () => {
      markPendingFirebaseSocialRedirect("google");
      expect(
        sessionStorage.getItem("gogocash.firebaseSocial.redirectPending.google"),
      ).toContain('"attemptId":"web"');

      // Simulate a new module-level memory after navigation by clearing only memory
      // through reset then re-reading from sessionStorage via a fresh mark cycle.
      resetPendingFirebaseSocialRedirectForTests();
      sessionStorage.setItem(
        "gogocash.firebaseSocial.redirectPending.google",
        JSON.stringify({ attemptId: "web", expiresAt: Date.now() + 60_000 }),
      );
      expect(readPendingFirebaseSocialRedirect("google")).toBe(true);
    },
  );

  it("given an expired exact attempt marker > then it fails closed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T00:00:00Z"));
    markPendingFirebaseSocialRedirect("google", "attempt-a");
    vi.advanceTimersByTime(10 * 60 * 1_000);

    expect(readPendingFirebaseSocialRedirect("google", "attempt-a")).toBe(false);
  });
});
