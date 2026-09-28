import { describe, expect, it } from "vitest";
import {
  brandSearchOptionLabel,
  formatOfferCountries,
  conversionDisplayName,
  getOfferDisplayName,
  offerNeedsReviewedMerchantDomains,
  offerNeedsSquareLogo,
  resolveAdminOfferLogoPath,
  resolveAdminPartnerFeedLogoPath,
  resolveAdminSquareLogoUploadPath,
} from "./offerDisplay";

describe("offerDisplay", () => {
  it("uses the network name for drafts and preserves the editorial name when set", () => {
    const draft = {
      _id: "draft",
      offer_name: "",
      countries: "TH",
      partner_display_name: "Big C (TH)",
    };
    expect(getOfferDisplayName(draft)).toBe("Big C (TH)");
    expect(getOfferDisplayName({ ...draft, offer_name_display: "Big C" })).toBe(
      "Big C",
    );
    expect(
      getOfferDisplayName(
        { ...draft, partner_display_name: "", offer_name_display: "  " },
        "",
      ),
    ).toBe("");
  });
  it("formatOfferCountries > given comma codes > joins trimmed values", () => {
    expect(formatOfferCountries("TH, US")).toBe("TH, US");
  });

  it("formatOfferCountries > given empty > returns em dash", () => {
    expect(formatOfferCountries("")).toBe("—");
  });

  it("getOfferDisplayName > prefers offer_name_display", () => {
    expect(
      getOfferDisplayName({
        _id: "o1",
        offer_name: "Internal",
        offer_name_display: "Banana IT (TH)",
      }),
    ).toBe("Banana IT (TH)");
  });

  it("brandSearchOptionLabel > appends unique offer suffix", () => {
    expect(
      brandSearchOptionLabel({
        _id: "o5",
        offer_name: "Banana IT TH - CPS #5",
        offer_name_display: "Banana IT (TH)",
        countries: "TH",
      }),
    ).toBe("Banana IT (TH) · TH · #5");
  });

  it("resolveAdminOfferLogoPath > prefers distinct logo_circle over a legacy bare-Drive desktop", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle: "1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt",
        banner: "1kt8YWX3F7lWXfNcdfFK4SeCqygFoikc_",
        logo: "https://cdn.example/legacy.png",
      }),
    ).toBe("1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt");
  });

  it("resolveAdminOfferLogoPath > given banner-mirrored circle > then uses https desktop square", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "https://cdn.example/square.png",
        logo_circle: "https://cdn.example/wide.png",
        banner: "https://cdn.example/wide.png",
        logo: "https://cdn.example/legacy.png",
      }),
    ).toBe("https://cdn.example/square.png");
  });

  it("resolveAdminPartnerFeedLogoPath > prefers Involve https logo for brand reference", () => {
    expect(
      resolveAdminPartnerFeedLogoPath({
        logo: "https://img.involve.asia/ia_logo/shopee.png",
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle: "1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt",
      }),
    ).toBe("https://img.involve.asia/ia_logo/shopee.png");
  });

  it("resolveAdminSquareLogoUploadPath > prefers logo_desktop upload slot including Drive ids", () => {
    expect(
      resolveAdminSquareLogoUploadPath({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle: "1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt",
        banner: "1kt8YWX3F7lWXfNcdfFK4SeCqygFoikc_",
      }),
    ).toBe("1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu");
  });
});

/**
 * Admin is the pre-promote QA surface: an operator eyeballs the offers table and
 * has to see the SAME brand logo the customer app will render. Any divergence
 * from the canonical resolvers makes that check worthless, so these cases assert
 * canonical behaviour, not admin's historical behaviour.
 *
 * Canonical implementations (keep in sync):
 *  - apps/api/src/offer/offer-logo.util.ts  → resolvePublicOfferLogo
 *  - apps/app/src/api/offerLogo.ts          → resolvePublicOfferLogo
 */
describe("resolveAdminOfferLogoPath > parity with canonical resolvePublicOfferLogo", () => {
  it("given https square logo_desktop and a distinct logo_circle > then desktop wins", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "https://media.gogocash.co/brand/square.png",
        logo_circle: "https://media.gogocash.co/brand/legacy-circle.png",
        banner: "https://media.gogocash.co/brand/wide.png",
        logo: "https://img.involve.asia/ia_logo/shopee.png",
      }),
    ).toBe("https://media.gogocash.co/brand/square.png");
  });

  it("given https logo_mobile and a distinct logo_circle > then mobile wins", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_mobile: "https://media.gogocash.co/brand/square-mobile.png",
        logo_circle: "https://media.gogocash.co/brand/legacy-circle.png",
        logo: "https://img.involve.asia/ia_logo/shopee.png",
      }),
    ).toBe("https://media.gogocash.co/brand/square-mobile.png");
  });

  it("given a circle that drifted from the banner by a query string > then it is rejected as a banner copy", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_circle: "https://media.gogocash.co/brand/wide.png?v=2",
        banner: "https://media.gogocash.co/brand/wide.png",
        logo: "https://img.involve.asia/ia_logo/shopee.png",
      }),
    ).toBe("https://img.involve.asia/ia_logo/shopee.png");
  });

  it("given a circle that drifted from banner_mobile by a query string > then it is rejected as a banner copy", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_circle: "https://media.gogocash.co/brand/wide.png?sig=abc123",
        banner_mobile: "https://media.gogocash.co/brand/wide.png",
        logo: "https://img.involve.asia/ia_logo/shopee.png",
      }),
    ).toBe("https://img.involve.asia/ia_logo/shopee.png");
  });

  it("given a circle differing from the banner only by host case and trailing slash > then it is rejected", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_circle: "https://MEDIA.gogocash.co/brand/wide.png/",
        banner: "https://media.gogocash.co/brand/wide.png",
        logo: "https://img.involve.asia/ia_logo/shopee.png",
      }),
    ).toBe("https://img.involve.asia/ia_logo/shopee.png");
  });

  it("given a bare Drive id on desktop and a query-drifted banner circle > then the Drive desktop is the fallback", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle: "https://media.gogocash.co/brand/wide.png?v=2",
        banner: "https://media.gogocash.co/brand/wide.png",
      }),
    ).toBe("1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu");
  });

  it("given two Drive uc refs with different ids > then they are not treated as duplicates", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_circle:
          "https://drive.google.com/uc?id=1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt",
        banner:
          "https://drive.google.com/uc?id=1kt8YWX3F7lWXfNcdfFK4SeCqygFoikc_",
      }),
    ).toBe("https://drive.google.com/uc?id=1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt");
  });

  it("given a bare Drive id on desktop and a distinct circle > then the circle wins", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle: "https://media.gogocash.co/brand/circle.png",
      }),
    ).toBe("https://media.gogocash.co/brand/circle.png");
  });

  it("given a bare Drive id on desktop and no circle > then the Drive desktop is the fallback", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
      }),
    ).toBe("1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu");
  });

  it("given only whitespace refs > then returns an empty string", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "   ",
        logo_mobile: "\t",
        logo_circle: "\n ",
        logo: "  ",
        banner: " ",
        banner_mobile: "",
      }),
    ).toBe("");
  });

  it("given a whitespace desktop and an https circle > then the circle wins", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "   ",
        logo_circle: "https://media.gogocash.co/brand/circle.png",
      }),
    ).toBe("https://media.gogocash.co/brand/circle.png");
  });

  it("given a null offer > then returns an empty string", () => {
    expect(resolveAdminOfferLogoPath(null)).toBe("");
    expect(resolveAdminOfferLogoPath(undefined)).toBe("");
  });

  it("given every ref mirrors the banner > then returns an empty string", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_circle: "https://media.gogocash.co/brand/wide.png?v=1",
        logo: "https://media.gogocash.co/brand/wide.png?v=2",
        banner: "https://media.gogocash.co/brand/wide.png",
      }),
    ).toBe("");
  });

  it("given desktop and mobile mirror the cover > then falls back to a distinct square legacy logo", () => {
    expect(
      resolveAdminOfferLogoPath({
        logo_desktop: "https://media.gogocash.co/brand-banners/wide.webp",
        logo_mobile:
          "https://media.gogocash.co/brand-banners/wide.webp?width=512",
        logo_circle: "https://media.gogocash.co/brand-banners/wide.webp",
        logo: "https://media.gogocash.co/brands/square.webp",
        banner: "https://media.gogocash.co/brand-banners/wide.webp",
      }),
    ).toBe("https://media.gogocash.co/brands/square.webp");
  });
});

describe("offerNeedsSquareLogo", () => {
  /*
   * The condition that silently ships the affiliate network's stock art to the
   * customer's brand card. Steps 1 and 2 of the resolver look for a real
   * (non-Drive) square upload on logo_desktop / logo_mobile; when neither is
   * there the card falls past them and lands on whatever legacy art the feed
   * supplied — usually a non-square lockup that letterboxes in a 1:1 tile.
   */
  it("flags an offer with no square upload at all", () => {
    expect(
      offerNeedsSquareLogo({ logo: "https://img.involve.asia/x.png" }),
    ).toBe(true);
  });

  it("does not flag an offer whose desktop square upload will win", () => {
    expect(
      offerNeedsSquareLogo({
        logo_desktop: "https://media.gogocash.co/brands/1-logo.png",
        logo: "https://img.involve.asia/x.png",
      }),
    ).toBe(false);
  });

  it("does not flag an offer carrying only the mobile square upload", () => {
    expect(
      offerNeedsSquareLogo({
        logo_mobile: "https://media.gogocash.co/brands/1-logo.png",
      }),
    ).toBe(false);
  });

  // A bare Drive id is legacy Involve media, not an admin upload — the
  // resolver skips it at steps 1-2, so it must not silence the badge.
  it("still flags an offer whose only desktop value is a bare Drive id", () => {
    expect(
      offerNeedsSquareLogo({
        logo_desktop: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      }),
    ).toBe(true);
  });

  it("flags a banner-only offer, which is the production case", () => {
    expect(
      offerNeedsSquareLogo({
        banner: "https://media.gogocash.co/brand-banners/1.png",
        banner_mobile: "https://media.gogocash.co/brand-banners/1.png",
        logo_circle: "https://media.gogocash.co/brand-banners/1.png",
        logo: "https://img.involve.asia/ia_logo/4243.png",
      }),
    ).toBe(true);
  });

  it("flags desktop and mobile fields when both are aliases of the cover", () => {
    const cover = "https://media.gogocash.co/brand-banners/1.png";
    expect(
      offerNeedsSquareLogo({
        logo_desktop: cover,
        logo_mobile: `${cover}?width=512`,
        banner: cover,
      }),
    ).toBe(true);
  });

  it("treats a missing offer as nothing to flag", () => {
    expect(offerNeedsSquareLogo(null)).toBe(false);
  });

  /*
   * #1835. This predicate is one half of a pair — the other half is
   * UNREVIEWED_MERCHANT_DOMAINS_EXPR in the API's dashboard aggregation. The
   * per-row pill and the dashboard total must never disagree about which
   * offers they mean, so the cases below are written as the shared
   * definition rather than as this function's implementation details.
   *
   * The scalar and the whitespace rows are not hypothetical: admin rows come
   * from `.lean()` reads that do no schema casting, so the declared string[]
   * is a promise the database does not keep.
   */
  describe("offerNeedsReviewedMerchantDomains", () => {
    it.each([
      ["the field is absent", {}, true],
      ["the array is empty", { merchant_domains: [] }, true],
      ["every entry is blank", { merchant_domains: ["", "   "] }, true],
      ["a raw write left a scalar", { merchant_domains: "shopee.co.th" }, true],
      ["a raw write left null", { merchant_domains: null }, true],
      [
        "one real host is present",
        { merchant_domains: ["shopee.co.th"] },
        false,
      ],
      [
        "a real host sits beside a blank",
        { merchant_domains: ["", "shopee.co.th"] },
        false,
      ],
    ])("given %s > returns %s", (_label, offer, expected) => {
      expect(offerNeedsReviewedMerchantDomains(offer)).toBe(expected);
    });

    /*
     * A malformed-but-present hostname is NOT this flag's business. The mint
     * already reports it through the `discarded` warn, with a different fix.
     * Re-implementing the backend's character-class check here would drift
     * from it the first time either side changed.
     */
    it("does not flag a present but malformed hostname", () => {
      expect(
        offerNeedsReviewedMerchantDomains({
          merchant_domains: ["not a hostname!!"],
        }),
      ).toBe(false);
    });

    it("treats a missing offer as nothing to flag", () => {
      expect(offerNeedsReviewedMerchantDomains(null)).toBe(false);
      expect(offerNeedsReviewedMerchantDomains(undefined)).toBe(false);
    });
  });
});

describe("conversionDisplayName", () => {
  /*
   * GoGoCash mints two conversions of its own — a quest prize and a referral
   * bonus. They are real approved rows so the wallet pays them, but they belong
   * to no shop: `merchant_id` is 0, no offer joins, and `offer_name` carries a
   * reserved sentinel. Rendered raw, an admin list shows
   * "referral_bonus_conversion" where a brand name belongs.
   */

  it("names a referral bonus", () => {
    expect(
      conversionDisplayName({ offer_name: "referral_bonus_conversion" }),
    ).toBe("Referral bonus");
  });

  it("names a quest prize", () => {
    expect(
      conversionDisplayName({ offer_name: "reward_conversion_quest" }),
    ).toBe("GoGoQuest prize");
  });

  it("names a quest prize that predates the reserved name", () => {
    expect(
      conversionDisplayName({ offer_name: "", quest_synthetic_reward: true }),
    ).toBe("GoGoQuest prize");
  });

  it("leaves a real shop's name exactly as it is", () => {
    expect(conversionDisplayName({ offer_name: "Nike" })).toBe("Nike");
  });

  it("still prefers the admin catalogue name for a real shop", () => {
    expect(
      conversionDisplayName({
        offer_name: "nike-th-cps",
        offer_name_display: "Nike Thailand",
      }),
    ).toBe("Nike Thailand");
  });

  it("falls back to an em dash rather than an empty cell", () => {
    expect(conversionDisplayName({ offer_name: "" })).toBe("—");
    expect(conversionDisplayName(null)).toBe("—");
  });
});
