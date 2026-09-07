import { describe, expect, it } from "vitest";

import {
  SIGN_IN_PATH,
  shouldRedirectToSignInOn401,
  signInHrefFor,
} from "./client";

describe("shouldRedirectToSignInOn401", () => {
  const base = {
    status: 401 as number | undefined,
    realApi: true,
    isBrowser: true,
    pathname: "/policy",
  };

  it("given a 401 in the browser against the real API > then redirects to sign-in", () => {
    expect(shouldRedirectToSignInOn401(base)).toBe(true);
    expect(SIGN_IN_PATH).toBe("/signin");
  });

  it("given a non-401 status > then does not redirect", () => {
    expect(shouldRedirectToSignInOn401({ ...base, status: 403 })).toBe(false);
    expect(shouldRedirectToSignInOn401({ ...base, status: undefined })).toBe(
      false,
    );
  });

  it("given mock mode > then does not redirect (mock login legitimately 401s)", () => {
    expect(shouldRedirectToSignInOn401({ ...base, realApi: false })).toBe(
      false,
    );
  });

  it("given a non-browser context > then does not redirect", () => {
    expect(shouldRedirectToSignInOn401({ ...base, isBrowser: false })).toBe(
      false,
    );
  });

  it("given the browser is already on the sign-in page > then does not redirect (no reload loop)", () => {
    expect(shouldRedirectToSignInOn401({ ...base, pathname: "/signin" })).toBe(
      false,
    );
  });

  it("given a resource-not-found 401 body > then does not redirect (not session expiry)", () => {
    expect(
      shouldRedirectToSignInOn401({
        ...base,
        data: { message: "User not found" },
      }),
    ).toBe(false);
  });
});

/**
 * #2263 — a session that expires mid-visit must come back to the same place.
 *
 * The edge gate and AuthGuard both preserve the deep link now, but this is the
 * third way an operator reaches /signin: an in-flight request 401s. Without a
 * callback the ops-alert link survives login only if the session was already
 * gone when they clicked it, and is lost if it expires while they read.
 */
describe("signInHrefFor", () => {
  it("carries the current path and query back as callbackUrl", () => {
    const href = signInHrefFor("/brands", "?status=pending_review");
    const url = new URL(href, "https://admin.gogocash.co");
    expect(url.pathname).toBe("/signin");
    expect(url.searchParams.get("callbackUrl")).toBe(
      "/brands?status=pending_review",
    );
  });

  it("omits the callback for a bare sign-in bounce with nothing to return to", () => {
    expect(signInHrefFor("", "")).toBe(SIGN_IN_PATH);
  });

  it("refuses a callback the redirect guard would reject", () => {
    // A path a browser would strip back into a protocol-relative URL.
    expect(signInHrefFor("/\t/evil.com", "")).toBe(SIGN_IN_PATH);
  });

  it("does not point back at the sign-in page itself", () => {
    expect(signInHrefFor(SIGN_IN_PATH, "?callbackUrl=%2Fbrands")).toBe(
      SIGN_IN_PATH,
    );
  });
});
