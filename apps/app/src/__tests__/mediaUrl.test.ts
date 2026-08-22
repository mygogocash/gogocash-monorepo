import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveOfferMediaUrl, resolveRemoteImageUri } from "@mobile/api/mediaUrl";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveOfferMediaUrl", () => {
  it("given a local-media ref > then returns undefined (admin stream is not customer-fetchable)", () => {
    expect(
      resolveOfferMediaUrl("local-media:brands/logo.png", "https://api-staging.gogocash.co"),
    ).toBeUndefined();
  });

  it("given an absolute https logo > then returns it unchanged", () => {
    expect(
      resolveOfferMediaUrl("https://media-staging.gogocash.co/brands/logo.png"),
    ).toBe("https://media-staging.gogocash.co/brands/logo.png");
  });

  // 2026-08-22: media.gogocash.co streams real WebP bodies again. The emergency
  // r2.dev rewrite now SSL-fails (`ERR_SSL_UNRECOGNIZED_NAME_ALERT`), so every
  // brand logo and home banner on app.gogocash.co falls back to initials.
  // Default is therefore passthrough; opt back in with =1 if the custom domain hangs.
  it("given a media.gogocash.co logo > then leaves the custom domain unchanged by default", () => {
    expect(
      resolveOfferMediaUrl(
        "https://media.gogocash.co/brands/offer-media-agoda/logo.webp",
      ),
    ).toBe("https://media.gogocash.co/brands/offer-media-agoda/logo.webp");
  });

  it("given EXPO_PUBLIC_MEDIA_R2_DEV_FALLBACK=1 > then rewrites media.gogocash.co to the r2.dev host", () => {
    vi.stubEnv("EXPO_PUBLIC_MEDIA_R2_DEV_FALLBACK", "1");
    expect(
      resolveOfferMediaUrl(
        "https://media.gogocash.co/brands/offer-media-agoda/logo.webp",
      ),
    ).toBe(
      "https://pub-c616887c1eed4e24b02759b6e995a101.r2.dev/brands/offer-media-agoda/logo.webp",
    );
  });
});

describe("resolveRemoteImageUri", () => {
  it("given an absolute https URL > then returns it unchanged", () => {
    expect(resolveRemoteImageUri("https://media-staging.gogocash.co/brands/logo.png")).toBe(
      "https://media-staging.gogocash.co/brands/logo.png",
    );
  });

  it("given a root-relative API path and api base > then builds an absolute fetch URL", () => {
    expect(
      resolveRemoteImageUri(
        "/admin/stored-media/stream?ref=local-media%3Abrands%2Flogo.png",
        "https://api-staging.gogocash.co",
      ),
    ).toBe(
      "https://api-staging.gogocash.co/admin/stored-media/stream?ref=local-media%3Abrands%2Flogo.png",
    );
  });

  it("given a root-relative path without api base > then returns the relative path", () => {
    expect(resolveRemoteImageUri("/brands/logo.png")).toBe("/brands/logo.png");
  });

  it("given a legacy drive id > then maps to the thumbnail endpoint (uc?export=view is dead)", () => {
    // Google removed uc?export=view for image hotlinking — <img> loads now fail
    // and every brand logo falls back to initials. The thumbnail endpoint still
    // serves the bytes directly and is size-parameterized. Verified in-browser:
    // uc?export=view → error, thumbnail?sz=w320 → 320x126.
    expect(resolveRemoteImageUri("1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh")).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  it("given a dead Drive uc?export=view HTTPS URL > then rewrites to thumbnail", () => {
    expect(
      resolveRemoteImageUri(
        "https://drive.google.com/uc?export=view&id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  // `uc` is only one of the shapes an admin could paste into a media field. Google
  // serves an interstitial for all of them, so each renders as a broken image until
  // it reaches the thumbnail endpoint. Parity with apps/admin/src/utils/helper.test.ts.
  it("given a Drive /file/d/<id>/view URL > then rewrites to thumbnail", () => {
    expect(
      resolveRemoteImageUri(
        "https://drive.google.com/file/d/1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh/view?usp=sharing",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  it("given a Drive /open?id= URL > then rewrites to thumbnail", () => {
    expect(
      resolveRemoteImageUri(
        "https://drive.google.com/open?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  it("given a Drive thumbnail URL already > then leaves it unchanged", () => {
    const already =
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640";
    expect(resolveRemoteImageUri(already)).toBe(already);
  });

  it("given a non-Drive https URL > then returns it unchanged", () => {
    expect(resolveRemoteImageUri("https://cdn.example/logo.png")).toBe(
      "https://cdn.example/logo.png",
    );
  });
});

describe("resolve media urls > given an image width option", () => {
  it("staging media URL > then passes through by default (CF resizing opt-in)", () => {
    expect(
      resolveOfferMediaUrl("https://media-staging.gogocash.co/brands/logo.png", undefined, {
        width: 320,
      }),
    ).toBe("https://media-staging.gogocash.co/brands/logo.png");
  });

  it("root-relative API path > then stays on the api host untransformed", () => {
    expect(
      resolveRemoteImageUri("/brands/logo.png", "https://api-staging.gogocash.co", {
        width: 320,
      }),
    ).toBe("https://api-staging.gogocash.co/brands/logo.png");
  });

  it("legacy drive id with a width > then sizes the thumbnail to that surface", () => {
    // The surface's render width is threaded through so the logo is crisp rather
    // than a fixed cap — a 320px card asks Drive for a 320px thumbnail.
    expect(
      resolveRemoteImageUri("1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh", undefined, { width: 320 }),
    ).toBe("https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w320");
  });

  it("local-media ref > then still resolves to undefined", () => {
    expect(
      resolveOfferMediaUrl("local-media:brands/logo.png", undefined, { width: 320 }),
    ).toBeUndefined();
  });
});
