import { describe, expect, it } from "vitest";

import {
  NAV_COLLAPSED_MIN_TAP_TARGET,
  NAV_COLLAPSED_WIDTH_RATIO,
  resolveCollapsedNavInset,
  WALLET_TAB_FLEX,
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
  // Four tabs at flex 1 plus a wider Wallet. The narrowest tab gets
  // availableWidth / flexUnits, so the floor has to be measured in units, not tabs.
  const EQUAL_FIVE = 5;
  const WITH_WIDE_WALLET = 4 + WALLET_TAB_FLEX;

  /**
   * `chromeWidth` is the part of the bar the tabs never get: the pill's own
   * horizontal padding and borders, plus the Wallet frame's margins. Measured on the
   * real page, leaving it out put a 320pt phone at 38.2pt per neighbour even though
   * the arithmetic said 44.0 — the tabs were dividing 224pt, not 242pt.
   */
  const NAV_CHROME = 18;

  const inset = (
    availableWidth: number,
    flexUnits = EQUAL_FIVE,
    chromeWidth = 0,
  ) => resolveCollapsedNavInset({ availableWidth, chromeWidth, flexUnits });

  const perTab = (availableWidth: number, flexUnits: number, chromeWidth: number) => {
    const bar = availableWidth - inset(availableWidth, flexUnits, chromeWidth) * 2;
    return (bar - chromeWidth) / flexUnits;
  };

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

    expect(barWidth / EQUAL_FIVE).toBeGreaterThanOrEqual(NAV_COLLAPSED_MIN_TAP_TARGET);
  });

  it("tiny > given no room at all > then it does not shrink", () => {
    // 5 x 44 = 220. At 220 there is exactly nothing to give.
    expect(inset(220)).toBe(0);
    expect(inset(180)).toBe(0);
  });

  it("targets > given any width > then every item clears the minimum", () => {
    for (const available of [220, 240, 288, 320, 375, 398, 430, 560]) {
      const barWidth = available - inset(available) * 2;
      expect(barWidth / EQUAL_FIVE, `available ${available}`).toBeGreaterThanOrEqual(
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
    expect(inset(240, 3)).toBeGreaterThan(inset(240, EQUAL_FIVE));
  });

  it("count > given a zero or bad count > then it does not shrink", () => {
    expect(inset(398, 0)).toBe(0);
    expect(inset(398, -2)).toBe(0);
  });

  /**
   * The Wallet tab is deliberately wider than its neighbours, so a floor counted in
   * TABS is wrong: five tabs of 44 is 220, but four tabs plus a 1.5-wide Wallet needs
   * 5.5 x 44 = 242. Measured before the fix, a 320pt phone shrank to 43.99pt per
   * neighbour — under the minimum by a hair, which is exactly the kind of miss a
   * tab count hides.
   */
  it("wallet > given the wider Wallet tab > then the NARROWEST tab still clears 44", () => {
    // 320pt phone: 288 available after the 16pt edge gaps.
    const available = 288;
    const barWidth = available - inset(available, WITH_WIDE_WALLET) * 2;

    expect(barWidth / WITH_WIDE_WALLET).toBeGreaterThanOrEqual(
      NAV_COLLAPSED_MIN_TAP_TARGET,
    );
  });

  it("wallet > given the wider tab > then it shrinks less than an all-equal bar", () => {
    // More total width is needed, so there is less spare to give away.
    expect(inset(288, WITH_WIDE_WALLET)).toBeLessThanOrEqual(inset(288, EQUAL_FIVE));
  });

  it("wallet > given every phone width > then no tab ever drops below the minimum", () => {
    for (const available of [288, 320, 343, 375, 398, 430, 560]) {
      const barWidth = available - inset(available, WITH_WIDE_WALLET) * 2;
      expect(
        barWidth / WITH_WIDE_WALLET,
        `available ${available}`,
      ).toBeGreaterThanOrEqual(NAV_COLLAPSED_MIN_TAP_TARGET);
    }
  });

  /**
   * The regression the browser caught and the arithmetic missed. The tabs divide the
   * bar MINUS its chrome, so the floor has to reserve that chrome too.
   */
  it("chrome > given the pill's padding and borders > then the narrowest tab still clears 44", () => {
    expect(perTab(288, WITH_WIDE_WALLET, NAV_CHROME)).toBeGreaterThanOrEqual(
      NAV_COLLAPSED_MIN_TAP_TARGET,
    );
  });

  it("chrome > given every phone width > then chrome never eats the target", () => {
    for (const available of [260, 288, 320, 343, 375, 398, 430, 560]) {
      expect(
        perTab(available, WITH_WIDE_WALLET, NAV_CHROME),
        `available ${available}`,
      ).toBeGreaterThanOrEqual(NAV_COLLAPSED_MIN_TAP_TARGET);
    }
  });

  it("chrome > given more chrome > then less shrink is allowed", () => {
    expect(inset(320, WITH_WIDE_WALLET, NAV_CHROME)).toBeLessThanOrEqual(
      inset(320, WITH_WIDE_WALLET, 0),
    );
  });

  it("chrome > given garbage > then it is treated as none rather than throwing", () => {
    expect(inset(398, EQUAL_FIVE, Number.NaN)).toBe(inset(398, EQUAL_FIVE, 0));
    expect(inset(398, EQUAL_FIVE, -50)).toBe(inset(398, EQUAL_FIVE, 0));
  });

  it("wallet > given the flex weight > then it is wider than a normal tab but not huge", () => {
    expect(WALLET_TAB_FLEX).toBeGreaterThan(1);
    // Past ~2 the four neighbours cannot hold 44pt on a small phone at all.
    expect(WALLET_TAB_FLEX).toBeLessThanOrEqual(2);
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
