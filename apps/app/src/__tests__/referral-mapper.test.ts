import { describe, expect, it } from "vitest";
import { isReferralPointList } from "../api/referralTypes";
import { mapReferralPointsToInviteRows } from "../api/referralMapper";

// Backend returns Point[] (action: "referral") with referral_id populated as a
// FULL user doc — email/mobile included. The mapper must never let those
// fields through; identity is username or the masked _id only.
const populatedPoint = {
  _id: "p1",
  action: "referral",
  createdAt: "2026-03-28T07:00:00.000Z",
  point: 120,
  referral_id: {
    _id: "64f000000000000000005678",
    email: "leak@example.com",
    mobile: "+66811111111",
    provider: "phone",
    username: "FriendInvite",
  },
  type: "add",
  user_id: { _id: "owner", provider: "phone" },
};

describe("isReferralPointList", () => {
  it("given a bare array of point docs > then narrows (and [] narrows too)", () => {
    expect(isReferralPointList([populatedPoint])).toBe(true);
    expect(isReferralPointList([])).toBe(true);
  });

  it("given an envelope or object > then rejects", () => {
    expect(isReferralPointList({ data: [] })).toBe(false);
    expect(isReferralPointList(null)).toBe(false);
  });
});

describe("mapReferralPointsToInviteRows", () => {
  it("given populated points > then maps date, identity, points, status without PII", () => {
    const rows = mapReferralPointsToInviteRows([populatedPoint]);

    expect(rows).toEqual([
      {
        category: "account",
        date: "3/28/2026",
        point: "120 points",
        status: "Success",
        user: "FriendInvite",
        // Present and zeroed, not absent: this payload has no purchase data, and
        // the row still has to render a number next to a member's money.
        bonusConversionCount: 0,
        bonusEarned: 0,
        bonusTakenBackCount: 0,
        bonusCurrency: "",
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain("leak@example.com");
    expect(JSON.stringify(rows)).not.toContain("+66811111111");
  });

  it("given a referred user without a username > then masks the id instead of exposing anything else", () => {
    // Variable (not inline literal) so the extra PII field flows structurally,
    // exactly as the untyped backend payload would.
    const referredWithoutUsername = {
      _id: "64f000000000000000005678",
      email: "x@y.z",
    };
    const rows = mapReferralPointsToInviteRows([
      { ...populatedPoint, referral_id: referredWithoutUsername },
    ]);

    expect(rows[0]?.user).toBe("***5678");
  });

  it("given an empty list > then yields no rows", () => {
    expect(mapReferralPointsToInviteRows([])).toEqual([]);
  });
});

describe("mapReferralPointsToInviteRows > a friend who joined", () => {
  /**
   * Signing up pays nothing since #2352 — referral points come from a live
   * quest's friend_referral task. The row records the invitation, so calling
   * it "Success" beside 0 points would read as a broken payout.
   */
  it("names the invitation instead of claiming a payout", () => {
    const [row] = mapReferralPointsToInviteRows([
      {
        _id: "joined:64b7f2c1a2d4e5f6a7b8c9d0",
        createdAt: "2026-08-31T10:00:00.000Z",
        point: 0,
        referral_id: { _id: "64b7f2c1a2d4e5f6a7b8c9d0", username: "Ploy" },
        type: "joined",
      },
    ]);

    expect(row.status).toBe("Joined");
    expect(row.point).toBe("0 points");
    expect(row.user).toBe("Ploy");
  });

  it("still names it for an API that predates the rename", () => {
    const [row] = mapReferralPointsToInviteRows([
      {
        _id: "pending:64b7f2c1a2d4e5f6a7b8c9d0",
        createdAt: "2026-08-31T10:00:00.000Z",
        point: 0,
        referral_id: { _id: "64b7f2c1a2d4e5f6a7b8c9d0", username: "Ploy" },
        type: "pending",
      },
    ]);

    expect(row.status).toBe("Joined");
    expect(row.point).toBe("0 points");
  });

  it("never reports points for a friend who has not been paid", () => {
    const [row] = mapReferralPointsToInviteRows([
      { point: 50, referral_id: "64b7f2c1a2d4e5f6a7b8c9d0", type: "pending" },
    ]);
    // Even if a stray value arrives on a pending record, showing it would
    // promise points the ledger has not credited.
    expect(row.point).toBe("0 points");
  });
});

/**
 * The "Shopped with Us" tab.
 *
 * Every live row used to be hardcoded `category: "account"`, so that tab was
 * empty on real data for every member, always — only the demo rows ever filled
 * it. The client could not do better: nothing in the payload said whether a
 * friend had bought anything. The API now answers it (`has_shopped`), and this
 * is the half that puts the answer on screen.
 */
describe("referral invite rows > which tab a friend belongs in", () => {
  const record = (over: Record<string, unknown> = {}) => ({
    _id: "p1",
    createdAt: "2026-03-28T00:00:00.000Z",
    point: 0,
    referral_id: { _id: "64f0c2a1b9e4d7c3a8f21b05", username: "ShopBuddy" },
    type: "joined",
    ...over,
  });

  it("puts a friend who has shopped under Shopped with Us", () => {
    const [row] = mapReferralPointsToInviteRows([record({ has_shopped: true })]);
    expect(row.category).toBe("shop");
  });

  it("keeps a friend who only signed up under Created Account", () => {
    const [row] = mapReferralPointsToInviteRows([record({ has_shopped: false })]);
    expect(row.category).toBe("account");
  });

  it("falls back to Created Account when the server says nothing", () => {
    // A client running ahead of the server must not invent a purchase.
    const [row] = mapReferralPointsToInviteRows([record()]);
    expect(row.category).toBe("account");
  });

  it("carries the purchase count and the money earned onto the row", () => {
    const [row] = mapReferralPointsToInviteRows([
      record({
        has_shopped: true,
        bonus_conversion_count: 3,
        bonus_earned: 120,
        bonus_currency: "THB",
      }),
    ]);
    expect(row.bonusConversionCount).toBe(3);
    expect(row.bonusEarned).toBe(120);
    expect(row.bonusCurrency).toBe("THB");
  });

  it("defaults the money to zero rather than undefined", () => {
    const [row] = mapReferralPointsToInviteRows([record()]);
    expect(row.bonusConversionCount).toBe(0);
    expect(row.bonusEarned).toBe(0);
  });
});
