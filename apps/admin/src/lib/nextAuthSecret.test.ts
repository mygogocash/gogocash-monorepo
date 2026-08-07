import { describe, expect, it } from "vitest";

import { DEV_NEXTAUTH_SECRET, resolveNextAuthSecret } from "./nextAuthSecret";

/**
 * Signing in worked and still left the operator on the sign-in page.
 *
 * `proxy.ts` reads NEXTAUTH_SECRET and, when it is absent, skips `getToken`
 * entirely and treats the request as unauthenticated. So every protected route
 * redirected to /signin?callbackUrl=..., the credentials callback returned 200
 * and set a real session, and the next navigation bounced straight back. No
 * error surfaced anywhere — it reads exactly like a broken password.
 *
 * Running `npm run dev` in apps/admin does not set the variable; only
 * e2e-stack.sh does. A local admin therefore could not be signed in at all.
 */
describe("resolveNextAuthSecret", () => {
  it("given a configured secret > then it is used unchanged", () => {
    expect(
      resolveNextAuthSecret({
        NEXTAUTH_SECRET: "real-secret",
        NODE_ENV: "production",
      }),
    ).toBe("real-secret");
  });

  it("given no secret in development > then a stable local fallback is used", () => {
    expect(resolveNextAuthSecret({ NODE_ENV: "development" })).toBe(
      DEV_NEXTAUTH_SECRET,
    );
  });

  /**
   * The fallback must be the SAME value on both sides. The sign-in route
   * encrypts the session with it and the proxy decrypts with it; two different
   * values would reproduce the original bounce with extra steps.
   */
  it("given repeated calls in development > then the fallback is stable", () => {
    expect(resolveNextAuthSecret({ NODE_ENV: "development" })).toBe(
      resolveNextAuthSecret({ NODE_ENV: "development" }),
    );
  });

  /**
   * Fail closed off development. A hardcoded fallback in a deployed
   * environment would let anyone forge an admin session, so an unset secret
   * must keep refusing rather than quietly become guessable.
   */
  it.each(["production", "test", undefined])(
    "given no secret with NODE_ENV=%s > then no secret is returned",
    (nodeEnv) => {
      expect(resolveNextAuthSecret({ NODE_ENV: nodeEnv })).toBeUndefined();
    },
  );

  it("given an empty-string secret in production > then no secret is returned", () => {
    expect(
      resolveNextAuthSecret({ NEXTAUTH_SECRET: "   ", NODE_ENV: "production" }),
    ).toBeUndefined();
  });
});
