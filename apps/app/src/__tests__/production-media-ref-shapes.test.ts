import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import {
  type OfferLogoFields,
  resolvePublicOfferLogo,
  resolveShopPageBannerUri,
} from "@mobile/api/offerLogo";
import {
  BRAND_LOGO_IMAGE_WIDTH,
  SHOP_BANNER_IMAGE_WIDTH,
} from "@mobile/api/optimizedImageUrl";

// These fixtures pin production ref *shapes* on media.gogocash.co. Opt out of
// the emergency r2.dev host rewrite so the assertions stay about field priority.
beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_MEDIA_R2_DEV_FALLBACK", "0");
});

/**
 * Production-shaped media refs, pinned offline.
 *
 * WHY THIS FILE EXISTS — a live audit of both catalogs found the two
 * environments do not carry the same ref shapes:
 *
 *   production (api.gogocash.co, 218 offers)
 *     115 bare-drive-id logos, 116 bare-drive-id covers, 100 img.involve.asia,
 *     3 media-staging.gogocash.co, and 99 offers with NO cover field at all.
 *   preview (api-preview.gogocash.co, 208 offers)
 *     188 img.involve.asia, 19 media-staging.gogocash.co, and ZERO bare drive ids.
 *
 * So the bare-Drive-id branch of resolveRemoteImageUri is ridden by ~53% of
 * production brands and by 0% of preview brands: a regression there renders half
 * the production catalog as initials tiles while preview stays perfectly clean.
 * Dataset-driven checks cannot catch that, because the dataset is the variable.
 *
 * These fixtures are therefore inline and offline — no network, no environment —
 * so the production code path stays covered no matter what any live catalog
 * happens to contain on a given day. The bare drive ids below are real ids
 * observed in the production catalog (public brand-logo files, not secrets).
 */

// Explicit so the chain never depends on ambient EXPO_PUBLIC_API_URL.
const API_BASE_URL = "https://api.gogocash.co";

type MediaRefShape =
  | "bare-drive-id"
  | "img.involve.asia"
  | "gogocash-media"
  | "none";

type CatalogRow = {
  name: string;
  offer: OfferLogoFields;
  /** Shape of the ref the LOGO surface ends up resolving. */
  logoShape: MediaRefShape;
  expectedLogo: string;
  /** `undefined` models the 99 production offers with no cover field at all. */
  expectedBanner: string | undefined;
};

const ROWS: CatalogRow[] = [
  {
    name: "bare Drive id on both logo and cover (the production majority shape)",
    offer: {
      logo_desktop: "12EGxE4BoGdsrwzToHf4LyCDO91ORqhyc",
      banner: "1wetAtRDvutgrZtYmvIsWYUXzcaGxXoUE",
    },
    logoShape: "bare-drive-id",
    expectedLogo:
      "https://drive.google.com/thumbnail?id=12EGxE4BoGdsrwzToHf4LyCDO91ORqhyc&sz=w320",
    expectedBanner:
      "https://drive.google.com/thumbnail?id=1wetAtRDvutgrZtYmvIsWYUXzcaGxXoUE&sz=w1920",
  },
  {
    name: "bare Drive id logo with NO cover field at all (99/218 production offers)",
    offer: { logo_desktop: "1bG8bWVY7PIixq2jvxaZBjG7PUmePbf3a" },
    logoShape: "bare-drive-id",
    expectedLogo:
      "https://drive.google.com/thumbnail?id=1bG8bWVY7PIixq2jvxaZBjG7PUmePbf3a&sz=w320",
    expectedBanner: undefined,
  },
  {
    name: "bare Drive id carrying `_` and `-` on the legacy circle field",
    offer: { logo_circle: "1dWtIcyyK6bMJw_Gyv5b_vuT8hv1-1ix5" },
    logoShape: "bare-drive-id",
    expectedLogo:
      "https://drive.google.com/thumbnail?id=1dWtIcyyK6bMJw_Gyv5b_vuT8hv1-1ix5&sz=w320",
    // `logo_circle` doubles as the admin "Brand cover", so with no dedicated
    // banner the shop hero legitimately reuses it — at the hero width, not the
    // logo width. Pinning that keeps the dual-surface widths honest.
    expectedBanner:
      "https://drive.google.com/thumbnail?id=1dWtIcyyK6bMJw_Gyv5b_vuT8hv1-1ix5&sz=w1920",
  },
  {
    name: "legacy img.involve.asia logo, no cover",
    offer: { logo: "https://img.involve.asia/ia_logo/803_unjtmslX.png" },
    logoShape: "img.involve.asia",
    expectedLogo: "https://img.involve.asia/ia_logo/803_unjtmslX.png",
    expectedBanner: undefined,
  },
  {
    name: "media-staging.gogocash.co R2 upload on logo and cover",
    offer: {
      logo_desktop: "https://media-staging.gogocash.co/brands/lazada-square.png",
      banner: "https://media-staging.gogocash.co/brands/lazada-cover.png",
    },
    logoShape: "gogocash-media",
    // CF Image Resizing is opt-in; default serves raw R2 URLs (2026-07-27 hang fix).
    expectedLogo: "https://media-staging.gogocash.co/brands/lazada-square.png",
    expectedBanner: "https://media-staging.gogocash.co/brands/lazada-cover.png",
  },
  {
    name: "media.gogocash.co R2 upload (the production bucket host)",
    offer: {
      logo_desktop: "https://media.gogocash.co/brands/shopee-square.png",
      banner: "https://media.gogocash.co/brands/shopee-cover.png",
    },
    logoShape: "gogocash-media",
    expectedLogo: "https://media.gogocash.co/brands/shopee-square.png",
    expectedBanner: "https://media.gogocash.co/brands/shopee-cover.png",
  },
  {
    name: "no logo and no cover at all (initials tile is the correct outcome)",
    offer: {},
    logoShape: "none",
    expectedLogo: "",
    expectedBanner: undefined,
  },
];

/** The real brand-card chain: pick a ref, resolve it, optimize it. */
function resolveBrandLogoUri(offer: OfferLogoFields): string | undefined {
  return resolveOfferMediaUrl(resolvePublicOfferLogo(offer), API_BASE_URL, {
    width: BRAND_LOGO_IMAGE_WIDTH,
  });
}

/** The real shop-hero chain, which requests a different width from the same hosts. */
function resolveShopBannerUri(offer: OfferLogoFields): string | undefined {
  return resolveOfferMediaUrl(resolveShopPageBannerUri(offer), API_BASE_URL, {
    width: SHOP_BANNER_IMAGE_WIDTH,
  });
}

describe("production media ref shapes > brand logo surface", () => {
  it.each(ROWS)("$name", ({ offer, expectedLogo }) => {
    expect(resolveBrandLogoUri(offer) ?? "").toBe(expectedLogo);
  });

  it("every row that carries a ref resolves to a fetchable URI, never undefined", () => {
    // undefined here is what makes a brand card fall back to initials. For any
    // row with media on it, that fallback is a bug, not a design choice.
    for (const row of ROWS) {
      if (row.logoShape === "none") continue;
      const uri = resolveBrandLogoUri(row.offer);
      expect(uri, row.name).toBeTypeOf("string");
      expect(uri, row.name).toMatch(/^https:\/\//);
    }
  });
});

describe("production media ref shapes > shop hero surface", () => {
  it.each(ROWS)("$name", ({ offer, expectedBanner }) => {
    expect(resolveShopBannerUri(offer)).toBe(expectedBanner);
  });
});

describe("production media ref shapes > per-host transform policy", () => {
  it("given a bare Drive id > then both surfaces hit thumbnail with their OWN width", () => {
    // One id, two surfaces: the width is what proves the surface constant is
    // threaded through rather than a default being silently applied to both.
    const offer: OfferLogoFields = {
      logo_desktop: "12EGxE4BoGdsrwzToHf4LyCDO91ORqhyc",
      banner: "1wetAtRDvutgrZtYmvIsWYUXzcaGxXoUE",
    };

    expect(resolveBrandLogoUri(offer)).toBe(
      `https://drive.google.com/thumbnail?id=12EGxE4BoGdsrwzToHf4LyCDO91ORqhyc&sz=w${BRAND_LOGO_IMAGE_WIDTH}`,
    );
    expect(resolveShopBannerUri(offer)).toBe(
      `https://drive.google.com/thumbnail?id=1wetAtRDvutgrZtYmvIsWYUXzcaGxXoUE&sz=w${SHOP_BANNER_IMAGE_WIDTH}`,
    );
  });

  it("given gogocash media hosts > then raw R2 URLs are served (CF resizing opt-in)", () => {
    for (const row of ROWS.filter((r) => r.logoShape === "gogocash-media")) {
      expect(resolveBrandLogoUri(row.offer), row.name).not.toContain(
        "/cdn-cgi/image/",
      );
      expect(resolveShopBannerUri(row.offer), row.name).not.toContain(
        "/cdn-cgi/image/",
      );
      expect(resolveBrandLogoUri(row.offer), row.name).toMatch(
        /^https:\/\/media(?:-staging)?\.gogocash\.co\//,
      );
    }
  });

  it("given drive.google.com or img.involve.asia > then they pass through untransformed", () => {
    // Neither host sits behind our Cloudflare zone, so a /cdn-cgi/image/ prefix
    // would produce a 404 rather than a smaller image.
    for (const row of ROWS.filter(
      (r) => r.logoShape === "bare-drive-id" || r.logoShape === "img.involve.asia",
    )) {
      expect(resolveBrandLogoUri(row.offer), row.name).not.toContain(
        "/cdn-cgi/image/",
      );
    }
  });
});

describe("production media ref shapes > fixture integrity", () => {
  it("keeps covering the shapes preview does not carry", () => {
    // The guard on the guard. If someone trims this fixture down to the shapes
    // preview happens to serve, the production-only Drive path silently loses its
    // only coverage and we are back to the gap this file was written to close.
    const shapes = ROWS.map((row) => row.logoShape);
    expect(shapes).toContain("bare-drive-id");
    expect(shapes).toContain("img.involve.asia");
    expect(shapes).toContain("gogocash-media");
    expect(ROWS.some((row) => row.expectedBanner === undefined)).toBe(true);
  });
});
