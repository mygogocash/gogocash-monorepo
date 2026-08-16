import { describe, expect, it } from "vitest";

import { shouldInvalidateSessionOnUnauthorized } from "@mobile/api/sharedClient";

/**
 * A fixtures build must not let a real backend delete its local session.
 *
 * The fixtures web preview (`EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=fixtures`) signs in
 * with a demo token that no backend will ever accept. Any session-bound request
 * that still reaches `api-staging.gogocash.co` therefore comes back 401, and the
 * credential-scoped teardown in `sharedClient` deletes the stored session —
 * bouncing the reviewer to /login moments after every page load and making every
 * authenticated screen unreviewable in a browser.
 *
 * The 401 is meaningless in that mode: it says the REAL backend does not know
 * this fixture identity, which was never in question. Only a backend-mode 401
 * carries the meaning the teardown exists to act on.
 */
describe("shouldInvalidateSessionOnUnauthorized", () => {
  it("given a fixtures build > then a 401 never tears down the local session", () => {
    expect(shouldInvalidateSessionOnUnauthorized("fixtures")).toBe(false);
  });

  it("given a disabled-account build > then a 401 never tears down the local session", () => {
    expect(shouldInvalidateSessionOnUnauthorized("disabled")).toBe(false);
  });

  it("given a backend build > then a 401 still tears the session down", () => {
    // The production path must be completely unchanged: a real 401 against a
    // real session is exactly what this teardown is for.
    expect(shouldInvalidateSessionOnUnauthorized("backend")).toBe(true);
  });
});
