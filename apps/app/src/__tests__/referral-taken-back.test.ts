import { describe, expect, it } from "vitest";

import { mapReferralPointsToInviteRows } from "@mobile/api/referralMapper";
import { translateCopy } from "@mobile/i18n/messages";
import { referralInviteTakenBack } from "@mobile/referral/referralInviteRow";

/**
 * 18B (#4812) slice 3b (founder, R119): a friend whose paid bonus was taken back
 * still shows what was earned (gross), and the row says "Taken back" beside it.
 * A member is never told "final"; the server frees the dot of a final one.
 */
const point = (over: Record<string, unknown>) => ({
  _id: "p1",
  action: "referral",
  createdAt: "2026-03-28T07:00:00.000Z",
  referral_id: { _id: "64f000000000000000005678", username: "FriendInvite" },
  type: "add",
  has_shopped: true,
  bonus_conversion_count: 2,
  bonus_earned: 60,
  bonus_currency: "THB",
  ...over,
});

describe("18B (#4812) friend row: a taken-back bonus", () => {
  it("given bonus_taken_back_count > then the row keeps earned and says Taken back", () => {
    const [row] = mapReferralPointsToInviteRows([
      point({ bonus_taken_back_count: 2 }),
    ] as never);
    expect(row).toMatchObject({ bonusEarned: 60, bonusTakenBackCount: 2 });
    expect(referralInviteTakenBack(row)).toBe(true);
  });

  it("given none, or an older API without the field > then nothing is said", () => {
    const [none, older] = mapReferralPointsToInviteRows([
      point({ bonus_taken_back_count: 0 }),
      point({}),
    ] as never);
    expect(referralInviteTakenBack(none)).toBe(false);
    expect(referralInviteTakenBack(older)).toBe(false);
  });

  it.each(["th", "vi"] as const)(
    "translateCopy > %s has its own text for Taken back, and it never says final",
    (locale) => {
      const text = translateCopy("Taken back", locale);
      expect(text).not.toBe("Taken back");
      expect(text.toLowerCase()).not.toContain("final");
    },
  );
});
