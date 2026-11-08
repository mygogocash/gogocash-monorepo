/**
 * The grid reader that pins columns, not class text (#5707 review round 1,
 * M1). The auto-fit numbers are the reviewer's Chromium measurements of
 * `repeat(auto-fit,minmax(min(200px,100%),1fr))` with a 16px gap.
 */
import { describe, expect, it } from "vitest";

import { gridColumnsAt, gridItemWidthAt, gridRowsAt } from "./gridColumns";

const AUTO_FIT =
  "grid grid-cols-2 gap-4 @min-[960px]:grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))]";
const FOUR = "grid grid-cols-2 gap-4 @min-[960px]:grid-cols-4";
const OWN_WIDTH =
  "grid grid-cols-2 gap-4 @min-[960px]:grid-cols-[repeat(4,minmax(max-content,1fr))]";

describe("gridColumnsAt", () => {
  it("given an auto-fit template > then the columns follow the room, as Chromium draws them", () => {
    expect(gridRowsAt(AUTO_FIT, 960, 8)).toEqual([4, 4]);
    expect(gridRowsAt(AUTO_FIT, 1069, 8)).toEqual([5, 3]);
    expect(gridRowsAt(AUTO_FIT, 1309, 8)).toEqual([6, 2]);
    expect(gridRowsAt(AUTO_FIT, 1549, 8)).toEqual([7, 1]);
    expect(Math.round(gridItemWidthAt(AUTO_FIT, 1549, 8))).toBe(208);
    expect(Math.round(gridItemWidthAt(AUTO_FIT, 960, 8))).toBe(228);
  });

  it("given auto-fit and fewer items than tracks > then the items stretch across one row", () => {
    expect(gridRowsAt(AUTO_FIT, 1549, 4)).toEqual([4]);
    expect(gridItemWidthAt(AUTO_FIT, 1549, 4)).toBe((1549 - 48) / 4);
  });

  it("given a fixed count > then the base below the query and the count from it", () => {
    expect(gridColumnsAt(FOUR, 959).tracks).toBe(2);
    expect(gridColumnsAt(FOUR, 960).tracks).toBe(4);
    expect(gridColumnsAt(FOUR, 2400).tracks).toBe(4);
    expect(gridColumnsAt(OWN_WIDTH, 1549)).toEqual({
      tracks: 4,
      floor: "max-content",
      autoFit: false,
    });
  });

  it("given a grid it cannot read > then it throws instead of guessing", () => {
    expect(() => gridColumnsAt("grid md:grid-cols-3", 1000)).toThrow(/prefix/);
    expect(() =>
      gridColumnsAt(
        "grid grid-cols-[repeat(auto-fit,minmax(20rem,1fr))]",
        1000,
      ),
    ).toThrow(/minimum/);
    expect(() => gridColumnsAt("grid gap-4", 1000)).toThrow(/no grid-cols/);
  });
});
