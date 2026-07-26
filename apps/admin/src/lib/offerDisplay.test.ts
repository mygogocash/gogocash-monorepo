import { describe, expect, it } from "vitest";
import {
  brandSearchOptionLabel,
  formatOfferCountries,
  getOfferDisplayName,
  resolveAdminOfferLogoPath,
  resolveAdminPartnerFeedLogoPath,
  resolveAdminSquareLogoUploadPath,
} from "./offerDisplay";

describe("offerDisplay", () => {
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
});
