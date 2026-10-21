import { describe, expect, it } from "vitest";

import {
  formatCatalogCashback,
  formatFixedAmount,
  formatMerchantCashback,
  formatPercentValue,
  highestCashbackRate,
  highestProductTypeCashback,
  isFixedAmountRate,
  summarizeCashbackRange,
} from "@mobile/api/offerCashbackFormat";

/**
 * A whole offer document as the API sends it: the partner's own terms
 * (`commissions`) ride along with the member fields. #3129 — they are never
 * read for the member rate (founder decision, 2026-10-21).
 */
function offerDoc(
  doc: Parameters<typeof formatMerchantCashback>[0] & { commissions?: unknown },
): Parameters<typeof formatMerchantCashback>[0] {
  return doc;
}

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
      formatMerchantCashback(
        offerDoc({
          commission_store: 0,
          commissions: [],
          product_type: rows,
        }),
      ),
    ).toBe("7%");
  });

  it("formatMerchantCashback > #3129 > given only the partner's Commission > then null, never the partner's rate", () => {
    expect(
      formatMerchantCashback(
        offerDoc({
          commissions: [{ Commission: "4.2%" }],
        }),
      ),
    ).toBeNull();
  });

  it("formatMerchantCashback > #3129 > given a 0 store, rows and the partner's Commission > then the member's rows head", () => {
    expect(
      formatMerchantCashback(
        offerDoc({
          commission_store: 0,
          commissions: [{ Commission: "13.37%" }],
          product_type: rows,
        }),
      ),
    ).toBe("7%");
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

// #3129 — founder decision (2026-10-03), option A: fixed-amount rows show as
// plain amounts, the headline is the highest % row if any, otherwise the
// highest amount, and "%" is never appended to a partner text value.
describe("offerCashbackFormat > fixed-amount rows (#3129)", () => {
  // Express VPN 4819 as admin saves fixed-amount rows (productTypeDraft.ts).
  const fixedRows = [
    {
      name: "1-month plan",
      pay_in: "cash",
      commission_info: "",
      minimum: "",
      amount: 6.37,
      currency: "USD",
    },
    {
      name: "6-month plan",
      pay_in: "cash",
      commission_info: "",
      minimum: "",
      amount: 17.64,
      currency: "USD",
    },
    {
      name: "12-month plan",
      pay_in: "cash",
      commission_info: "",
      minimum: "",
      amount: 17.64,
      currency: "USD",
    },
  ];
  const teamRows = [
    { name: "Team plans", pay_in: "cashback", commission_info: "14.7" },
  ];
  // Partner feed text, in the partner's order: amounts first, then Team plans.
  const partnerCommissions = [
    { Commission: "USD 9.10" },
    { Commission: "USD 25.20" },
    { Commission: "21%" },
  ];

  it("formatFixedAmount > given an amount and currency > then reads 'CODE amount'", () => {
    expect(formatFixedAmount(6.37, "USD")).toBe("USD 6.37");
    expect(formatFixedAmount(17.64, "usd")).toBe("USD 17.64");
    expect(formatFixedAmount("6.37", " USD ")).toBe("USD 6.37");
    expect(formatFixedAmount(0.29, "USD")).toBe("USD 0.29");
  });

  it("formatFixedAmount > #3106 > given more than 2 decimals > then cuts, never rounds up", () => {
    expect(formatFixedAmount(17.649, "USD")).toBe("USD 17.64");
    expect(formatFixedAmount(6.379, "USD")).toBe("USD 6.37");
    // 9.1 x 0.7 = 6.369999999999999 in binary: the shared float guard keeps 6.37.
    expect(formatFixedAmount(9.1 * 0.7, "USD")).toBe("USD 6.37");
  });

  it("formatFixedAmount > given whole or one-decimal amounts > then prints money-style figures", () => {
    expect(formatFixedAmount(9.1, "USD")).toBe("USD 9.10");
    expect(formatFixedAmount(50, "THB")).toBe("THB 50");
    expect(formatFixedAmount(1500, "THB")).toBe("THB 1,500");
  });

  // #2846 rule: money is shown in THB or USD (the ledger currencies, and the
  // only two the admin cash field offers), never in a partner currency.
  it("formatFixedAmount > given a currency other than THB or USD > then null, never a partner currency", () => {
    expect(formatFixedAmount(150000, "VND")).toBeNull();
    expect(formatFixedAmount(25, "MYR")).toBeNull();
    expect(formatFixedAmount(10, "SGD")).toBeNull();
  });

  it("formatFixedAmount > given no usable amount or currency > then null, never a guess", () => {
    expect(formatFixedAmount(null, "USD")).toBeNull();
    expect(formatFixedAmount(undefined, "USD")).toBeNull();
    expect(formatFixedAmount(0, "USD")).toBeNull();
    expect(formatFixedAmount(0.004, "USD")).toBeNull();
    expect(formatFixedAmount(-5, "USD")).toBeNull();
    expect(formatFixedAmount("abc", "USD")).toBeNull();
    expect(formatFixedAmount("", "USD")).toBeNull();
    expect(formatFixedAmount(Number.POSITIVE_INFINITY, "USD")).toBeNull();
    expect(formatFixedAmount(6.37, "")).toBeNull();
    expect(formatFixedAmount(6.37, undefined)).toBeNull();
    expect(formatFixedAmount(6.37, "US Dollar")).toBeNull();
  });

  it("isFixedAmountRate > tells an amount from a percent", () => {
    expect(isFixedAmountRate("USD 17.64")).toBe(true);
    expect(isFixedAmountRate("THB 1,500")).toBe(true);
    expect(isFixedAmountRate("14.7%")).toBe(false);
    expect(isFixedAmountRate("12")).toBe(false);
    expect(isFixedAmountRate("—")).toBe(false);
    expect(isFixedAmountRate(undefined)).toBe(false);
  });

  it("highestCashbackRate > a percent wins; otherwise the highest amount", () => {
    expect(highestCashbackRate(["USD 6.37", "USD 17.64", "USD 17.64"])).toBe(
      "USD 17.64",
    );
    expect(highestCashbackRate(["USD 17.64", "14.7%", "3%"])).toBe("14.7%");
    expect(highestCashbackRate([null, "—"])).toBeNull();
  });

  it("highestCashbackRate > never compares amounts across currencies", () => {
    expect(highestCashbackRate(["USD 6.37", "THB 200"])).toBe("USD 6.37");
  });

  it("highestProductTypeCashback > stays percent-only (fixed amounts are not a %)", () => {
    expect(highestProductTypeCashback(fixedRows)).toBeNull();
  });

  it("formatCatalogCashback > given commission_store 0 + fixed-amount-only rows > then the highest amount", () => {
    expect(
      formatCatalogCashback({ commission_store: 0, product_type: fixedRows }),
    ).toBe("USD 17.64");
    expect(formatCatalogCashback({ product_type: fixedRows })).toBe(
      "USD 17.64",
    );
  });

  it("formatMerchantCashback > given commission_store 0 + fixed-amount-only rows > then the highest amount", () => {
    expect(
      formatMerchantCashback(
        offerDoc({
          commission_store: 0,
          commissions: partnerCommissions,
          product_type: fixedRows,
        }),
      ),
    ).toBe("USD 17.64");
  });

  it("formatCatalogCashback / formatMerchantCashback > given Team % plus fixed amounts > then the % row is the headline", () => {
    const product_type = [...teamRows, ...fixedRows];
    expect(formatCatalogCashback({ commission_store: 0, product_type })).toBe(
      "14.7%",
    );
    expect(
      formatMerchantCashback(
        offerDoc({
          commission_store: 0,
          commissions: partnerCommissions,
          product_type,
        }),
      ),
    ).toBe("14.7%");
  });

  it("formatCatalogCashback > given fixed amounts only in a partner currency > then no amount headline", () => {
    expect(
      formatCatalogCashback({
        commission_store: 0,
        product_type: [
          { name: "Ticket", pay_in: "cash", amount: 150000, currency: "VND" },
        ],
      }),
    ).toBe("0%");
  });

  it("formatMerchantCashback > given a partner amount as the only value > then never 'USD 9.10%'", () => {
    const headline = formatMerchantCashback(
      offerDoc({
        commissions: [{ Commission: "USD 9.10" }],
      }),
    );
    expect(headline).not.toBe("USD 9.10%");
    expect(headline).toBeNull();
  });

  it("formatMerchantCashback > #3129 > given a bare numeric partner value > then null, never the partner's rate", () => {
    expect(
      formatMerchantCashback(
        offerDoc({ commissions: [{ Commission: "4.2" }] }),
      ),
    ).toBeNull();
  });

  it("formatPercentValue > given non-numeric text > then never appends %", () => {
    expect(formatPercentValue("USD 9.10")).toBeNull();
    expect(formatPercentValue("Up to 8%")).toBe("Up to 8%");
    expect(formatPercentValue("4.2")).toBe("4.2%");
  });

  // #3129 review — affiliate-feed range text such as "0.49% - 2.45" (Lotus's
  // TH product_type rows) is a percent range missing its trailing "%". It keeps
  // main's output; only text that is not a percent stops getting a "%".
  it("formatPercentValue > given a feed percent range missing its trailing % > then keeps it and appends %", () => {
    expect(formatPercentValue("0.49% - 2.45")).toBe("0.49% - 2.45%");
    expect(formatPercentValue("0.98% - 1.47")).toBe("0.98% - 1.47%");
    expect(formatPercentValue(" 0.98% - 1.47 ")).toBe("0.98% - 1.47%");
    expect(formatPercentValue("0.49%-2.45")).toBe("0.49%-2.45%");
    expect(formatPercentValue("0.49% – 2.45")).toBe("0.49% – 2.45%");
  });

  it("formatPercentValue > given a complete percent range > then returns it as is", () => {
    expect(formatPercentValue("0.49% - 2.45%")).toBe("0.49% - 2.45%");
    expect(formatPercentValue("0.49% – 2.45%")).toBe("0.49% – 2.45%");
  });

  it("formatPercentValue > given currency or amount ranges > then still null, never a %", () => {
    expect(formatPercentValue("USD 9.10")).toBeNull();
    expect(formatPercentValue("USD 9.10 - 25.20")).toBeNull();
    expect(formatPercentValue("THB 50% - 100")).toBeNull();
    expect(formatPercentValue("")).toBeNull();
  });

  it("formatPercentValue > given text with no % that is not a bare number > then null (row hidden)", () => {
    expect(formatPercentValue("1 - 2")).toBeNull();
    expect(formatPercentValue("0.49 – 2.45")).toBeNull();
    expect(formatPercentValue("Up to 8")).toBeNull();
    expect(formatPercentValue("50 THB")).toBeNull();
  });

  // #3129 — founder decision (2026-10-21): the partner's rate never heads.
  // With commission_store 0, the member's product-type % row is the headline,
  // never the partner's commissions[0] percent (which used to win here).
  it("formatMerchantCashback > given commission_store 0, partner '21%' first and a 14.7% Team row > then the member's 14.7% heads", () => {
    expect(
      formatMerchantCashback(
        offerDoc({
          commission_store: 0,
          commissions: [{ Commission: "21%" }, { Commission: "USD 9.10" }],
          product_type: [...teamRows, ...fixedRows],
        }),
      ),
    ).toBe("14.7%");
  });

  it("formatCatalogCashback > #3129 > reads the same headline rule as the shop page, '0%' when there is none", () => {
    for (const doc of [
      { commission_store: 5.5, product_type: teamRows },
      { commission_store: 0, product_type: teamRows },
      { commission_store: 0, product_type: fixedRows },
      { product_type: [...teamRows, ...fixedRows] },
    ]) {
      expect(formatCatalogCashback(doc)).toBe(formatMerchantCashback(doc));
    }
    expect(formatCatalogCashback({})).toBe("0%");
    expect(formatMerchantCashback({})).toBeNull();
  });

  it("summarizeCashbackRange > never mixes amounts into the % range", () => {
    expect(summarizeCashbackRange(["USD 6.37", "USD 17.64"])).toBeNull();
    expect(summarizeCashbackRange(["14.7%", "USD 17.64"])).toEqual({
      from: "14.7%",
      upTo: "14.7%",
    });
  });

  it("formatCatalogCashback > given a zero amount row (KTC-style) > then no amount headline", () => {
    expect(
      formatCatalogCashback({
        commission_store: 0,
        product_type: [
          { name: "Card", pay_in: "cash", amount: 0, currency: "THB" },
        ],
      }),
    ).toBe("0%");
  });

  // #3129 review — founder rule: the highest % row if there is one. A feed
  // percent range row ("0.49% - 2.45") is a % row even though it has no single
  // number, so an amount never takes the headline from it; the headline keeps
  // the %/commission_store path exactly as main did for range rows.
  const rangeAndAmount = [
    { minimum: "0.49% - 2.45" },
    { pay_in: "cash", amount: 5, currency: "USD" },
  ];

  it("formatCatalogCashback > given a feed % range row plus a fixed amount > then never the amount", () => {
    expect(
      formatCatalogCashback({
        commission_store: 2.45,
        product_type: rangeAndAmount,
      }),
    ).toBe("2.45%");
    expect(
      formatCatalogCashback({
        commission_store: 0,
        product_type: rangeAndAmount,
      }),
    ).toBe("0%");
    expect(formatCatalogCashback({ product_type: rangeAndAmount })).toBe("0%");
  });

  it("formatMerchantCashback > given a feed % range row plus a fixed amount > then never the amount", () => {
    expect(
      formatMerchantCashback({
        commission_store: 2.45,
        product_type: rangeAndAmount,
      }),
    ).toBe("2.45%");
    expect(
      formatMerchantCashback({
        commission_store: 0,
        product_type: rangeAndAmount,
      }),
    ).toBe("0%");
    expect(formatMerchantCashback({ product_type: rangeAndAmount })).toBeNull();
  });

  it("highestCashbackRate > given a % range rate plus an amount > then never the amount", () => {
    expect(highestCashbackRate(["0.49% - 2.45%", "USD 5"])).toBeNull();
    expect(highestCashbackRate(["0.49% - 2.45%", "USD 5", "1.2%"])).toBe(
      "1.2%",
    );
  });
});
