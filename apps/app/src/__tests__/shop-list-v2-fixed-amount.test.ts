import { describe, expect, it } from "vitest";

import {
  matchesMinRate,
  resolveListRate,
  sortShops,
} from "@mobile/components/v2/shops/shopListV2Model";

/*
 * #3129 — fixed-amount shops headline with a plain amount ("USD 17.64"). An
 * amount is shown as is, but it is not a percent: it never sorts between
 * percent rows and never meets a minimum-rate filter.
 */
const store = (brand: string, cashback: string) => ({
  brand,
  cashback,
  tint: "#123456",
});

describe("shop list v2 > fixed-amount cashback (#3129)", () => {
  it("resolveListRate > keeps a fixed amount and still hides a zero one", () => {
    expect(resolveListRate("USD 17.64")).toBe("USD 17.64");
    expect(resolveListRate("THB 1,500")).toBe("THB 1,500");
    expect(resolveListRate("USD 0")).toBeNull();
  });

  it("sortShops > sorts a fixed-amount row with the rateless rows, in both directions", () => {
    const mixed = [
      store("VPN", "USD 17.64"),
      store("A", "3%"),
      store("Hotel", "THB 1,500"),
      store("C", "18%"),
    ];

    expect(sortShops(mixed, "cashback_desc").map((s) => s.brand)).toEqual([
      "C",
      "A",
      "VPN",
      "Hotel",
    ]);
    expect(sortShops(mixed, "cashback_asc").map((s) => s.brand)).toEqual([
      "A",
      "C",
      "VPN",
      "Hotel",
    ]);
  });

  it("matchesMinRate > a fixed amount never meets a percent floor", () => {
    expect(matchesMinRate(store("A", "5%"), 5)).toBe(true);
    expect(matchesMinRate(store("VPN", "USD 17.64"), 5)).toBe(false);
    expect(matchesMinRate(store("Hotel", "THB 1,500"), 5)).toBe(false);
  });
});
