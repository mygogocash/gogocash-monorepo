import { describe, expect, it } from "vitest";

import { isMalformedReferralPayload } from "@mobile/account/customerAccountResource";

// #2348: a 200 that is not a bare referral Point array must not fall through
// to CustomerReferralScreen's demo invite rows (FriendInvite / 120 points).
describe("isMalformedReferralPayload (#2348)", () => {
  it("does NOT flag a valid bare referral list", () => {
    expect(isMalformedReferralPayload([])).toBe(false);
    expect(
      isMalformedReferralPayload([
        { _id: "p1", point: 50, type: "add", referral_id: { username: "friend" } },
      ]),
    ).toBe(false);
  });

  it("does NOT flag empty payloads (no invites yet)", () => {
    expect(isMalformedReferralPayload(null)).toBe(false);
    expect(isMalformedReferralPayload({})).toBe(false);
    expect(isMalformedReferralPayload({ data: [] })).toBe(false);
  });

  it("flags a 200-wrapped error envelope as malformed", () => {
    expect(
      isMalformedReferralPayload({ message: "temporarily unavailable" }),
    ).toBe(true);
  });

  it("flags a wrapped list ({ data: [...] }) as malformed schema drift", () => {
    expect(
      isMalformedReferralPayload({
        data: [{ _id: "p1", point: 50, type: "add" }],
      }),
    ).toBe(true);
  });
});
