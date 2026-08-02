import { describe, expect, it } from "vitest";

import {
  resolvePublicOfferLogo,
  resolveShopPageBannerUri,
} from "@mobile/api/offerLogo";

describe("offerLogo > resolvePublicOfferLogo", () => {
  it("given https logo_desktop > then prefers it over legacy logo", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "https://cdn.example/desktop.png",
        logo: "https://cdn.example/legacy.png",
      }),
    ).toBe("https://cdn.example/desktop.png");
  });

  it("given https desktop square upload + distinct circle > then prefers the desktop square logo for cards", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "https://cdn.example/square.png",
        logo_circle: "https://cdn.example/circle.png",
        logo: "https://cdn.example/legacy.png",
      }),
    ).toBe("https://cdn.example/square.png");
  });

  it("given distinct Drive thumbnail ids on the same path > then preserves the square circle", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle:
          "https://drive.google.com/thumbnail?id=square-file-id&sz=w640",
        banner: "https://drive.google.com/thumbnail?id=wide-file-id&sz=w1200",
      }),
    ).toBe("https://drive.google.com/thumbnail?id=square-file-id&sz=w640");
  });

  it("given the same Drive thumbnail id with different resize hints > then treats it as a duplicate", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle:
          "https://drive.google.com/thumbnail?id=wide-file-id&sz=w640",
        banner: "https://drive.google.com/thumbnail?id=wide-file-id&sz=w1200",
      }),
    ).toBe("1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu");
  });

  it("given only logo_circle and logo > then uses circle before legacy", () => {
    expect(
      resolvePublicOfferLogo({
        logo_circle: "https://cdn.example/circle.png",
        logo: "https://cdn.example/legacy.png",
      }),
    ).toBe("https://cdn.example/circle.png");
  });

  it("given legacy Drive desktop + square circle > then prefers circle for cards", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle: "1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt",
        banner: "1kt8YWX3F7lWXfNcdfFK4SeCqygFoikc_",
      }),
    ).toBe("1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt");
  });

  it("given logo_circle mirrored from banner > then skips circle for card logo", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "https://cdn.example/square.png",
        logo_circle: "https://cdn.example/wide.png",
        banner: "https://cdn.example/wide.png",
      }),
    ).toBe("https://cdn.example/square.png");
  });

  it("given desktop and mobile mirrored from the cover > then falls back to a distinct legacy logo", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "https://media.gogocash.co/brand-banners/wide.webp",
        logo_mobile:
          "https://media.gogocash.co/brand-banners/wide.webp?width=512",
        logo_circle: "https://media.gogocash.co/brand-banners/wide.webp",
        logo: "https://media.gogocash.co/brands/square.webp",
        banner: "https://media.gogocash.co/brand-banners/wide.webp",
      }),
    ).toBe("https://media.gogocash.co/brands/square.webp");
  });

  it("given every logo alias mirrored from the cover > then returns no card logo", () => {
    const cover = "https://media.gogocash.co/brand-banners/wide.webp";
    expect(
      resolvePublicOfferLogo({
        logo_desktop: cover,
        logo_mobile: cover,
        logo_circle: cover,
        logo: cover,
        banner: cover,
      }),
    ).toBeUndefined();
  });
});

describe("offerLogo > resolveShopPageBannerUri", () => {
  it("given banner and logo_circle > then prefers banner", () => {
    expect(
      resolveShopPageBannerUri({
        banner: "https://cdn.example/banner.png",
        logo_circle: "https://cdn.example/cover.png",
      }),
    ).toBe("https://cdn.example/banner.png");
  });

  it("given no banner > then falls back to logo_circle brand cover", () => {
    expect(
      resolveShopPageBannerUri({
        banner: "",
        logo_circle: "https://cdn.example/cover.png",
      }),
    ).toBe("https://cdn.example/cover.png");
  });
});
