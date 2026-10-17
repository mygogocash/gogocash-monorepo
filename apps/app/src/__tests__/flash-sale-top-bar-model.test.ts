import { describe, expect, it } from "vitest";

import {
  flashSaleBarTitleProgress,
  resolveFlashSaleBarTitleRange,
} from "@mobile/screens/v2/flashSale/flashSaleTopBarModel";

/*
 * Owner 2026-09-27 ("hide the duplicate flash sale title"): the pinned bar's
 * "Flash Sale" stays hidden while the hero title shows, and comes in only as
 * the hero title scrolls under the bar (Gojek's collapsing title).
 */
describe("resolveFlashSaleBarTitleRange", () => {
  it("ends where the hero title's bottom edge reaches the bar, one short ramp after it starts", () => {
    const [start, end] = resolveFlashSaleBarTitleRange(42);
    expect(end).toBe(42);
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(end);
  });

  it("follows a two-line hero title further down the page", () => {
    const oneLine = resolveFlashSaleBarTitleRange(42);
    const twoLines = resolveFlashSaleBarTitleRange(76);
    expect(twoLines[1]).toBe(76);
    expect(twoLines[1] - twoLines[0]).toBe(oneLine[1] - oneLine[0]);
  });

  it("never starts above the top of the page", () => {
    const [start, end] = resolveFlashSaleBarTitleRange(10);
    expect(start).toBe(0);
    expect(end).toBe(10);
  });

  it("before the title is measured, assumes a one-line hero title (8dp body padding + its 34dp line)", () => {
    expect(resolveFlashSaleBarTitleRange(null)).toEqual(resolveFlashSaleBarTitleRange(42));
    for (const unusable of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(resolveFlashSaleBarTitleRange(unusable)).toEqual(resolveFlashSaleBarTitleRange(42));
    }
  });
});

describe("flashSaleBarTitleProgress", () => {
  const [start, end] = resolveFlashSaleBarTitleRange(42);
  const mid = (start + end) / 2;

  it("is hidden at rest and while the hero title is still in view", () => {
    expect(flashSaleBarTitleProgress(0, start, end, false)).toBe(0);
    expect(flashSaleBarTitleProgress(start, start, end, false)).toBe(0);
  });

  it("stays hidden on a pull-to-refresh overscroll", () => {
    expect(flashSaleBarTitleProgress(-80, start, end, false)).toBe(0);
  });

  it("fades in across the ramp and is fully shown once the hero title is gone", () => {
    expect(flashSaleBarTitleProgress(mid, start, end, false)).toBeCloseTo(0.5, 5);
    expect(flashSaleBarTitleProgress(end, start, end, false)).toBe(1);
    expect(flashSaleBarTitleProgress(end + 600, start, end, false)).toBe(1);
  });

  it("hides again when scrolled back to the hero title", () => {
    expect(flashSaleBarTitleProgress(end + 600, start, end, false)).toBe(1);
    expect(flashSaleBarTitleProgress(start - 1, start, end, false)).toBe(0);
  });

  it("Reduce Motion: switches at the threshold with no in-between frame", () => {
    expect(flashSaleBarTitleProgress(0, start, end, true)).toBe(0);
    expect(flashSaleBarTitleProgress(mid, start, end, true)).toBe(0);
    expect(flashSaleBarTitleProgress(end - 0.5, start, end, true)).toBe(0);
    expect(flashSaleBarTitleProgress(end, start, end, true)).toBe(1);
    expect(flashSaleBarTitleProgress(end + 600, start, end, true)).toBe(1);
  });
});
