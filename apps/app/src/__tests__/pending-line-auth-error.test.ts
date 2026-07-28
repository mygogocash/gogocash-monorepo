// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";

import {
  consumePendingLineAuthError,
  peekPendingLineAuthError,
  resetPendingLineAuthErrorForTests,
  setPendingLineAuthError,
} from "@mobile/auth/pendingLineAuthError";

describe("pendingLineAuthError (#1053)", () => {
  afterEach(() => {
    resetPendingLineAuthErrorForTests();
  });

  it("given a callback failure payload > then peek reads it and consume clears it once", () => {
    setPendingLineAuthError({
      body: "Return to sign in and try LINE again.",
      kind: "session-expired",
      title: "LINE sign-in expired",
    });

    expect(peekPendingLineAuthError()).toEqual({
      body: "Return to sign in and try LINE again.",
      kind: "session-expired",
      title: "LINE sign-in expired",
    });

    expect(consumePendingLineAuthError()).toEqual({
      body: "Return to sign in and try LINE again.",
      kind: "session-expired",
      title: "LINE sign-in expired",
    });
    expect(peekPendingLineAuthError()).toBeNull();
    expect(consumePendingLineAuthError()).toBeNull();
  });

  it("given sessionStorage is available > then survives an in-memory reset of only the memory flag", () => {
    setPendingLineAuthError({
      body: "Something went wrong. Please try again.",
      kind: "error",
      title: "Could not sign in with LINE",
    });

    expect(window.sessionStorage.getItem("gogocash.pendingLineAuthError.v1")).toBeTruthy();
    expect(peekPendingLineAuthError()?.kind).toBe("error");
  });

  it("pendingLineAuthError > given corrupt or incomplete sessionStorage payloads > then peeks null instead of surfacing junk", () => {
    const key = "gogocash.pendingLineAuthError.v1";

    window.sessionStorage.setItem(key, "{not-json");
    expect(peekPendingLineAuthError()).toBeNull();

    window.sessionStorage.setItem(
      key,
      JSON.stringify({ body: "  ", kind: "error", title: "LINE failed" }),
    );
    expect(peekPendingLineAuthError()).toBeNull();

    window.sessionStorage.setItem(
      key,
      JSON.stringify({ body: "Try again", kind: "error" }),
    );
    expect(peekPendingLineAuthError()).toBeNull();

    window.sessionStorage.setItem(key, JSON.stringify(["not", "an", "object"]));
    expect(peekPendingLineAuthError()).toBeNull();
  });

  it("pendingLineAuthError > given blank kind > then defaults kind to error after trim", () => {
    setPendingLineAuthError({
      body: "  Return to sign in.  ",
      kind: "   ",
      title: "  LINE sign-in failed  ",
    });

    expect(peekPendingLineAuthError()).toEqual({
      body: "Return to sign in.",
      kind: "error",
      title: "LINE sign-in failed",
    });
  });
});
