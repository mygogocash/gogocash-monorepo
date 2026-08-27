import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  buildCompareRankItems,
  formatMinorBaht,
} from "@mobile/api/compareRank";
import { compareCopy } from "@mobile/screens/compareCopy";

describe("buildCompareRankItems", () => {
  it("drops empty slots and converts baht to minor units", () => {
    expect(
      buildCompareRankItems([
        { url: "", priceBaht: "" },
        { url: "https://shopee.co.th/item/1", priceBaht: "1,000" },
        { url: "", priceBaht: "250" },
      ]),
    ).toEqual([
      { slot: 1, url: "https://shopee.co.th/item/1", sticker_minor: 100_000 },
      { slot: 2, sticker_minor: 25_000 },
    ]);
  });

  it("upgrades http pasted URLs to https before rank", () => {
    expect(
      buildCompareRankItems([
        { url: "http://shopee.co.th/item/1", priceBaht: "10" },
      ]),
    ).toEqual([
      { slot: 0, url: "https://shopee.co.th/item/1", sticker_minor: 1000 },
    ]);
  });
});

describe("formatMinorBaht", () => {
  it("formats satang as baht", () => {
    expect(formatMinorBaht(7000)).toBe("฿70");
  });
});

describe("Compare overlay copy", () => {
  it("translates P0 Compare strings to Thai and Vietnamese", () => {
    for (const english of Object.values(compareCopy)) {
      expect(translateCopy(english, "th")).not.toBe(english);
      expect(translateCopy(english, "vi")).not.toBe(english);
    }
  });
});
