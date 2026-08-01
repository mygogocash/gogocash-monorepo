import { describe, expect, it } from "vitest";

import {
  resolveCustomerAccountResourceSessionScope,
} from "../account/customerAccountResourceQueryKey";

const subjectJwt = `header.${globalThis.btoa(
  JSON.stringify({ sub: "user-from-jwt" }),
)}.signature`;

describe("resolveCustomerAccountResourceSessionScope", () => {
  it("wallet > given a signed-in user id > then scopes cache entries to that identity", () => {
    expect(
      resolveCustomerAccountResourceSessionScope("wallet", {
        _id: "user-123",
        access_token: "jwt",
      }),
    ).toBe("user-123");
  });

  it("wallet > given only a JWT > then uses its non-secret subject scope", () => {
    expect(
      resolveCustomerAccountResourceSessionScope("wallet", {
        access_token: subjectJwt,
      }),
    ).toBe("jwt-sub:user-from-jwt");
  });

  it("wallet > given an opaque bearer > then fails closed without exposing it", () => {
    expect(
      resolveCustomerAccountResourceSessionScope("wallet", {
        access_token: "demo-session",
      }),
    ).toBe("anon");
  });

  it("topBrand > given any session > then stays on the shared public scope", () => {
    expect(
      resolveCustomerAccountResourceSessionScope("topBrand", {
        _id: "user-123",
        access_token: "jwt",
      }),
    ).toBe("public");
  });
});

/**
 * The MyCashback balance is per-user money. If `walletMyCashback` is missing from
 * AUTH_SCOPED_CUSTOMER_ACCOUNT_RESOURCE_IDS its cache key collapses to the shared
 * "public" scope, and one member's withdrawable MyCashback total is served from
 * cache to the next session on the device — a real balance shown to the wrong
 * person, next to a Withdraw button.
 */
describe("walletMyCashback session scoping", () => {
  it("scopes cache entries to the signed-in identity, never the public scope", () => {
    expect(
      resolveCustomerAccountResourceSessionScope("walletMyCashback", {
        _id: "user-123",
        access_token: "jwt",
      }),
    ).toBe("user-123");
  });

  it("given only a JWT > still scopes per subject, not publicly", () => {
    const scope = resolveCustomerAccountResourceSessionScope("walletMyCashback", {
      access_token: subjectJwt,
    });
    expect(scope).toBe("jwt-sub:user-from-jwt");
    expect(scope).not.toBe("public");
  });
});
