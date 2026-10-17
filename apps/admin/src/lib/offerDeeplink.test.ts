import { describe, expect, it } from "vitest";
import {
  bestPercentFromPartnerRates,
  buildSuggestedAppDeeplink,
  formatOfferCashbackLabel,
  formatPartnerRatesMinMax,
  resolveTopBrandCashbackLabel,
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

describe("formatOfferCashbackLabel", () => {
  it("given commission_store > then formats as percent", () => {
    expect(
      formatOfferCashbackLabel({ commission_store: 7, commissions: [] }),
    ).toBe("7%");
  });

  it("given Involve commissions without commission_store > then uses max percent after 30% fee", () => {
    expect(
      formatOfferCashbackLabel({
        commission_store: null,
        commissions: [{ Commission: "2.80%" }, { Commission: "6.50%" }],
      }),
    ).toBe("4.55%");
  });

  it("given commission_store zero > then falls back to partner rates", () => {
    expect(
      formatOfferCashbackLabel({
        commission_store: 0,
        commissions: [{ Commission: "10%" }],
      }),
    ).toBe("7%");
  });
});

describe("resolveTopBrandCashbackLabel", () => {
  it("given saved cashback > then prefers the saved label", () => {
    expect(
      resolveTopBrandCashbackLabel(
        { commission_store: 7, commissions: [] },
        "Custom copy",
      ),
    ).toBe("Custom copy");
  });

  it("given empty saved cashback > then falls back to offer commission", () => {
    expect(
      resolveTopBrandCashbackLabel(
        { commission_store: 7, commissions: [] },
        "",
      ),
    ).toBe("7%");
  });

  it("given saved Up to label > then compacts for card layout", () => {
    expect(
      resolveTopBrandCashbackLabel(
        { commission_store: 7, commissions: [] },
        "Up to 2.02%",
      ),
    ).toBe("2.02%");
  });
});
