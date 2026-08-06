import { describe, expect, it } from "vitest";

import {
  NAV_COLLAPSED_MIN_TAP_TARGET,
  NAV_COLLAPSED_WIDTH_RATIO,
  resolveCollapsedNavInset,
} from "@mobile/components/bottomNavScrollCollapse";

/**
 * Owner request 2026-08-06: the shrunk bar should also get shorter in LENGTH, as
 * Instagram's does — the first pass only reduced its height.
 *
 * Instagram can shrink its bar dramatically because it hides every tab except the
 * active one. This nav keeps all five icons (owner's earlier call), so width is
 * bounded from below: five destinations still need a reachable target each. The
 * inset is therefore a ratio with a hard floor, never a fixed number — a constant
 * that looks right on a 430pt phone would strand a 320pt one with 30pt targets.
 */
describe("collapsed nav width", () => {
  const inset = (availableWidth: number, itemCount = 5) =>
    resolveCollapsedNavInset({ availableWidth, itemCount });

  it("wide > given room to spare > then it pulls in by the ratio", () => {
    const available = 398;

    expect(inset(available)).toBeCloseTo(available * NAV_COLLAPSED_WIDTH_RATIO, 5);
  });

  it("wide > given the ratio applies > then the bar is visibly shorter", () => {
    // Both sides, so the bar loses twice the inset. It has to READ as shrunk.
    const available = 398;
    const shrunk = available - inset(available) * 2;

    expect(shrunk).toBeLessThan(available);
    expect(available - shrunk).toBeGreaterThanOrEqual(24);
  });

  /**
   * The floor that matters. Five 44pt targets is 220pt; a narrow phone must give up
   * the shrink rather than the reachability.
   */
  it("narrow > given the ratio would break tap targets > then the inset is capped", () => {
    const available = 240;
    const result = inset(available);
    const barWidth = available - result * 2;

    expect(barWidth / 5).toBeGreaterThanOrEqual(NAV_COLLAPSED_MIN_TAP_TARGET);
  });

  it("tiny > given no room at all > then it does not shrink", () => {
    // 5 x 44 = 220. At 220 there is exactly nothing to give.
    expect(inset(220)).toBe(0);
    expect(inset(180)).toBe(0);
  });

  it("targets > given any width > then every item clears the minimum", () => {
    for (const available of [220, 240, 288, 320, 375, 398, 430, 560]) {
      const barWidth = available - inset(available) * 2;
      expect(barWidth / 5, `available ${available}`).toBeGreaterThanOrEqual(
        NAV_COLLAPSED_MIN_TAP_TARGET,
      );
    }
  });

  /**
   * The visible tab count is not fixed — featureFlags can hide items
   * (filterHiddenBottomNavItems), so the floor has to follow the real count rather
   * than assume five.
   */
  it("count > given fewer visible tabs > then more shrink is allowed", () => {
    expect(inset(240, 3)).toBeGreaterThan(inset(240, 5));
  });

  it("count > given a zero or bad count > then it does not shrink", () => {
    expect(inset(398, 0)).toBe(0);
    expect(inset(398, -2)).toBe(0);
  });

  it("garbage > given a non-finite width > then it does not shrink", () => {
    expect(inset(Number.NaN)).toBe(0);
    expect(inset(Number.POSITIVE_INFINITY)).toBe(0);
    expect(inset(0)).toBe(0);
    expect(inset(-100)).toBe(0);
  });

  it("tuning > given the constants > then they are sane", () => {
    expect(NAV_COLLAPSED_WIDTH_RATIO).toBeGreaterThan(0);
    // Past ~0.2 a five-icon bar cannot keep 44pt targets on any phone, so the floor
    // would be doing all the work and the ratio would be decorative.
    expect(NAV_COLLAPSED_WIDTH_RATIO).toBeLessThanOrEqual(0.2);
    expect(NAV_COLLAPSED_MIN_TAP_TARGET).toBeGreaterThanOrEqual(44);
  });
});
