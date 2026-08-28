import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BRAND_LOGO_IMAGE_WIDTH,
  HERO_BANNER_IMAGE_WIDTH,
  SHOP_BANNER_IMAGE_WIDTH,
  SIDE_BANNER_IMAGE_WIDTH,
  optimizedImageUrl,
} from "@mobile/api/optimizedImageUrl";

describe("optimizedImageUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given CF image resizing is off (default) > then media hosts pass through unchanged", () => {
    // Live probe 2026-07-27: /cdn-cgi/image/ on media.gogocash.co and
    // media-staging hung for 6–12s with 0 bytes for many logo/cover URLs, while
    // the same raw R2 WebPs returned in <50ms. Catalog uploads are already
    // WebP, so the transform is a latency footgun until CF resizing is healthy.
    const staging = "https://media-staging.gogocash.co/banner-home/big.png";
    const production = "https://media.gogocash.co/brands/logo.webp";
    expect(optimizedImageUrl(staging, { width: 1600 })).toBe(staging);
    expect(optimizedImageUrl(production, { width: 320 })).toBe(production);
  });

  it("given EXPO_PUBLIC_CF_IMAGE_RESIZING=1 > then rewrites through the Cloudflare image transform", () => {
    vi.stubEnv("EXPO_PUBLIC_CF_IMAGE_RESIZING", "1");
    expect(
      optimizedImageUrl("https://media-staging.gogocash.co/banner-home/big.png", {
        width: 1600,
      }),
    ).toBe(
      "https://media-staging.gogocash.co/cdn-cgi/image/width=1600,quality=78,fit=scale-down,format=auto,onerror=redirect/banner-home/big.png",
    );
    expect(
      optimizedImageUrl("https://media-staging.gogocash.co/brands/logo.png", {
        quality: 60,
        width: 320,
      }),
    ).toBe(
      "https://media-staging.gogocash.co/cdn-cgi/image/width=320,quality=60,fit=scale-down,format=auto,onerror=redirect/brands/logo.png",
    );
  });

  it("given resizing enabled and a URL with a query string > then keeps the query on the transformed URL", () => {
    vi.stubEnv("EXPO_PUBLIC_CF_IMAGE_RESIZING", "1");
    expect(
      optimizedImageUrl("https://media-staging.gogocash.co/brands/logo.png?v=2", {
        width: 320,
      }),
    ).toBe(
      "https://media-staging.gogocash.co/cdn-cgi/image/width=320,quality=78,fit=scale-down,format=auto,onerror=redirect/brands/logo.png?v=2",
    );
  });

  it("given an already-transformed URL > then returns it unchanged (idempotent)", () => {
    vi.stubEnv("EXPO_PUBLIC_CF_IMAGE_RESIZING", "1");
    const transformed =
      "https://media-staging.gogocash.co/cdn-cgi/image/width=320,quality=78,fit=scale-down,format=auto,onerror=redirect/brands/logo.png";
    expect(optimizedImageUrl(transformed, { width: 1600 })).toBe(transformed);
  });

  it("given resizing enabled and a production media URL > then rewrites it through the same transform", () => {
    vi.stubEnv("EXPO_PUBLIC_CF_IMAGE_RESIZING", "1");
    expect(
      optimizedImageUrl("https://media.gogocash.co/banner-home/big.png", {
        width: 1600,
      }),
    ).toBe(
      "https://media.gogocash.co/cdn-cgi/image/width=1600,quality=78,fit=scale-down,format=auto,onerror=redirect/banner-home/big.png",
    );
  });

  it("given non-gogocash-media hosts > then returns them unchanged", () => {
    vi.stubEnv("EXPO_PUBLIC_CF_IMAGE_RESIZING", "1");
    const untouched = [
      "https://img.involve.asia/ia_logo/803_unjtmslX.png",
      "https://cdn.simpleicons.org/shopee",
      "https://drive.google.com/uc?export=view&id=abc123def456",
      "https://api-staging.gogocash.co/admin/stored-media/stream?ref=x",
      "https://api-beta.gogocash.co/admin/stored-media/stream?ref=x",
    ];
    for (const url of untouched) {
      expect(optimizedImageUrl(url, { width: 320 })).toBe(url);
    }
  });

  it("given non-http inputs > then returns them unchanged", () => {
    expect(optimizedImageUrl("/brands/logo.png", { width: 320 })).toBe("/brands/logo.png");
    expect(optimizedImageUrl("data:image/png;base64,AAAA", { width: 320 })).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(optimizedImageUrl("", { width: 320 })).toBe("");
    expect(optimizedImageUrl(undefined, { width: 320 })).toBeUndefined();
  });

  it("shared width constants > pin the per-surface transform sizes", () => {
    expect(HERO_BANNER_IMAGE_WIDTH).toBe(1920);
    expect(SIDE_BANNER_IMAGE_WIDTH).toBe(800);
    expect(SHOP_BANNER_IMAGE_WIDTH).toBe(1920);
    expect(SHOP_BANNER_IMAGE_WIDTH).toBe(HERO_BANNER_IMAGE_WIDTH);
    expect(BRAND_LOGO_IMAGE_WIDTH).toBe(320);
  });
});

describe("optimizedImageUrl > media host drift guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given resizing enabled and EXPO_PUBLIC_MEDIA_HOST is set > then that host is also optimized", () => {
    vi.stubEnv("EXPO_PUBLIC_CF_IMAGE_RESIZING", "1");
    vi.stubEnv("EXPO_PUBLIC_MEDIA_HOST", "cdn.gogocash.co");
    expect(
      optimizedImageUrl("https://cdn.gogocash.co/brands/logo.png", { width: 320 }),
    ).toBe(
      "https://cdn.gogocash.co/cdn-cgi/image/width=320,quality=78,fit=scale-down,format=auto,onerror=redirect/brands/logo.png",
    );
  });

  it("given resizing off > then EXPO_PUBLIC_MEDIA_HOST also passes through", () => {
    vi.stubEnv("EXPO_PUBLIC_MEDIA_HOST", "cdn.gogocash.co");
    expect(
      optimizedImageUrl("https://cdn.gogocash.co/brands/logo.png", { width: 320 }),
    ).toBe("https://cdn.gogocash.co/brands/logo.png");
  });
});
