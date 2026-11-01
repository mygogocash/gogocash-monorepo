import { describe, expect, it, vi } from "vitest";
import { isMerchantOfferResponse } from "../api/merchantTypes";
import {
  buildTrackingPeriodSteps,
  mapMerchantOfferToShopDetail,
  mapProductTypeRows,
  resolveActiveShopCashback,
  resolveActiveShopMaxCap,
} from "../api/merchantMapper";

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

const fixtureShop = {
  id: "brand-grocery-galaxy-1001",
  brand: "Grocery Galaxy",
  bannerAsset: "home-side-watch",
  category: "others",
  cashback: "26.5%",
  extraCashback: "14%",
  logoText: "GO",
  productRates: [{ name: "Groceries", rate: "0%" }],
  note: "fixture merchant campaign note",
  shopNowLabel: "Shop Now",
  disclaimer: "static legal copy",
  // Grocery Galaxy fixture prose — must not leak onto live-mapped shops (#955).
  maxPerTransaction: "Cashback maximum up to 50 THB per transaction.",
  trackingPeriod: [
    { label: "Purchase", detail: "with GoGoCash", icon: "shopping" },
    { label: "Tracking", detail: "within 30 day", icon: "check" },
    { label: "Confirm", detail: "within 30 day", icon: "bank" },
  ],
  // Fixture Grocery Galaxy default — live mapping must overwrite this.
  rateSummary: { from: "0%", upTo: "0%" },
} as const;

// A live GET /offer/:id doc with only the partner's own terms (commissions)
// and no member rate. #3129 — the partner's 5.6% is never shown as the
// member rate; tests that need a rate give the offer a commission_store.
const liveOffer = {
  _id: "68345f00aa11bb22cc33dd44",
  categories: "Fashion",
  commissions: [{ Commission: "5.6%" }],
  logo: "https://cdn.example/logo.png",
  banner: "backend-banner-file-id",
  merchant_id: 2048,
  offer_id: 1024,
  offer_name: "Lazada TH",
  source: "involve",
  status: "active",
  tracking_link: "https://tracking.example/lazada",
  custom_terms: "1. Custom merchant term\n2. No stacking",
  note_to_user: "Flash sale this week only.",
  policy_category_id: "68345f00aa11bb22cc33dd99",
};

describe("isMerchantOfferResponse", () => {
  it("given a live offer doc > then narrows", () => {
    expect(isMerchantOfferResponse(liveOffer)).toBe(true);
  });

  it("given the fixture shop, arrays, or null > then rejects", () => {
    expect(isMerchantOfferResponse(fixtureShop)).toBe(false);
    expect(isMerchantOfferResponse([liveOffer])).toBe(false);
    expect(isMerchantOfferResponse(null)).toBe(false);
  });
});

describe("mapMerchantOfferToShopDetail", () => {
  it("given staging media banner and logo > then both route through the image transform at their widths", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        banner: "https://media-staging.gogocash.co/brands/shop-banner.png",
        logo: "https://media-staging.gogocash.co/brands/shop-logo.png",
      },
      fixtureShop,
    );

    expect(shop.bannerUri).toBe(
      "https://media-staging.gogocash.co/brands/shop-banner.png",
    );
    expect(shop.logoUri).toBe(
      "https://media-staging.gogocash.co/brands/shop-logo.png",
    );
  });

  it("given a live offer > then overlays identity and media without leaking fixture merchant copy", () => {
    const shop = mapMerchantOfferToShopDetail(
      { ...liveOffer, commission_store: 5.6 },
      fixtureShop,
    );

    expect(shop.id).toBe("68345f00aa11bb22cc33dd44");
    expect(shop.brand).toBe("Lazada TH");
    expect(shop.category).toBe("Fashion");
    expect(shop.cashback).toBe("5.6%");
    // #3130 — the raw partner link never reaches the shop model; Shop Now
    // always mints a member-tagged link server-side.
    expect(shop).not.toHaveProperty("trackingUrl");
    // Network ids ride through so Shop Now can mint a per-user tracked link.
    expect(shop.offerId).toBe(1024);
    expect(shop.merchantId).toBe(2048);
    expect(shop.logoUri).toBe("https://cdn.example/logo.png");
    expect(shop.bannerUri).toBe(
      "https://drive.google.com/thumbnail?id=backend-banner-file-id&sz=w1920",
    );
    expect(shop.logoText).toBe("LT");
    expect(shop.extraCashback).toBe("5.6%");
    expect(shop.productRates).toEqual([{ name: "Lazada TH", rate: "5.6%" }]);
    expect(shop.rateSummary).toEqual({ from: "5.6%", upTo: "5.6%" });
    expect(shop.note).toBe("Flash sale this week only.");
    expect(shop.noteToUser).toBe("Flash sale this week only.");
    expect(shop.customTerms).toBe("1. Custom merchant term\n2. No stacking");
    expect(shop.policyCategoryId).toBe("68345f00aa11bb22cc33dd99");
    // Brand-less constant so tc() can reverse-look-up the catalog value in Thai mode.
    expect(shop.disclaimer).toBe(
      "Cashback rates, tracking windows, exclusions, and availability can change. " +
        "Final approval remains subject to the merchant and partner network.",
    );
    expect(shop.disclaimer).not.toBe("static legal copy");
    expect(shop.shopNowLabel).toBe("Shop Now");
    expect(shop.source).toBe("involve");
  });

  it("keeps source=impact so Shop Now can mint on the Impact rail", () => {
    const shop = mapMerchantOfferToShopDetail(
      { ...liveOffer, source: "impact" },
      fixtureShop,
    );
    expect(shop.source).toBe("impact");
  });

  // #3130 — an older API still sends `tracking_link` on GET /offer/:id. Valid
  // or hostile, it must not become a field the screen could open: the raw
  // partner link carries no member tag.
  it.each([
    ["a valid", "https://invl.me/aff_m?offer_id=1024"],
    ["an intent://", "intent://evil#Intent;scheme=http;end"],
    ["a javascript:", "javascript:alert(1)"],
    ["no", undefined],
  ])(
    "given %s tracking_link > then the shop model carries no raw partner link",
    (_label, trackingLink) => {
      const offer = { ...liveOffer, tracking_link: trackingLink };
      const shop = mapMerchantOfferToShopDetail(offer, fixtureShop);

      expect(shop).not.toHaveProperty("trackingUrl");
      expect(JSON.stringify(shop)).not.toMatch(/invl\.me|intent:|javascript:/);
    },
  );

  it("given Shopee-style 0.29 store and fixture 0% summary > starting from and up to are 0.29%", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        offer_name: "Shopee",
        commission_store: 0.29,
        commissions: [],
        product_type: [],
      },
      fixtureShop,
    );

    expect(shop.cashback).toBe("0.29%");
    expect(shop.rateSummary).toEqual({ from: "0.29%", upTo: "0.29%" });
  });

  it("given product-type rows > starting from is the lowest and up to is the highest", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 0,
        commissions: [],
        product_type: [
          { name: "Hotel", commission_info: "3.92" },
          { name: "Flight", commission_info: "0.7" },
          { name: "Tour", minimum: "1.75" },
        ],
      },
      fixtureShop,
    );

    expect(shop.rateSummary).toEqual({ from: "0.7%", upTo: "3.92%" });
  });

  it("#310 > given the custom-writing sentinel > then no category policy endpoint is requested", () => {
    const shop = mapMerchantOfferToShopDetail(
      { ...liveOffer, policy_category_id: "custom" },
      fixtureShop,
    );

    expect(shop.customTerms).toBe("1. Custom merchant term\n2. No stacking");
    expect(shop.policyCategoryId).toBeUndefined();
  });

  it("#316 > given an enabled admin brand-category override > then customer detail uses it instead of the partner feed category", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        categories: "Shopping",
        offer_display_tags: {
          brand_category_enabled: true,
          brand_category_label: "Digital Services",
        },
      },
      fixtureShop,
    );

    expect(shop.category).toBe("Digital Services");
  });

  it("#316 > given a disabled or blank admin category override > then customer detail keeps the partner feed category", () => {
    const disabled = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        categories: "Shopping",
        offer_display_tags: {
          brand_category_enabled: false,
          brand_category_label: "Digital Services",
        },
      },
      fixtureShop,
    );
    const blank = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        categories: "Shopping",
        offer_display_tags: {
          brand_category_enabled: true,
          brand_category_label: "  ",
        },
      },
      fixtureShop,
    );

    expect(disabled.category).toBe("Shopping");
    expect(blank.category).toBe("Shopping");
  });

  it("given tracking_period with tracking 7 and confirm 15 > then steps read within N day with fixture labels and icons", () => {
    const shop = mapMerchantOfferToShopDetail(
      { ...liveOffer, tracking_period: { tracking_days: 7, confirm_days: 15 } },
      fixtureShop,
    );

    expect(shop.trackingPeriod).toEqual([
      { label: "Purchase", detail: "with GoGoCash", icon: "shopping" },
      { label: "Tracking", detail: "within 7 day", icon: "check" },
      { label: "Confirm", detail: "within 15 day", icon: "bank" },
    ]);
  });

  it("given no tracking_period field (older API) > then fixture steps pass through unchanged", () => {
    const shop = mapMerchantOfferToShopDetail(liveOffer, fixtureShop);

    expect(shop.trackingPeriod).toEqual(fixtureShop.trackingPeriod);
  });

  it("given a three_step tracking_period with subtitles > then Tracking and Confirm carry them", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        tracking_period: {
          tracking_days: 7,
          confirm_days: 15,
          flow_type: "three_step",
          tracking_subtitle: "from the following month",
          confirm_subtitle: "after validation",
        },
      },
      fixtureShop,
    );

    expect(shop.trackingPeriod).toEqual([
      { label: "Purchase", detail: "with GoGoCash", icon: "shopping" },
      {
        label: "Tracking",
        detail: "within 7 day",
        icon: "check",
        subtitle: "from the following month",
      },
      {
        label: "Confirm",
        detail: "within 15 day",
        icon: "bank",
        subtitle: "after validation",
      },
    ]);
  });

  it("given a two_step tracking_period > then the strip collapses to Purchase + a combined Tracking and confirm step", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        tracking_period: {
          tracking_days: 7,
          confirm_days: 45,
          flow_type: "two_step",
          tracking_subtitle: "from the following month",
          confirm_subtitle: "once the store approves",
        },
      },
      fixtureShop,
    );

    expect(shop.trackingPeriod).toEqual([
      { label: "Purchase", detail: "with GoGoCash", icon: "shopping" },
      {
        label: "Tracking and confirm",
        detail: "within 45 day",
        icon: "bank",
        subtitle: "once the store approves",
      },
    ]);
  });

  it("given a tracking_period without flow_type (older API) > then it renders as three_step without subtitle lines", () => {
    const shop = mapMerchantOfferToShopDetail(
      { ...liveOffer, tracking_period: { tracking_days: 7, confirm_days: 15 } },
      fixtureShop,
    );

    expect(shop.trackingPeriod).toHaveLength(3);
    expect(
      shop.trackingPeriod.every((step) => step.subtitle === undefined),
    ).toBe(true);
  });

  it("buildTrackingPeriodSteps > given zero, negative, or non-integer days > then it returns null", () => {
    expect(buildTrackingPeriodSteps(undefined)).toBeNull();
    expect(
      buildTrackingPeriodSteps({ tracking_days: 0, confirm_days: 30 }),
    ).toBeNull();
    expect(
      buildTrackingPeriodSteps({ tracking_days: 30, confirm_days: -1 }),
    ).toBeNull();
    expect(
      buildTrackingPeriodSteps({ tracking_days: 2.5, confirm_days: 30 }),
    ).toBeNull();
    expect(buildTrackingPeriodSteps({ tracking_days: 30 })).toBeNull();
  });

  it("given missing commission info > then does not leak fixture cashback onto the live merchant", () => {
    const shop = mapMerchantOfferToShopDetail(
      { ...liveOffer, commissions: [] },
      fixtureShop,
    );

    expect(shop.cashback).toBe("—");
    expect(shop.extraCashback).toBe("—");
    expect(shop.productRates).toEqual([{ name: "Lazada TH", rate: "—" }]);
    expect(shop.cashback).not.toBe(fixtureShop.cashback);
  });

  // #428 — product-type rows present but headline commission fields empty.
  it("given product_type rates without commission_store > then uses the highest product rate", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commissions: [],
        product_type: [
          { name: "Fashion", pay_in: "cashback", commission_info: "2.5" },
          { name: "Beauty", pay_in: "cashback", commission_info: "6" },
        ],
      },
      fixtureShop,
    );

    expect(shop.cashback).toBe("6%");
    expect(shop.extraCashback).toBe("6%");
    // #465 — list rows, not a single synthetic headline.
    expect(shop.productRates).toEqual([
      { name: "Fashion", rate: "2.5%" },
      { name: "Beauty", rate: "6%" },
    ]);
  });

  it("given extra_cashback_tag off > then showExtraCashbackTag is false (#472)", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        offer_display_tags: {
          brand_category_enabled: true,
          brand_category_label: "Electronics",
          extra_cashback_tag: false,
        },
      },
      fixtureShop,
    );

    expect(shop.showExtraCashbackTag).toBe(false);
  });

  // #3885 — Brand info tags on the shop page.
  it("given is_platform and extra_store on > then maps Platform and Top brand flags", () => {
    const shop = mapMerchantOfferToShopDetail(
      { ...liveOffer, is_platform: true, extra_store: true },
      fixtureShop,
    );
    expect(shop.isPlatform).toBe(true);
    expect(shop.isTopBrand).toBe(true);
  });

  it("given is_platform and extra_store missing > then both Brand info flags are false", () => {
    const shop = mapMerchantOfferToShopDetail(liveOffer, fixtureShop);
    expect(shop.isPlatform).toBe(false);
    expect(shop.isTopBrand).toBe(false);
  });

  it("given the expire tag > then maps expireInDays (null when off)", () => {
    const on = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        offer_display_tags: {
          expire_in_days_enabled: true,
          expire_in_days: 14,
        },
      },
      fixtureShop,
    );
    const off = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        offer_display_tags: {
          expire_in_days_enabled: false,
          expire_in_days: 14,
        },
      },
      fixtureShop,
    );
    expect(on.expireInDays).toBe(14);
    expect(off.expireInDays).toBeNull();
  });

  it("given commission_store 0 with product_type rates > then uses the highest product rate", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 0,
        commissions: [],
        product_type: [
          { name: "Beauty", pay_in: "cashback", commission_info: "8" },
        ],
      },
      fixtureShop,
    );

    expect(shop.cashback).toBe("8%");
  });

  it("given a numeric commission_store without a percent sign > then formats it", () => {
    const shop = mapMerchantOfferToShopDetail(
      { ...liveOffer, commission_store: "7.25" },
      fixtureShop,
    );

    expect(shop.cashback).toBe("7.25%");
  });

  it("#3129 > given only the partner's commission > then no figure, never the partner's rate", () => {
    for (const Commission of ["7.25", "5.6%"]) {
      const shop = mapMerchantOfferToShopDetail(
        { ...liveOffer, commissions: [{ Commission }] },
        fixtureShop,
      );

      expect(shop.cashback).toBe("—");
      expect(JSON.stringify(shop.productRates)).not.toContain(
        Commission.replace("%", ""),
      );
    }
  });

  it("given logo_desktop and legacy logo > then prefers admin desktop logo", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        logo: "https://cdn.example/legacy.png",
        logo_desktop: "https://cdn.example/desktop.png",
      },
      fixtureShop,
    );

    expect(shop.logoUri).toBe("https://cdn.example/desktop.png");
  });

  it("given offer_name_display from staging Shopee detail > then prefers display name over offer_name", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        _id: "6a49f3e6ce2e0da81d6dc375",
        offer_name: "Shopee Affiliate Program",
        offer_name_display: "Shopee",
        commission_store: 2.02,
        commissions: [{ Commission: "2.89%" }],
      },
      fixtureShop,
    );

    expect(shop.brand).toBe("Shopee");
    expect(shop.cashback).toBe("2.02%");
  });

  it("given missing offer_name but display name present > then still maps brand", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        offer_name: "",
        offer_name_display: "Shopee",
      },
      fixtureShop,
    );

    expect(shop.brand).toBe("Shopee");
  });

  it("given no banner but logo_circle brand cover > then uses cover on shop hero", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        banner: undefined,
        logo_circle: "https://cdn.example/cover.png",
      },
      fixtureShop,
    );

    expect(shop.bannerUri).toBe("https://cdn.example/cover.png");
  });

  // Upsize highlight (owner, 2026-09-04): a live per-line upsize no longer
  // REPLACES the normal list. The upsized lines move into `upsizeRates` (new
  // rate only — the normal rate is hidden while the window runs) and every
  // normal line that was not upsized stays in `productRates`, in admin order.
  it("#471 > given active upsize product lines > then upsized lines move to upsizeRates and the normal list keeps the rest", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 2.8,
        commissions: [{ Commission: "2.8%" }],
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
          { name: "OPPO Find X9", pay_in: "cashback", commission_info: "1.5" },
          { name: "Tablets", pay_in: "cashback", commission_info: "2" },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_product_types: [
          {
            name: "OPPO Find X9",
            pay_in: "cashback",
            commission_info: "3.5",
          },
        ],
      },
      fixtureShop,
    );

    expect(shop.upsizeRates).toEqual([
      { name: "OPPO Find X9", previousRate: "1.5%", rate: "3.5%" },
    ]);
    expect(shop.productRates).toEqual([
      { name: "Phones", rate: "2.8%" },
      { name: "Tablets", rate: "2%" },
    ]);
    expect(shop.upsizeEndsOn).toBe("2099-12-31");
    expect(shop.allProductTypes).toBe(false);
  });

  it("upsize highlight > given an upsized line above the base ceiling > then the hero is the highest rate on the page", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 2.8,
        commissions: [{ Commission: "2.8%" }],
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_product_types: [
          { name: "Phones", pay_in: "cashback", commission_info: "3.5" },
        ],
      },
      fixtureShop,
    );

    expect(shop.cashback).toBe("3.5%");
    expect(shop.extraCashback).toBe("3.5%");
    // The one upsized type left the normal list, which is now empty.
    expect(shop.productRates).toEqual([]);
    expect(shop.upsizeRates).toEqual([
      { name: "Phones", previousRate: "2.8%", rate: "3.5%" },
    ]);
  });

  it("upsize highlight > given a normal line above every upsized line > then the hero keeps the base ceiling", () => {
    // Traveloka, 2026-09-04: eSIM 9.8% outranks the 3.92% upsize.
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 9.8,
        commissions: undefined,
        product_type: [
          { name: "Hotel", pay_in: "cashback", commission_info: 2.43 },
          {
            name: "International Flights",
            pay_in: "cashback",
            commission_info: 0.66,
          },
          {
            name: "Attractions and Tours",
            pay_in: "cashback",
            commission_info: 1.96,
          },
          {
            name: "Disneyland and Universal Studios Tickets",
            pay_in: "cashback",
            commission_info: 0.49,
          },
          {
            name: "Participating eSIM (GoHub and Billion Connect)",
            pay_in: "cashback",
            commission_info: 9.8,
          },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-09-30",
        upsize_product_types: [
          {
            name: "Attractions and Tours",
            pay_in: "cashback",
            commission_info: 3.92,
          },
          {
            name: "International Flights",
            pay_in: "cashback",
            commission_info: 0.98,
          },
        ],
      },
      fixtureShop,
    );

    expect(shop.cashback).toBe("9.8%");
    expect(shop.upsizeRates).toEqual([
      { name: "Attractions and Tours", previousRate: "1.96%", rate: "3.92%" },
      { name: "International Flights", previousRate: "0.66%", rate: "0.98%" },
    ]);
    expect(shop.productRates).toEqual([
      { name: "Hotel", rate: "2.43%" },
      { name: "Disneyland and Universal Studios Tickets", rate: "0.49%" },
      { name: "Participating eSIM (GoHub and Billion Connect)", rate: "9.8%" },
    ]);
    // "Cashback starting from … up to …" spans the box and the list together.
    expect(shop.rateSummary).toEqual({ from: "0.49%", upTo: "9.8%" });
    expect(shop.upsizeEndsOn).toBe("2099-09-30");
  });

  // Owner pick, 2026-09-04 ("A's rows, C's tag"): a boosted row shows the
  // pre-upsize rate crossed out beside the new one, so the old rate travels
  // with the upsized line. It is null when the line has no normal twin.
  it("upsize highlight > given an upsized line with a normal twin > then it carries the pre-upsize rate", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 9.8,
        commissions: undefined,
        product_type: [
          { name: "Hotel", pay_in: "cashback", commission_info: 2.43 },
          {
            name: "Attractions and Tours",
            pay_in: "cashback",
            commission_info: 1.96,
          },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-09-30",
        upsize_product_types: [
          {
            name: "Attractions and Tours",
            pay_in: "cashback",
            commission_info: 3.92,
          },
          { name: "Songkran bundle", pay_in: "cashback", commission_info: 5 },
        ],
      },
      fixtureShop,
    );

    expect(shop.upsizeRates).toEqual([
      { name: "Attractions and Tours", rate: "3.92%", previousRate: "1.96%" },
      { name: "Songkran bundle", rate: "5%", previousRate: null },
    ]);
  });

  it("upsize highlight > given a custom upsize line matching no normal line > then it joins upsizeRates and the normal list is untouched", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 2.8,
        commissions: [{ Commission: "2.8%" }],
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_product_types: [
          { name: "Songkran bundle", pay_in: "cashback", commission_info: "5" },
        ],
      },
      fixtureShop,
    );

    expect(shop.upsizeRates).toEqual([
      { name: "Songkran bundle", previousRate: null, rate: "5%" },
    ]);
    expect(shop.productRates).toEqual([{ name: "Phones", rate: "2.8%" }]);
    expect(shop.cashback).toBe("5%");
    expect(shop.rateSummary).toEqual({ from: "2.8%", upTo: "5%" });
  });

  it("upsize highlight > name matching ignores case and surrounding spaces", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 2.8,
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
          { name: "Tablets", pay_in: "cashback", commission_info: "2" },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_product_types: [
          { name: "  phones ", pay_in: "cashback", commission_info: "3" },
        ],
      },
      fixtureShop,
    );

    expect(shop.upsizeRates).toEqual([
      { name: "phones", previousRate: "2.8%", rate: "3%" },
    ]);
    expect(shop.productRates).toEqual([{ name: "Tablets", rate: "2%" }]);
  });

  // Review finding, 2026-09-04: forcing the per-line list on whenever an upsize
  // is live un-hid the rows an admin had deliberately suppressed with
  // "All product types", and dropped the summary line below the advertised rate.
  it("upsize highlight > given an All-product-types brand > then a per-line upsize never exposes the suppressed rows", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 5,
        commissions: undefined,
        all_product_types: true,
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "5" },
          { name: "Tablets", pay_in: "cashback", commission_info: "2" },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_product_types: [
          { name: "Phones", pay_in: "cashback", commission_info: "9" },
        ],
      },
      fixtureShop,
    );

    // The breakdown stays hidden, so "Tablets 2%" never reaches the member.
    expect(shop.allProductTypes).toBe(true);
    expect(shop.productRates).toEqual([{ name: "Lazada TH", rate: "9%" }]);
    // The promo itself still surfaces — but with no struck-out old rate, which
    // would republish the very per-line rate "All product types" suppresses.
    expect(shop.upsizeRates).toEqual([
      { name: "Phones", previousRate: null, rate: "9%" },
    ]);
    expect(shop.cashback).toBe("9%");
    expect(shop.rateSummary).toEqual({ from: "9%", upTo: "9%" });
  });

  it("upsize highlight > given no end date > then upsizeEndsOn is null while the box still shows", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 2.8,
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: null,
        upsize_product_types: [
          { name: "Phones", pay_in: "cashback", commission_info: "3.5" },
        ],
      },
      fixtureShop,
    );

    expect(shop.upsizeRates).toEqual([
      { name: "Phones", previousRate: "2.8%", rate: "3.5%" },
    ]);
    expect(shop.upsizeEndsOn).toBeNull();
  });

  it("upsize highlight > given upsize lines with no usable rate > then falls back to the base list with no box", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 2.8,
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_product_types: [{ name: "Phones", pay_in: "cashback" }],
      },
      fixtureShop,
    );

    expect(shop.upsizeRates).toEqual([]);
    expect(shop.upsizeEndsOn).toBeNull();
    expect(shop.productRates).toEqual([{ name: "Phones", rate: "2.8%" }]);
    expect(shop.cashback).toBe("2.8%");
  });

  it("#471 > given expired upsize > then shop detail keeps base cashback", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 2.8,
        commissions: [{ Commission: "2.8%" }],
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
        ],
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2020-12-31",
        upsize_product_types: [
          {
            name: "OPPO Find X9",
            pay_in: "cashback",
            commission_info: "3.5",
          },
        ],
      },
      fixtureShop,
    );

    expect(shop.cashback).toBe("2.8%");
    expect(shop.productRates).toEqual([{ name: "Phones", rate: "2.8%" }]);
    // No box outside the window.
    expect(shop.upsizeRates).toEqual([]);
    expect(shop.upsizeEndsOn).toBeNull();
  });

  it("#471 > given active all-product upsize commission > then headline uses special commission", () => {
    const resolved = resolveActiveShopCashback(
      {
        ...liveOffer,
        commission_store: 2.8,
        upsize_all_product_types: true,
        upsize_special_commission: 4.2,
        upsize_start_date: "2020-01-01",
      },
      Date.parse("2026-07-15T12:00:00"),
    );
    expect(resolved.commission_store).toBe(4.2);
    expect(resolved.product_type).toBeUndefined();
  });

  it("#465 > given all_product_types true > then shop detail uses a single headline rate row", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        all_product_types: true,
        commission_store: 2.8,
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
          { name: "Accessories", pay_in: "cashback", commission_info: "1.4" },
        ],
      },
      fixtureShop,
    );

    expect(shop.productRates).toEqual([{ name: "Lazada TH", rate: "2.8%" }]);
    // Single-rate offers flag allProductTypes so the shop detail hides the
    // now-redundant per-type breakdown (summary line + rate rows).
    expect(shop.allProductTypes).toBe(true);
  });

  it("given all_product_types false with per-type rows > then allProductTypes is false (breakdown shown)", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        all_product_types: false,
        commission_store: 2.8,
        product_type: [
          { name: "Phones", pay_in: "cashback", commission_info: "2.8" },
          { name: "Accessories", pay_in: "cashback", commission_info: "1.4" },
        ],
      },
      fixtureShop,
    );

    expect(shop.allProductTypes).toBe(false);
    expect(shop.productRates).toEqual([
      { name: "Phones", rate: "2.8%" },
      { name: "Accessories", rate: "1.4%" },
    ]);
  });

  it("maps competitor_rate_labels from public offer detail and hides a zero Shopback row", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        competitor_rate_labels: [
          {
            platform: "shopback",
            net_rate_percent: 10,
            as_of: "2026-09-01",
            caveat: "in_app_only",
          },
          {
            platform: "magpie",
            net_rate_percent: 0,
            as_of: "2026-09-01",
            caveat: "none",
          },
        ],
      },
      fixtureShop,
    );

    expect(shop.competitorRateLabels).toEqual([
      {
        platform: "shopback",
        net_rate_percent: 10,
        as_of: "2026-09-01",
        caveat: "in_app_only",
      },
    ]);
  });

  it("given no all_product_types flag (legacy) > then allProductTypes is false (breakdown shown)", () => {
    const shop = mapMerchantOfferToShopDetail(liveOffer, fixtureShop);

    expect(shop.allProductTypes).toBe(false);
  });

  it("#471 > given an active all-product upsize > then allProductTypes is true (breakdown hidden)", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        commission_store: 2.8,
        upsize_all_product_types: true,
        upsize_special_commission: 4.2,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
      },
      fixtureShop,
    );

    expect(shop.allProductTypes).toBe(true);
    // One headline rate for everything: nothing to highlight per line.
    expect(shop.upsizeRates).toEqual([]);
    expect(shop.upsizeEndsOn).toBeNull();
  });

  // #955 — admin Max cap must surface on shop detail; fixture prose must not leak.
  it("#955 > given max_cap 500 > then maps maxCap and THB currency", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        max_cap: 500,
        currency: "THB",
      },
      fixtureShop,
    );

    expect(shop.maxCap).toBe(500);
    expect(shop.maxCapCurrency).toBe("THB");
    expect(shop.maxPerTransaction).toBe("");
  });

  it("#2846 > given a non-THB partner currency > then the Max cap shows in USD", () => {
    for (const currency of ["CNY", "MYR", "USD", " usd "]) {
      const shop = mapMerchantOfferToShopDetail(
        { ...liveOffer, max_cap: 100, currency },
        fixtureShop,
      );
      expect(shop.maxCap).toBe(100);
      expect(shop.maxCapCurrency).toBe("USD");
    }
  });

  it("#2846 > given THB or no partner currency > then the Max cap shows in THB", () => {
    for (const currency of [" thb ", "", undefined]) {
      const shop = mapMerchantOfferToShopDetail(
        { ...liveOffer, max_cap: 100, currency },
        fixtureShop,
      );
      expect(shop.maxCapCurrency).toBe("THB");
    }
  });

  it("#955 > given missing / zero / null max_cap > then maxCap is null and fixture prose is cleared", () => {
    for (const max_cap of [undefined, null, 0, -1] as const) {
      const shop = mapMerchantOfferToShopDetail(
        {
          ...liveOffer,
          ...(max_cap === undefined ? {} : { max_cap }),
        },
        fixtureShop,
      );
      expect(shop.maxCap).toBeNull();
      expect(shop.maxPerTransaction).toBe("");
      expect(shop.maxPerTransaction).not.toBe(
        "Cashback maximum up to 50 THB per transaction.",
      );
    }
  });

  it("#955 > given active upsize with upsize_max_cap > then prefers the upsize cap", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        max_cap: 500,
        upsize_max_cap: 800,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_special_commission: 4.2,
      },
      fixtureShop,
    );

    expect(shop.maxCap).toBe(800);
  });

  it("#955 > given active upsize without upsize_max_cap > then falls back to base max_cap", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...liveOffer,
        max_cap: 500,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_special_commission: 4.2,
      },
      fixtureShop,
    );

    expect(shop.maxCap).toBe(500);
  });

  it("#955 > resolveActiveShopMaxCap > given expired upsize > then uses base max_cap", () => {
    expect(
      resolveActiveShopMaxCap(
        {
          ...liveOffer,
          max_cap: 500,
          upsize_max_cap: 800,
          upsize_start_date: "2020-01-01",
          upsize_end_date: "2020-12-31",
        },
        Date.parse("2026-07-15T12:00:00"),
      ),
    ).toBe(500);
  });
});

// #3129 — founder decision (2026-10-03), option A: fixed-amount rows show as
// plain amounts in the existing rate list; the headline is the highest % row
// if any, otherwise the highest amount.
describe("fixed-amount product-type rows (#3129)", () => {
  const cashRow = (
    name: string,
    amount: unknown,
    currency: unknown = "USD",
  ) => ({
    name,
    pay_in: "cash",
    commission_info: "",
    minimum: "",
    amount,
    currency,
  });
  // Express VPN 4819 after the slice-0 admin fix.
  const expressVpn = {
    ...liveOffer,
    offer_name: "Express VPN",
    currency: "USD",
    all_product_types: false,
    commission_store: 0,
    commissions: [
      { Commission: "USD 9.10" },
      { Commission: "USD 25.20" },
      { Commission: "21%" },
    ],
    product_type: [
      cashRow("1-month plan", 6.37),
      cashRow("6-month plan", 17.64),
      cashRow("12-month plan", 17.64),
    ],
  };

  it("mapProductTypeRows > keeps fixed-amount rows in admin order as plain amounts", () => {
    expect(
      mapProductTypeRows([
        { name: "Team plans", pay_in: "cashback", commission_info: "14.7" },
        cashRow("1-month plan", 6.37),
        cashRow("6-month plan", 17.64),
      ]),
    ).toEqual([
      { name: "Team plans", rate: "14.7%" },
      { name: "1-month plan", rate: "USD 6.37" },
      { name: "6-month plan", rate: "USD 17.64" },
    ]);
  });

  it("mapProductTypeRows > #3106 > cuts amounts to 2 decimals, never rounds up", () => {
    expect(mapProductTypeRows([cashRow("1-month plan", 9.109)])).toEqual([
      { name: "1-month plan", rate: "USD 9.10" },
    ]);
  });

  it("mapProductTypeRows > skips a fixed-amount row without an amount or currency", () => {
    expect(
      mapProductTypeRows([
        cashRow("No amount", null),
        cashRow("Zero", 0),
        cashRow("No currency", 6.37, ""),
      ]),
    ).toEqual([]);
  });

  // #2846 rule: money shows in THB or USD, never in a partner currency.
  it("mapProductTypeRows > shows THB or USD amounts and hides any other currency", () => {
    expect(
      mapProductTypeRows([
        cashRow("Hotel voucher", 1500, "THB"),
        cashRow("Flight", 150000, "VND"),
        cashRow("Bag", 25, "MYR"),
      ]),
    ).toEqual([{ name: "Hotel voucher", rate: "THB 1,500" }]);
  });

  it("mapProductTypeRows > hides a text rate that is neither a percent nor an amount", () => {
    expect(
      mapProductTypeRows([
        {
          name: "Partner text",
          pay_in: "cashback",
          commission_info: "USD 9.10",
        },
        { name: "Real rate", pay_in: "cashback", commission_info: "2.5" },
      ]),
    ).toEqual([{ name: "Real rate", rate: "2.5%" }]);
  });

  it("given fixed-amount-only rows > then the list shows amounts and the headline is the highest amount", () => {
    const shop = mapMerchantOfferToShopDetail(expressVpn, fixtureShop);

    expect(shop.cashback).toBe("USD 17.64");
    expect(shop.productRates).toEqual([
      { name: "1-month plan", rate: "USD 6.37" },
      { name: "6-month plan", rate: "USD 17.64" },
      { name: "12-month plan", rate: "USD 17.64" },
    ]);
    expect(shop.allProductTypes).toBe(false);
    // No % row means no % range: the "no range" sentinel the screens hide.
    expect(shop.rateSummary).toEqual({ from: "0%", upTo: "0%" });
    expect(JSON.stringify(shop.productRates)).not.toMatch(/USD [\d.]+%/);
  });

  it("given Team % rows plus fixed amounts > then the % row heads and the range uses only % rows", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...expressVpn,
        product_type: [
          { name: "Team plans", pay_in: "cashback", commission_info: "14.7" },
          ...expressVpn.product_type,
        ],
      },
      fixtureShop,
    );

    expect(shop.cashback).toBe("14.7%");
    expect(shop.productRates).toEqual([
      { name: "Team plans", rate: "14.7%" },
      { name: "1-month plan", rate: "USD 6.37" },
      { name: "6-month plan", rate: "USD 17.64" },
      { name: "12-month plan", rate: "USD 17.64" },
    ]);
    expect(shop.rateSummary).toEqual({ from: "14.7%", upTo: "14.7%" });
  });

  it("upsize highlight > given a fixed-amount upsize on a fixed-amount shop > then the hero is the highest amount, never '—'", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...expressVpn,
        upsize_all_product_types: false,
        upsize_start_date: "2020-01-01",
        upsize_end_date: "2099-12-31",
        upsize_product_types: [cashRow("1-month plan", 8)],
      },
      fixtureShop,
    );

    expect(shop.upsizeRates).toEqual([
      { name: "1-month plan", previousRate: "USD 6.37", rate: "USD 8" },
    ]);
    expect(shop.productRates).toEqual([
      { name: "6-month plan", rate: "USD 17.64" },
      { name: "12-month plan", rate: "USD 17.64" },
    ]);
    expect(shop.cashback).toBe("USD 17.64");
  });

  // #3129 — founder decision (2026-10-21): the partner's rate never heads.
  // With commission_store 0 the member's 14.7% Team row is the headline, not
  // the partner's commissions[0] percent (which used to win here).
  it("given commission_store 0, partner '21%' first and a 14.7% Team row > then the member's 14.7% is the headline", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        ...expressVpn,
        commissions: [{ Commission: "21%" }, { Commission: "USD 9.10" }],
        product_type: [
          { name: "Team plans", pay_in: "cashback", commission_info: "14.7" },
          ...expressVpn.product_type,
        ],
      },
      fixtureShop,
    );

    expect(shop.cashback).toBe("14.7%");
    expect(JSON.stringify(shop)).not.toContain("21%");
  });

  // #3129 review — shaped like the Lotus's TH (4760) product_type rows: 14 % rows,
  // 8 of them feed range text missing the trailing "%" ("0.49% - 2.45"). Names
  // and figures are illustrative. Every row stays in the list, as on main.
  it("mapProductTypeRows > given Lotus's-shaped feed range rows > keeps all 14 rows with a trailing %", () => {
    const pct = (name: string, commission_info: string) => ({
      name,
      pay_in: "cashback",
      commission_info,
      minimum: "",
    });
    const viaMinimum = (name: string, minimum: string) => ({
      name,
      pay_in: "cashback",
      commission_info: "",
      minimum,
    });
    const lotusShaped = [
      pct("Fresh food", "0.49% - 2.45"),
      pct("Dry food", "0.98% - 1.47"),
      pct("Beverages", "0.49% - 2.45"),
      pct("Household", "0.98% - 1.47"),
      pct("Health & beauty", "0.49% – 2.45"),
      pct("Mom & baby", "0.98% - 1.47"),
      viaMinimum("Pet care", "0.49% - 2.45"),
      viaMinimum("Home appliances", "0.98% - 1.47"),
      pct("Electronics", "0.49"),
      pct("Mobile & gadgets", "0.98"),
      pct("Fashion", "2.45%"),
      pct("Stationery", "1.47"),
      pct("Home & living", "1.96"),
      pct("Sports & outdoor", "2.94"),
    ];

    expect(mapProductTypeRows(lotusShaped)).toEqual([
      { name: "Fresh food", rate: "0.49% - 2.45%" },
      { name: "Dry food", rate: "0.98% - 1.47%" },
      { name: "Beverages", rate: "0.49% - 2.45%" },
      { name: "Household", rate: "0.98% - 1.47%" },
      { name: "Health & beauty", rate: "0.49% – 2.45%" },
      { name: "Mom & baby", rate: "0.98% - 1.47%" },
      { name: "Pet care", rate: "0.49% - 2.45%" },
      { name: "Home appliances", rate: "0.98% - 1.47%" },
      { name: "Electronics", rate: "0.49%" },
      { name: "Mobile & gadgets", rate: "0.98%" },
      { name: "Fashion", rate: "2.45%" },
      { name: "Stationery", rate: "1.47%" },
      { name: "Home & living", rate: "1.96%" },
      { name: "Sports & outdoor", rate: "2.94%" },
    ]);
  });
});
