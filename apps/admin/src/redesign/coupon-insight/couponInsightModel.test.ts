import { describe, expect, it } from "vitest";

import {
  insightPagePatch,
  insightSizeCorrection,
  insightSizePatch,
  readInsightPageSize,
} from "./couponInsightAddress";
import {
  copyRateWords,
  countWords,
  nowInputValue,
  recordedWords,
  referenceProblem,
} from "./couponInsightModel";

describe("couponInsightModel", () => {
  it("prints the copy rate as the percentage the server sent", () => {
    expect(copyRateWords(13.5)).toBe("13.5%");
    expect(copyRateWords(0)).toBe("0.0%");
    expect(copyRateWords(Number.NaN)).toBe("0.0%");
  });

  it("prints whole counts with separators", () => {
    expect(countWords(8420)).toBe("8,420");
    expect(countWords(Number.POSITIVE_INFINITY)).toBe("0");
  });

  it("checks the reference as the API does", () => {
    expect(referenceProblem("lazada-order-1")).toBeNull();
    expect(referenceProblem("ops:manual_1.2")).toBeNull();
    expect(referenceProblem("ab")).not.toBeNull();
    expect(referenceProblem("a b c")).not.toBeNull();
    expect(referenceProblem("x".repeat(129))).not.toBeNull();
  });

  it("fills the time input on the admin's own clock", () => {
    expect(nowInputValue(new Date(2026, 0, 2, 7, 4))).toBe("2026-01-02T07:04");
  });

  it("says what the server did", () => {
    expect(recordedWords(true, "r1")).toBe(
      "Redemption r1 recorded. Usage went up by one.",
    );
    expect(recordedWords(false, "r1")).toBe(
      "Redemption r1 was already recorded, so usage did not change.",
    );
  });
});

describe("couponInsightAddress", () => {
  it("reads 10, 25 or 50 and nothing else", () => {
    expect(readInsightPageSize(new URLSearchParams("size=50"))).toBe(50);
    expect(readInsightPageSize(new URLSearchParams("size=7"))).toBe(25);
    expect(readInsightPageSize(new URLSearchParams())).toBe(25);
  });

  it("writes page and size patches, leaving out the defaults", () => {
    expect(insightPagePatch(1)).toEqual({ page: null });
    expect(insightPagePatch(3)).toEqual({ page: 3 });
    expect(insightSizePatch(25)).toEqual({ size: null, page: null });
    expect(insightSizePatch(10)).toEqual({ size: 10, page: null });
  });

  it("drops a size it would never write", () => {
    expect(insightSizeCorrection(new URLSearchParams("size=25"))).toEqual({
      size: null,
    });
    expect(insightSizeCorrection(new URLSearchParams("size=50"))).toEqual({});
    expect(insightSizeCorrection(new URLSearchParams("page=2"))).toEqual({});
  });
});
