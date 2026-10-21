import { describe, expect, it } from "vitest";

import { mapPublicShopCoupons } from "@mobile/api/shopCouponMapper";

describe("mapPublicShopCoupons brand identity (#2611)", () => {
  const liveCoupon = {
    _id: "coupon-1",
    name: "Free delivery",
    start_date: "2026-07-01",
    end_date: "2026-07-31",
  };

  it("given a populated brand > then carries the brand through for a cross-brand list", () => {
    const [coupon] = mapPublicShopCoupons([
      {
        ...liveCoupon,
        offer_id: {
          _id: "brand-1",
          offer_name: "Brand One",
          offer_name_display: "  Brand One Display  ",
          logo_circle: "https://cdn.example.test/brand-one.png",
        },
      },
    ]);

    expect(coupon.brandId).toBe("brand-1");
    // The display name is the customer-facing one; `offer_name` is internal.
    expect(coupon.brandName).toBe("Brand One Display");
    expect(coupon.brandLogoUri).toBe("https://cdn.example.test/brand-one.png");
  });

  it("given a brand with no display name > then falls back to the offer name", () => {
    const [coupon] = mapPublicShopCoupons([
      { ...liveCoupon, offer_id: { _id: "brand-2", offer_name: "Brand Two" } },
    ]);

    expect(coupon.brandName).toBe("Brand Two");
    expect(coupon.brandLogoUri).toBeNull();
  });

  /**
   * The shop detail page renders the same mapper for a single brand, where the
   * member already knows whose coupon it is. Brand fields being absent there
   * must stay a clean null rather than an empty string the UI would render.
   */
  it("given no populated brand > then the brand fields are null, not empty strings", () => {
    const [coupon] = mapPublicShopCoupons([liveCoupon]);

    expect(coupon.brandId).toBeNull();
    expect(coupon.brandName).toBeNull();
    expect(coupon.brandLogoUri).toBeNull();
  });

  it("given a brand logo that is not a safe http(s) url > then it is dropped", () => {
    const [coupon] = mapPublicShopCoupons([
      {
        ...liveCoupon,
        offer_id: {
          _id: "brand-3",
          offer_name: "Brand Three",
          logo_circle: "javascript:alert(1)",
        },
      },
    ]);

    expect(coupon.brandLogoUri).toBeNull();
  });
});

describe("mapPublicShopCoupons", () => {
  it("given the public GoDaddy coupon > then maps a code-less deal without inventing a code", () => {
    expect(
      mapPublicShopCoupons([
        {
          _id: "6a564de4535424c5c9370c0e",
          name: " Love U ",
          description: " 10% off eligible orders ",
          code: "   ",
          discount: "10",
          discount_type: "cash",
          discount_currency: "THB",
          min_spend: "100",
          min_spend_currency: "THB",
          start_date: "2026-07-10",
          start_time: "09:30",
          end_date: "2026-07-22",
          end_time: "22:15",
          destination_url: "https://tracking.example.test/godaddy?aff=1",
          link: "https://example.test/godaddy",
          code_enabled: false,
          eligibility: "members",
          max_cap: "500",
          max_cap_enabled: true,
          max_cap_currency: "THB",
          one_time_use_enabled: false,
          usage_per_user: "3",
          quantity: "40",
          remaining_quantity: "4",
          terms_and_conditions: "Valid for members only.",
        },
      ]),
    ).toEqual([
      {
        id: "6a564de4535424c5c9370c0e",
        // No populated offer on this fixture, so the brand is unknown here —
        // which is the shop detail page's normal case (#2611).
        brandId: null,
        brandLogoUri: null,
        brandName: null,
        code: null,
        codeEnabled: false,
        description: "10% off eligible orders",
        discount: 10,
        discountCurrency: "THB",
        discountType: "cash",
        endDate: "2026-07-22",
        endTime: "22:15",
        eligibility: "members",
        // #3130 — an old API's `destination_url` still means "a link exists",
        // but the URL itself never reaches the app model.
        linkAvailable: true,
        link: "https://example.test/godaddy",
        maxCap: 500,
        maxCapCurrency: "THB",
        minimumSpend: "100",
        minimumSpendCurrency: "THB",
        name: "Love U",
        oneTimeUse: false,
        remainingQuantity: 4,
        startDate: "2026-07-10",
        totalQuantity: 40,
        startTime: "09:30",
        termsAndConditions: "Valid for members only.",
        usagePerUser: 3,
      },
    ]);
  });

  it("given malformed rows or wrapper payloads > then ignores invalid rows and maps valid data", () => {
    expect(
      mapPublicShopCoupons({
        data: [
          null,
          { _id: "missing-name", name: "" },
          { _id: "save-20", name: "Save 20", code: "SAVE20", discount: 20 },
        ],
      }),
    ).toEqual([
      expect.objectContaining({
        code: "SAVE20",
        discount: 20,
        id: "save-20",
        name: "Save 20",
      }),
    ]);
  });

  it("given a disabled max cap > then omits the cap from the customer contract", () => {
    expect(
      mapPublicShopCoupons([
        {
          _id: "no-cap",
          name: "No cap deal",
          max_cap: 0,
          max_cap_enabled: false,
          max_cap_currency: "THB",
        },
      ]),
    ).toEqual([
      expect.objectContaining({
        maxCap: null,
        maxCapCurrency: null,
      }),
    ]);
  });
  it("given a sparse legacy coupon > then preserves unknown money and usage semantics", () => {
    const [coupon] = mapPublicShopCoupons([
      {
        _id: "legacy-sparse",
        name: "Legacy sparse",
        discount: 10,
        max_cap: 500,
        min_spend: "100",
      },
    ]);

    expect(coupon).toMatchObject({
      linkAvailable: false,
      discountCurrency: null,
      discountType: null,
      link: null,
      maxCap: null,
      maxCapCurrency: null,
      minimumSpendCurrency: null,
      oneTimeUse: null,
    });
  });

  it.each([
    [" https://track.example/exact?aff=1 ", true],
    ["javascript:alert(1)", false],
    ["/relative", false],
    ["https://coupon-user@track.example/exact", false],
    ["https://:coupon-secret@track.example/exact", false],
  ])(
    "given only an old API destination_url %p > then a link counts as available only when it is a verified HTTP URL",
    (destination, expected) => {
      const [coupon] = mapPublicShopCoupons([
        { _id: "destination", name: "Destination", destination_url: destination },
      ]);
      expect(coupon.linkAvailable).toBe(expected);
    },
  );
});

/**
 * #3130 — the public coupon read no longer hands out the partner tracking
 * link. The API answers `link_available`; the app keeps only that boolean and
 * the Use button always asks the signed-in mint for a member-tagged link.
 */
describe("mapPublicShopCoupons link availability (#3130)", () => {
  const base = { _id: "coupon-link", name: "Link deal", code_enabled: false };

  it("given link_available: true > then the coupon can be used", () => {
    const [coupon] = mapPublicShopCoupons([{ ...base, link_available: true }]);
    expect(coupon.linkAvailable).toBe(true);
  });

  it("given link_available: false > then the server's answer wins over a stale destination_url", () => {
    const [coupon] = mapPublicShopCoupons([
      {
        ...base,
        link_available: false,
        destination_url: "https://invl.me/stale",
      },
    ]);
    expect(coupon.linkAvailable).toBe(false);
  });

  it("given neither field > then no link is available", () => {
    const [coupon] = mapPublicShopCoupons([base]);
    expect(coupon.linkAvailable).toBe(false);
  });

  it("given an old API destination_url > then the raw partner URL never reaches the app model", () => {
    const [coupon] = mapPublicShopCoupons([
      { ...base, link_available: true, destination_url: "https://invl.me/raw" },
    ]);
    expect(coupon).not.toHaveProperty("destinationUrl");
    expect(JSON.stringify(coupon)).not.toMatch(/invl\.(me|us)|invol\.co/);
  });
});
