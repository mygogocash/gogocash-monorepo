import { describe, expect, it } from "vitest";

import {
  COUNT_UP_MAX_MS,
  COUNT_UP_MIN_MS,
  countUpDurationMs,
  formatFigure,
  glide,
  minorAt,
  parseFigure,
} from "./countUpModel";

describe("countUp model", () => {
  it("reads plain figures in their smallest unit, and nothing else", () => {
    expect(parseFigure("32")).toEqual({
      minor: 32,
      decimals: 0,
      commas: false,
    });
    expect(parseFigure("1,290.00")).toEqual({
      minor: 129000,
      decimals: 2,
      commas: true,
    });
    expect(parseFigure("-1,234.56")).toEqual({
      minor: -123456,
      decimals: 2,
      commas: true,
    });
    expect(parseFigure("12500")).toEqual({
      minor: 12500,
      decimals: 0,
      commas: false,
    });
    for (const text of ["—", "Not loaded", "1,29", "32 claims", "", "1.2.3"]) {
      expect(parseFigure(text), text).toBeNull();
    }
  });

  it("never counts a figure too long to step exactly: it is drawn as it is", () => {
    // 2^53 + 1 in satang cannot be held exactly, so a step could land wrong.
    expect(parseFigure("90,071,992,547,409.93")).toBeNull();
    expect(parseFigure("9007199254740993")).toBeNull();
    // The largest exact one still counts.
    expect(parseFigure("9007199254740991")?.minor).toBe(9007199254740991);
  });

  it("writes a step the way the page's text was written", () => {
    const like = parseFigure("1,290.00")!;
    expect(formatFigure(129000, like)).toBe("1,290.00");
    expect(formatFigure(5, like)).toBe("0.05");
    expect(formatFigure(0, like)).toBe("0.00");
    expect(formatFigure(-123456, like)).toBe("-1,234.56");
    expect(formatFigure(1234567, parseFigure("12500")!)).toBe("1234567");
  });

  it("runs 0 when nothing changed, and between 0.6 and 0.9 s otherwise, as the app does", () => {
    expect(countUpDurationMs(5, 5)).toBe(0);
    expect(countUpDurationMs(0, 1)).toBe(COUNT_UP_MIN_MS);
    expect(countUpDurationMs(0, 1250)).toBe(900);
    expect(countUpDurationMs(0, 1e9)).toBe(COUNT_UP_MAX_MS);
    expect(countUpDurationMs(0, 100)).toBe(800);
  });

  it("glides fast away and lands exactly on the value", () => {
    expect(glide(0)).toBe(0);
    expect(glide(1)).toBe(1);
    expect(glide(0.5)).toBeGreaterThan(0.85);
    expect(minorAt(0, 129000, 0, 800)).toBe(0);
    expect(minorAt(0, 129000, 800, 800)).toBe(129000);
    expect(minorAt(0, 129000, 5000, 800)).toBe(129000);
    expect(Number.isInteger(minorAt(0, 129000, 123, 800))).toBe(true);
    expect(minorAt(500, 100, 400, 800)).toBeLessThan(500);
  });
});
