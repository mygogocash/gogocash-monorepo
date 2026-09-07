import { describe, expect, it } from "vitest";

import { dailyBonusFilledSlotCount } from "./dailyBonusSlots";

describe("dailyBonusFilledSlotCount", () => {
  it("treats remaining slots as filled pips on a 5-slot card", () => {
    expect(dailyBonusFilledSlotCount({ remainingToday: 5, dailyCap: 5 })).toBe(
      5,
    );
    expect(dailyBonusFilledSlotCount({ remainingToday: 2, dailyCap: 5 })).toBe(
      2,
    );
    expect(dailyBonusFilledSlotCount({ remainingToday: 0, dailyCap: 5 })).toBe(
      0,
    );
  });

  it("clamps nonsense remaining/cap values to an empty track", () => {
    expect(dailyBonusFilledSlotCount({ remainingToday: 9, dailyCap: 5 })).toBe(
      5,
    );
    expect(dailyBonusFilledSlotCount({ remainingToday: -1, dailyCap: 5 })).toBe(
      0,
    );
    expect(dailyBonusFilledSlotCount({ remainingToday: 2, dailyCap: 0 })).toBe(
      0,
    );
  });
});
