import { describe, expect, it } from "vitest";
import {
  bestPercentFromPartnerRates,
  buildSuggestedAppDeeplink,
  formatOfferCashbackLabel,
  formatPartnerRatesMinMax,
  resolveTopBrandCashbackLabel,
  singlePartnerPercent,
} from "./offerDeeplink";

/**
 * This builder is the admin twin of
 * apps/api/src/admin/commission-management/commission-partner.util.ts and had no
 * test on its URL at all, which is how it shipped a link that was dead on two
 * counts (unclaimed host `gogocash.app`, non-existent `open/offer` route) and
 * how it stayed divergent from the API twin once before (#517/#518).
 */
describe("buildSuggestedAppDeeplink", () => {
  const offer = {
    _id: "695f3063bff67c7fc8e5c74a",
    lookup_value: "cps",
    currency: "USD",
    commissions: [],
    commission_store: 5,
  } as Parameters<typeof buildSuggestedAppDeeplink>[0];

  it("given an offer > builds an app.gogocash.co shop URL without bestRate", () => {
    const url = buildSuggestedAppDeeplink(offer, "involve_asia", 5, "global");

    expect(url).toBe(
      "https://app.gogocash.co/shop/695f3063bff67c7fc8e5c74a?currency=USD&affNetwork=involve_asia",
    );
    expect(url).not.toContain("gogocash.app");
    expect(url).not.toContain("/open/offer/");
    expect(url).not.toContain("bestRate=");
  });

  it("given feed commissions and store > still omits bestRate", () => {
    const url = buildSuggestedAppDeeplink(
      {
        ...offer,
        commissions: [{ Commission: "7%" }, { Commission: "14%" }],
        commission_store: 21,
      },
      "impact",
      21,
      "global",
    );
    expect(url).not.toContain("bestRate=");
    expect(url).toContain("affNetwork=impact");
    expect(url).toContain("currency=USD");
  });

  // Production holds offers whose operator-supplied `lookup_value` is the
  // tracking model rather than a brand slug, so keying the path on it collapsed
  // every CPS offer onto `/open/offer/cps`.
  it("given two offers sharing a lookup_value > keeps their URLs distinct", () => {
    const first = buildSuggestedAppDeeplink(
      { ...offer, _id: "offer_one" },
      "involve_asia",
      5,
      "global",
    );
    const second = buildSuggestedAppDeeplink(
      { ...offer, _id: "offer_two" },
      "involve_asia",
      5,
      "global",
    );

    expect(first).not.toEqual(second);
  });

  it("given a non-global store id > still appends store=", () => {
    expect(
      buildSuggestedAppDeeplink(offer, "involve_asia", 5, "shopee_cps"),
    ).toContain("&store=shopee_cps");
  });
});

describe("formatPartnerRatesMinMax", () => {
  it("returns dash when commissions are empty", () => {
    expect(formatPartnerRatesMinMax({ commissions: [] })).toBe("—");
    expect(formatPartnerRatesMinMax(null)).toBe("—");
  });

  it("summarizes string commission arrays", () => {
    expect(formatPartnerRatesMinMax({ commissions: ["3% CPA", "7%"] })).toBe(
      "Min 3% · Max 7%",
    );
    expect(formatPartnerRatesMinMax({ commissions: ["5%"] })).toBe("5%");
  });

  it("summarizes Involve-style commission objects from the real API", () => {
    expect(
      formatPartnerRatesMinMax({
        commissions: [{ Commission: "2.80%" }, { Commission: "6.50%" }],
      }),
    ).toBe("Min 2.8% · Max 6.5%");
  });
});

describe("bestPercentFromPartnerRates", () => {
  it("reads percentages from Involve-style commission objects", () => {
    expect(
      bestPercentFromPartnerRates([
        { Commission: "2.80%" },
        { Commission: "6.50%" },
      ]),
    ).toBe(6.5);
  });
});

/*
 * #5466 (review round 1, L2): a program switched from Manual to Auto starts
 * its Partner rate box from the partner's own percent, only when the terms
 * name exactly one. Tiers, a range or no percent leave the box empty.
 */
describe("singlePartnerPercent", () => {
  it("given one percent, repeated or beside an amount > returns it", () => {
    expect(singlePartnerPercent([{ Commission: "4%" }])).toBe(4);
    expect(
      singlePartnerPercent([{ Commission: "4.2%" }, { Commission: "4.20%" }]),
    ).toBe(4.2);
    expect(singlePartnerPercent(["THB 50", "3.5%"])).toBe(3.5);
  });

  it("given tiers, a range or no percent > returns null", () => {
    expect(
      singlePartnerPercent([{ Commission: "2%" }, { Commission: "8%" }]),
    ).toBeNull();
    expect(singlePartnerPercent(["2% - 8%"])).toBeNull();
    expect(singlePartnerPercent(["THB 50"])).toBeNull();
    expect(singlePartnerPercent([])).toBeNull();
    expect(singlePartnerPercent([{ Commission: "0%" }])).toBeNull();
  });
});

/*
 * #3129 (founder decision, 2026-10-21, "Option A"): the admin's rail preview
 * label is the member rate only, by the same rule as the API's
 * `resolveOfferCashbackLabel` (apps/api/src/offer/member-cashback-rate.ts) and
 * the app. No member rate means no figure (''), which members see as
 * "Earn cashback"; the partner's `commissions` are never read, not even at the
 * 70% member share. `memberCashbackRate.parity.test.ts` checks the two rules
 * over one corpus.
 */
describe("formatOfferCashbackLabel", () => {
  const PARTNER_ONLY = [{ Commission: "2.80%" }, { Commission: "6.50%" }];
  const PERCENT_ROWS = [
    {
      name: "Electronics",
      pay_in: "cashback" as const,
      commission_info: "4.44",
    },
    { name: "Fashion", pay_in: "cashback" as const, commission_info: "6.66" },
  ];
  const FIXED_AMOUNT_ROWS = [
    {
      name: "1-month plan",
      pay_in: "cash" as const,
      commission_info: "",
      amount: 6.37,
      currency: "USD",
    },
    {
      name: "12-month plan",
      pay_in: "cash" as const,
      commission_info: "",
      amount: 17.64,
      currency: "USD",
    },
  ];

  it("given commission_store > then formats it as the member percent", () => {
    const offer = { commission_store: 7, commissions: [{ Commission: "10%" }] };
    expect(formatOfferCashbackLabel(offer)).toBe("7%");
  });

  it("given commission_store with three decimals > then cuts it to two, never rounds (#3106)", () => {
    expect(formatOfferCashbackLabel({ commission_store: 9.367 })).toBe("9.36%");
  });

  it("given product-type rows only > then shows the highest member row", () => {
    expect(
      formatOfferCashbackLabel({
        commission_store: null,
        product_type: PERCENT_ROWS,
      }),
    ).toBe("6.66%");
  });

  it("given commission_store zero beside product-type rows > then the rows decide", () => {
    expect(
      formatOfferCashbackLabel({
        commission_store: 0,
        product_type: PERCENT_ROWS,
      }),
    ).toBe("6.66%");
  });

  it("given fixed-amount rows only > then shows the highest amount", () => {
    expect(formatOfferCashbackLabel({ product_type: FIXED_AMOUNT_ROWS })).toBe(
      "USD 17.64",
    );
  });

  it("given partner commissions and no member rate > then shows no figure, not partner x 70%", () => {
    const offer = { commission_store: null, commissions: PARTNER_ONLY };
    expect(formatOfferCashbackLabel(offer)).toBe("");
  });

  it("given commission_store zero and partner commissions only > then shows no figure", () => {
    const offer = { commission_store: 0, commissions: [{ Commission: "10%" }] };
    expect(formatOfferCashbackLabel(offer)).toBe("");
  });

  it("given no offer > then shows no figure", () => {
    expect(formatOfferCashbackLabel(null)).toBe("");
    expect(formatOfferCashbackLabel(undefined)).toBe("");
  });
});

describe("resolveTopBrandCashbackLabel", () => {
  it("given saved cashback > then prefers the saved label", () => {
    expect(
      resolveTopBrandCashbackLabel({ commission_store: 7 }, "Custom copy"),
    ).toBe("Custom copy");
  });

  it("given empty saved cashback > then falls back to offer commission", () => {
    expect(resolveTopBrandCashbackLabel({ commission_store: 7 }, "")).toBe(
      "7%",
    );
  });

  it("given no saved cashback and no member rate > then shows no figure, not partner x 70%", () => {
    const offer = {
      commission_store: null,
      commissions: [{ Commission: "13.37%" }],
    };
    expect(resolveTopBrandCashbackLabel(offer, "")).toBe("");
  });

  it("given saved Up to label > then compacts for card layout", () => {
    expect(
      resolveTopBrandCashbackLabel({ commission_store: 7 }, "Up to 2.02%"),
    ).toBe("2.02%");
  });
});
