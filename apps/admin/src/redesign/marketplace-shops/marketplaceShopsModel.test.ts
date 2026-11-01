import { describe, expect, it } from "vitest";

import {
  FIXTURE_SHOP_EXTRA,
  FIXTURE_SHOP_OFF,
  FIXTURE_SHOP_ON,
  FIXTURE_SHOPS_1A,
} from "./marketplaceShopsFixtures";
import {
  filterShopsByFrame,
  formatXtraDate,
  isExtraRateRunning,
  marketplaceFrameCounts,
  xtraDatesLabel,
} from "./marketplaceShopsModel";

describe("marketplaceShopsModel", () => {
  const midXtra = Date.parse("2026-11-01T12:00:00.000Z");

  it("counts on, off and extra-rate-running frames", () => {
    expect(marketplaceFrameCounts(FIXTURE_SHOPS_1A, midXtra)).toEqual({
      on: 2,
      off: 1,
      extra: 1,
    });
  });

  it("filters by frame", () => {
    expect(filterShopsByFrame(FIXTURE_SHOPS_1A, "on", midXtra)).toEqual([
      FIXTURE_SHOP_ON,
      FIXTURE_SHOP_EXTRA,
    ]);
    expect(filterShopsByFrame(FIXTURE_SHOPS_1A, "off", midXtra)).toEqual([
      FIXTURE_SHOP_OFF,
    ]);
    expect(filterShopsByFrame(FIXTURE_SHOPS_1A, "extra", midXtra)).toEqual([
      FIXTURE_SHOP_EXTRA,
    ]);
    expect(filterShopsByFrame(FIXTURE_SHOPS_1A, null, midXtra)).toHaveLength(3);
  });

  it("detects an extra rate window around now", () => {
    expect(isExtraRateRunning(FIXTURE_SHOP_EXTRA, midXtra)).toBe(true);
    expect(
      isExtraRateRunning(
        FIXTURE_SHOP_EXTRA,
        Date.parse("2026-12-01T00:00:00.000Z"),
      ),
    ).toBe(false);
    expect(isExtraRateRunning(FIXTURE_SHOP_ON, midXtra)).toBe(false);
  });

  it("formats Xtra dates as dd/mm/yyyy", () => {
    expect(formatXtraDate("2026-10-15T00:00:00.000Z")).toBe("15/10/2026");
    expect(xtraDatesLabel(FIXTURE_SHOP_EXTRA)).toBe("15/10/2026 → 30/11/2026");
    expect(xtraDatesLabel(FIXTURE_SHOP_ON)).toBe("—");
  });
});
