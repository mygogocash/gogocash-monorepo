// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { formatInsightMoney } from "./DashboardInsightDetails";
import { SUMMARY_TILE_ICONS, formatPayoutAmount } from "./ExecutiveSummary";

describe("dashboard money tiles (#3106)", () => {
  it("given amounts past 2 decimals > then the tiles cut them, never round", () => {
    expect(formatPayoutAmount(24.958)).toBe("24.95 THB");
    expect(formatPayoutAmount(0.999, "USD")).toBe("0.99 USD");
    expect(formatPayoutAmount(97.87000000000012)).toBe("97.87 THB");
    expect(formatInsightMoney(24.958)).toBe("24.95 THB");
    expect(formatInsightMoney(0.1 + 0.2)).toBe("0.3 THB");
    expect(formatInsightMoney(1234.999)).toBe("1,234.99 THB");
  });
});

/**
 * The executive summary is read at a glance, so the icon column has to carry
 * information on its own. It stopped doing that: `BoxIconLine` covered two
 * tiles and `DollarLineIcon` covered three, leaving the money row separated
 * only by tint — nothing at all for a colourblind reader, and "three dollar
 * signs" for everyone else.
 *
 * Identity is asserted on the imported components rather than on rendered DOM
 * on purpose. Under vitest the SVG imports resolve to data-URI tag names that
 * serialise to the same truncated string, so two different icons produce markup
 * that compares equal — a DOM assertion here would pass while the bug was live.
 */
describe("executive summary tile icons", () => {
  it("given the tile set > then every tile carries its own icon", () => {
    const icons = Object.values(SUMMARY_TILE_ICONS);

    expect(new Set(icons).size).toBe(icons.length);
  });

  it("given the three money tiles > then none of them reuse one another's icon", () => {
    const { gmv, cashbackPayout, pendingWithdrawals } = SUMMARY_TILE_ICONS;

    expect(new Set([gmv, cashbackPayout, pendingWithdrawals]).size).toBe(3);
  });
});
