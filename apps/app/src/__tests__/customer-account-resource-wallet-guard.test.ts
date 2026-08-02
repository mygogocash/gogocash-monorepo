import { describe, expect, it } from "vitest";

import { isMalformedWalletPayload } from "@mobile/account/customerAccountResource";

// prod-readiness F6: in backend mode a wallet payload that comes back 200 but is
// not a valid check-withdraw response must be treated as an error, never fall
// through to the wallet screen's fixture fallback (which would render the demo
// balance, e.g. 3,504.60 THB, as the user's real money).
describe("isMalformedWalletPayload (prod-readiness F6)", () => {
  it("does NOT flag a valid zero-balance check-withdraw response", () => {
    expect(isMalformedWalletPayload({ netAmountTHB: 0, totalPayoutTHB: 0 })).toBe(
      false,
    );
  });

  it("does NOT flag a populated check-withdraw response", () => {
    expect(
      isMalformedWalletPayload({
        netAmount: 100,
        netAmountTHB: 100,
        totalPayoutTHB: 100,
        totalPayoutUSD: 3,
      }),
    ).toBe(false);
  });

  it("does NOT flag empty payloads (legitimate zero-balance wallet)", () => {
    expect(isMalformedWalletPayload(null)).toBe(false);
    expect(isMalformedWalletPayload({})).toBe(false);
    expect(isMalformedWalletPayload({ data: [] })).toBe(false);
  });

  it("flags a 200-wrapped error envelope as malformed", () => {
    expect(
      isMalformedWalletPayload({ message: "temporarily unavailable" }),
    ).toBe(true);
  });

  it("flags a non-numeric-amount payload (schema drift) as malformed", () => {
    expect(
      isMalformedWalletPayload({
        netAmountTHB: "oops",
        totalPayoutTHB: "oops",
        foo: 1,
      }),
    ).toBe(true);
  });
});
