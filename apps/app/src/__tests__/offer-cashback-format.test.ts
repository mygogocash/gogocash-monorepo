import { describe, expect, it } from "vitest";

import {
  formatCatalogCashback,
  formatMerchantCashback,
  formatPercentValue,
  highestProductTypeCashback,
  summarizeCashbackRange,
} from "@mobile/api/offerCashbackFormat";

describe("offerCashbackFormat", () => {
  const rows = [
    { name: "Fashion", pay_in: "cashback", commission_info: "3.5" },
    { name: "Beauty", pay_in: "cashback", commission_info: "7" },
    { name: "Heading", is_tagline: true, commission_info: "99" },
  ];

  it("highestProductTypeCashback > skips taglines and cash rows", () => {
    expect(
      highestProductTypeCashback([
        ...rows,
        { name: "Gift", pay_in: "cash", commission_info: "50" },
      ]),
    ).toBe("7%");
  });

  it("formatCatalogCashback > given missing commission_store > then uses product rows", () => {
    expect(formatCatalogCashback({ product_type: rows })).toBe("7%");
  });

  // #428 review — admin defaults missing commission to 0 on update, so failed
  // saves often look like commission_store: 0 + product_type rows.
  it("formatCatalogCashback > given commission_store 0 with product rows > then uses product rows", () => {
    expect(
      formatCatalogCashback({ commission_store: 0, product_type: rows }),
    ).toBe("7%");
    expect(
      formatCatalogCashback({ commission_store: "0%", product_type: rows }),
    ).toBe("7%");
  });

  it("formatCatalogCashback > given genuine 0 with no rows > then returns 0%", () => {
    expect(formatCatalogCashback({ commission_store: 0 })).toBe("0%");
  });

  it("formatCatalogCashback > given a non-zero store > then prefers the store", () => {
    expect(
      formatCatalogCashback({ commission_store: 5.5, product_type: rows }),
    ).toBe("5.5%");
  });

  it("formatMerchantCashback > given store 0 + rows > then uses product rows", () => {
    expect(
      formatMerchantCashback({
        commission_store: 0,
        commissions: [],
        product_type: rows,
      }),
    ).toBe("7%");
  });

  it("formatMerchantCashback > given partner Commission string > then uses it when store is empty", () => {
    expect(
      formatMerchantCashback({
        commissions: [{ Commission: "4.2%" }],
      }),
    ).toBe("4.2%");
  });

  it("formatPercentValue > #3106 > cuts a shown rate, never rounds it up", () => {
    expect(formatPercentValue(0.299)).toBe("0.29%");
    expect(formatPercentValue("2.958%")).toBe("2.95%");
    // 9.1 x 0.7 = 6.369999999999999 in binary: the float guard keeps 6.37.
    expect(formatPercentValue(9.1 * 0.7)).toBe("6.37%");
  });

  it("formatPercentValue > given more than 2 decimals > then keeps 2 digits", () => {
    expect(formatPercentValue(0.294)).toBe("0.29%");
    expect(formatPercentValue("0.294")).toBe("0.29%");
    expect(formatPercentValue(0.29)).toBe("0.29%");
    expect(formatPercentValue(5.6)).toBe("5.6%");
    expect(formatPercentValue(18.13)).toBe("18.13%");
    expect(formatPercentValue(7)).toBe("7%");
  });

  it("summarizeCashbackRange > given product rates > then starting-from is min and up-to is max", () => {
    expect(summarizeCashbackRange(["0.29%", "5.6%", "1.4%"])).toEqual({
      from: "0.29%",
      upTo: "5.6%",
    });
  });

  it("summarizeCashbackRange > given a single 0.29 headline > then both ends are 0.29%", () => {
    expect(summarizeCashbackRange(["0.29%"])).toEqual({
      from: "0.29%",
      upTo: "0.29%",
    });
  });
});
