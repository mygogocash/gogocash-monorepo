// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { SUMMARY_TILE_ICONS } from "./ExecutiveSummary";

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
