import { describe, expect, it } from "vitest";

import {
  dateFilterBounds,
  normalizeRewardSearch,
  rewardKindLabel,
} from "./givenRewardsModel";

describe("givenRewardsModel", () => {
  it("maps date presets to inclusive from/to", () => {
    const now = new Date(2026, 9, 27); // 27 Oct 2026 local
    expect(dateFilterBounds("", now)).toEqual({});
    expect(dateFilterBounds("7d", now)).toEqual({
      from: "2026-10-21",
      to: "2026-10-27",
    });
    expect(dateFilterBounds("30d", now)).toEqual({
      from: "2026-09-28",
      to: "2026-10-27",
    });
    expect(dateFilterBounds("month", now)).toEqual({
      from: "2026-10-01",
      to: "2026-10-27",
    });
  });

  it("trims and caps the search box at 100 characters", () => {
    expect(normalizeRewardSearch("  Shopee #A1  ")).toBe("Shopee #A1");
    expect(normalizeRewardSearch("   ")).toBeUndefined();
    expect(normalizeRewardSearch("x".repeat(120))).toBe("x".repeat(100));
  });

  it("labels reward kinds in sentence case", () => {
    expect(rewardKindLabel("prize")).toBe("Prize");
    expect(rewardKindLabel(null)).toBe("—");
  });
});
