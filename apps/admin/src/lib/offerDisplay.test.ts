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

  it("resolveAdminOfferLogoPath > prefers distinct logo_circle over wide desktop", () => {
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
