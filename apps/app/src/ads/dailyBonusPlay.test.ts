import { describe, expect, it } from "vitest";

import { DAILY_BONUS_COPY } from "./dailyBonusCopy";
import { dailyBonusMintedToast, dailyBonusToastForPlay } from "./dailyBonusPlay";

describe("dailyBonusToastForPlay", () => {
  it("says the points were added only for a grant the server shows, with what is left today", () => {
    expect(
      dailyBonusToastForPlay({ minted: true, permitId: "p1", pointsAdded: 1, remainingToday: 4 }),
    ).toEqual({
      title: DAILY_BONUS_COPY.mintedOne,
      detail: DAILY_BONUS_COPY.remaining,
      detailValues: { remaining: 4 },
      icon: "points",
      variant: "success",
    });
  });

  it("says a rewarded ad the server has not confirmed is still being checked, never that it was added", () => {
    const toast = dailyBonusToastForPlay({
      minted: false,
      permitId: "p1",
      reason: "reconciliation_pending",
    });
    expect(toast).toEqual({
      title: DAILY_BONUS_COPY.pending,
      detail: DAILY_BONUS_COPY.pendingDetail,
      icon: "pending",
      variant: "neutral",
    });
    expect(toast.title).not.toMatch(/added/);
  });

  it("explains an early close and an empty ad slot, in the neutral tone", () => {
    expect(
      dailyBonusToastForPlay({ minted: false, permitId: "p1", reason: "dismissed_early" }),
    ).toEqual({
      title: DAILY_BONUS_COPY.dismissed,
      detail: DAILY_BONUS_COPY.dismissedDetail,
      icon: "info",
      variant: "neutral",
    });
    expect(
      dailyBonusToastForPlay({ minted: false, permitId: "p1", reason: "no_fill" }),
    ).toEqual({
      title: DAILY_BONUS_COPY.noFill,
      detail: DAILY_BONUS_COPY.noFillDetail,
      icon: "info",
      variant: "neutral",
    });
  });
});

describe("dailyBonusMintedToast", () => {
  it("names what the bonus total grew by, and says come back tomorrow after the last ad", () => {
    expect(dailyBonusMintedToast(10, 0)).toEqual({
      title: DAILY_BONUS_COPY.minted,
      titleValues: { points: 10 },
      detail: DAILY_BONUS_COPY.cap,
      icon: "points",
      variant: "success",
    });
  });

  it("invents no number when the reads cannot say what the ad added", () => {
    expect(dailyBonusMintedToast(undefined, 2)).toEqual({
      title: DAILY_BONUS_COPY.mintedAny,
      detail: DAILY_BONUS_COPY.remaining,
      detailValues: { remaining: 2 },
      icon: "points",
      variant: "success",
    });
  });
});
