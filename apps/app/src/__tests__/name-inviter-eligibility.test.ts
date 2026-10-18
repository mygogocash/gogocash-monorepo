import { describe, expect, it } from "vitest";

import { canStillNameInviter } from "@mobile/referral/nameInviterEligibility";

/*
 * What the client can already tell from GET /user/profile about "Did a friend
 * invite you?", mirroring the API's decideNameInviter: an account with an
 * inviter, or older than the 30-day window, cannot be asked. Anything the
 * profile does not say keeps the question open; the API still decides.
 */
const DAY_MS = 86_400_000;
const NOW = new Date("2026-09-29T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

describe("canStillNameInviter", () => {
  it("is open inside the window with no inviter", () => {
    expect(canStillNameInviter({ createdAt: ago(29 * DAY_MS) }, NOW)).toBe(
      true,
    );
    expect(
      canStillNameInviter(
        { createdAt: ago(30 * DAY_MS), referred_by: "" },
        NOW,
      ),
    ).toBe(true);
  });

  it("closes once the account already has an inviter", () => {
    expect(
      canStillNameInviter(
        { createdAt: ago(DAY_MS), referred_by: "64b000000000000000000001" },
        NOW,
      ),
    ).toBe(false);
  });

  it("closes after 30 days, same boundary as the API (strictly more than 30)", () => {
    expect(canStillNameInviter({ createdAt: ago(30 * DAY_MS + 1) }, NOW)).toBe(
      false,
    );
  });

  it("stays open when the profile cannot tell", () => {
    expect(canStillNameInviter(null, NOW)).toBe(true);
    expect(canStillNameInviter(undefined, NOW)).toBe(true);
    expect(canStillNameInviter("nope", NOW)).toBe(true);
    expect(canStillNameInviter({}, NOW)).toBe(true);
    expect(canStillNameInviter({ createdAt: "not a date" }, NOW)).toBe(true);
    expect(canStillNameInviter({ referred_by: "   " }, NOW)).toBe(true);
    expect(canStillNameInviter({ referred_by: null }, NOW)).toBe(true);
  });
});
