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

  it("given a fresh https desktop upload and a stale distinct circle > then serves the new upload", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "https://cdn.example/new-square.png",
        logo_circle: "1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt",
        logo: "https://cdn.example/legacy.png",
      }),
    ).toBe("https://cdn.example/new-square.png");
  });

  // Parity with apps/api/src/offer/offer-logo.util.spec.ts — the banner-duplicate
  // guard must survive a query-string drift, or a wide banner lands in a circle.
  // A bare Drive id on desktop is what lets execution reach that guard.
  it("given Drive desktop and a circle that is the banner with a cache-busting query > then skips the circle", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle: "https://cdn.example/wide.png?v=2",
        banner: "https://cdn.example/wide.png",
      }),
    ).toBe("1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu");
  });

  it("given Drive desktop and a circle on a different path than the banner > then prefers the circle", () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
        logo_circle: "https://cdn.example/circle.png?v=2",
        banner: "https://cdn.example/wide.png",
      }),
    ).toBe("https://cdn.example/circle.png?v=2");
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

  /**
   * `logo_circle` is the shop "Brand cover" slot, so this resolver falls back to it.
   * The card resolver therefore must NOT also return it while a square upload exists —
   * otherwise the shop page paints one wide image as both the hero and the circular
   * brand logo. Guards the two resolvers against converging on the same ref.
   */
  it("given a cover-only row with a square upload > then the hero and the card logo differ", () => {
    const offer = {
      logo_desktop: "https://cdn.example/klook-square.webp",
      logo_mobile: "https://cdn.example/klook-square.webp",
      logo_circle: "https://cdn.example/klook-cover-1200x410.webp",
      banner: "",
      banner_mobile: "",
    };

    expect(resolveShopPageBannerUri(offer)).toBe(
      "https://cdn.example/klook-cover-1200x410.webp",
    );
    expect(resolvePublicOfferLogo(offer)).toBe(
      "https://cdn.example/klook-square.webp",
    );
    expect(resolvePublicOfferLogo(offer)).not.toBe(
      resolveShopPageBannerUri(offer),
    );
  });
});
