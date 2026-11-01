import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { resolveShopV2Chips } from "@mobile/screens/v2/shop/shopDetailV2Model";

// #3885 — Platform brand / Top brand chips follow admin Brand info flags.
describe("resolveShopV2Chips — Brand info tags (#3885)", () => {
  const base = {
    bestRate: false,
    expireInDays: null as number | null,
    showExtraCashbackTag: false,
    upsizeCount: 0,
  };

  it("given is_platform on > then includes the Platform brand chip", () => {
    expect(
      resolveShopV2Chips({ ...base, isPlatform: true, isTopBrand: false }),
    ).toEqual(["platformBrand"]);
  });

  it("given extra_store on > then includes the Top brand chip", () => {
    expect(
      resolveShopV2Chips({ ...base, isPlatform: false, isTopBrand: true }),
    ).toEqual(["topBrand"]);
  });

  it("given both flags on > then shows Platform then Top before other tags", () => {
    expect(
      resolveShopV2Chips({
        ...base,
        isPlatform: true,
        isTopBrand: true,
        showExtraCashbackTag: true,
      }),
    ).toEqual(["platformBrand", "topBrand", "extraCashback"]);
  });

  it("given both flags off > then invents neither chip", () => {
    expect(
      resolveShopV2Chips({ ...base, isPlatform: false, isTopBrand: false }),
    ).toEqual([]);
  });
});

describe("Brand info tag copy (#3885)", () => {
  it.each([
    ["Platform brand", "th", "แบรนด์แพลตฟอร์ม"],
    ["Platform brand", "vi", "Thương hiệu nền tảng"],
    ["Top brand", "th", "แบรนด์ยอดนิยม"],
    ["Top brand", "vi", "Thương hiệu nổi bật"],
  ] as const)("%s → %s", (english, locale, expected) => {
    expect(translateCopy(english, locale)).toBe(expected);
  });
});
