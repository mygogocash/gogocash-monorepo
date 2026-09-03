import { describe, expect, it } from "vitest";

import { DAILY_BONUS_COPY } from "./dailyBonusCopy";
import { dailyBonusToastForPlay } from "./dailyBonusPlay";

describe("dailyBonusToastForPlay", () => {
  it("treats a server grant as minted and a client-only rewarded as pending", () => {
    expect(
      dailyBonusToastForPlay({
        minted: true,
        permitId: "p1",
        remainingToday: 4,
      }),
    ).toBe(DAILY_BONUS_COPY.minted);
    expect(
      dailyBonusToastForPlay({
        minted: false,
        permitId: "p1",
        reason: "reconciliation_pending",
      }),
    ).toBe(DAILY_BONUS_COPY.pending);
    expect(
      dailyBonusToastForPlay({
        minted: false,
        permitId: "p1",
        reason: "no_fill",
      }),
    ).toBe(DAILY_BONUS_COPY.noFill);
    expect(
      dailyBonusToastForPlay({
        minted: false,
        permitId: "p1",
        reason: "dismissed_early",
      }),
    ).toBe(DAILY_BONUS_COPY.dismissed);
  });
});
