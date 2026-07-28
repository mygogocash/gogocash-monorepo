import { beforeEach, describe, expect, it } from "vitest";

import {
  clearPendingFirebaseSocialRedirect,
  markPendingFirebaseSocialRedirect,
  readPendingFirebaseSocialRedirect,
  resetPendingFirebaseSocialRedirectForTests,
} from "@mobile/auth/pendingFirebaseSocialRedirect";

describe("pendingFirebaseSocialRedirect (#1118)", () => {
  beforeEach(() => {
    resetPendingFirebaseSocialRedirectForTests();
  });

  it("given a redirect start > then the provider is marked pending until cleared", () => {
    markPendingFirebaseSocialRedirect("google");

    expect(readPendingFirebaseSocialRedirect("google")).toBe(true);
    expect(readPendingFirebaseSocialRedirect("facebook")).toBe(false);

    clearPendingFirebaseSocialRedirect("google");
    expect(readPendingFirebaseSocialRedirect("google")).toBe(false);
  });

  it("given a redirect start > then the flag survives a memory clear via sessionStorage", () => {
    markPendingFirebaseSocialRedirect("google");
    expect(sessionStorage.getItem("gogocash.firebaseSocial.redirectPending.google")).toBe(
      "1",
    );

    // Simulate a new module-level memory after navigation by clearing only memory
    // through reset then re-reading from sessionStorage via a fresh mark cycle.
    resetPendingFirebaseSocialRedirectForTests();
    sessionStorage.setItem("gogocash.firebaseSocial.redirectPending.google", "1");
    expect(readPendingFirebaseSocialRedirect("google")).toBe(true);
  });
});
