import { describe, it, expect } from "vitest";
import { formatPhoneDisplay, formatPrice, pathImage } from "@/utils/helper";

describe("formatPrice", () => {
  it("formats a positive amount with 2 decimals", () => {
    expect(formatPrice(1234.5)).toBe("1,234.50");
  });

  it("formats zero as 0.00 (a real value, not N/A)", () => {
    expect(formatPrice(0)).toBe("0.00");
  });

  it("returns N/A for undefined", () => {
    expect(formatPrice(undefined)).toBe("N/A");
  });

  it("returns N/A for NaN", () => {
    expect(formatPrice(Number("abc"))).toBe("N/A");
  });

  it("cuts to 2 decimals, never rounds (#3106)", () => {
    expect(formatPrice(24.958)).toBe("24.95");
    expect(formatPrice(0.1 + 0.2)).toBe("0.30");
    expect(formatPrice(97.87000000000012)).toBe("97.87");
    expect(formatPrice(1234.999)).toBe("1,234.99");
  });
});

describe("pathImage", () => {
  it("given a Google Drive file id > then returns the thumbnail endpoint", () => {
    expect(pathImage("1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh")).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  it("given a banner Drive file id > then requests a wider thumbnail", () => {
    expect(pathImage("1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh", "banner")).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w1200",
    );
  });

  it("given a dead Drive uc?export=view URL > then rewrites to thumbnail", () => {
    expect(
      pathImage(
        "https://drive.google.com/uc?export=view&id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  // Drive-shape parity with apps/app/src/api/mediaUrl.ts `rewriteDeadGoogleDriveViewUrl`.
  // Google serves an HTML interstitial (not image bytes) for /uc, /open and
  // /file/d/<id>/view alike, so all three must be routed to /thumbnail or the
  // admin Preview shows a broken image where the customer app shows the logo.
  // /file/d/<id>/view is what the Drive "Share" button copies — the shape an
  // operator is most likely to paste into admin.
  it("given a Drive /file/d share URL > then rewrites to thumbnail", () => {
    expect(
      pathImage(
        "https://drive.google.com/file/d/1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh/view",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  it("given a Drive /file/d share URL with usp query > then rewrites to a banner thumbnail", () => {
    expect(
      pathImage(
        "https://drive.google.com/file/d/1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh/view?usp=sharing",
        "banner",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w1200",
    );
  });

  it("given a Drive /file/d URL with no trailing view segment > then rewrites to thumbnail", () => {
    expect(
      pathImage(
        "https://drive.google.com/file/d/1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  it("given a Drive /open?id URL > then rewrites to thumbnail", () => {
    expect(
      pathImage(
        "https://drive.google.com/open?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  it("given an already-working Drive thumbnail URL > then leaves it untouched", () => {
    expect(
      pathImage(
        "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w320",
      ),
    ).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w320",
    );
  });

  it("given a Drive folder URL > then leaves it untouched", () => {
    expect(
      pathImage("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQr"),
    ).toBe("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQr");
  });

  it("given an https URL > then returns it unchanged", () => {
    expect(pathImage("https://cdn.example/banner.png")).toBe(
      "https://cdn.example/banner.png",
    );
  });

  it("given a private GCS URL > then proxies through the authenticated same-origin BFF", () => {
    process.env.NEXT_PUBLIC_API_URL = "https://preview-api.example";
    expect(
      pathImage(
        "https://storage.googleapis.com/gogocash-catalog-staging/withdraw-slips/slip.png",
      ),
    ).toBe(
      "/api/backend/admin/stored-media/stream?ref=" +
        encodeURIComponent(
          "https://storage.googleapis.com/gogocash-catalog-staging/withdraw-slips/slip.png",
        ),
    );
    delete process.env.NEXT_PUBLIC_API_URL;
  });

  it("given an R2 withdraw slip or missing-order evidence URL on any media host > then proxies through the authenticated same-origin BFF", () => {
    for (const url of [
      "https://media.gogocash.co/withdraw-slips/1700000000000-slip.png",
      "https://media-staging.gogocash.co/missing-orders/1700000000000-proof.webp",
      "https://pub-c616887c1eed4e24b02759b6e995a101.r2.dev/withdraw-slips/1700000000000-slip.png",
      "https://media.gogocash.co/gcs/gogocash-abc123/withdraw-slips/slip.png",
    ]) {
      expect(pathImage(url)).toBe(
        "/api/backend/admin/stored-media/stream?ref=" + encodeURIComponent(url),
      );
    }
  });

  it("given a catalog image whose file name merely mentions a private folder > then leaves it untouched", () => {
    expect(
      pathImage(
        "https://media.gogocash.co/banner-home/1700000000000-missing-orders-promo.webp",
      ),
    ).toBe(
      "https://media.gogocash.co/banner-home/1700000000000-missing-orders-promo.webp",
    );
  });

  it("given a local-media ref > then proxies through the authenticated same-origin BFF", () => {
    process.env.NEXT_PUBLIC_API_URL = "https://preview-api.example";
    expect(pathImage("local-media:banner-home/123-hero.png")).toBe(
      "/api/backend/admin/stored-media/stream?ref=" +
        encodeURIComponent("local-media:banner-home/123-hero.png"),
    );
    delete process.env.NEXT_PUBLIC_API_URL;
  });
});

/**
 * Display-only phone formatting. The pattern is `(+66) 81 000 0000`; grouping is
 * the library's per-country convention, not a fixed 2-3-4 mask.
 */
describe("formatPhoneDisplay", () => {
  it.each([
    ["+66810000000", "(+66) 81 000 0000"],
    ["+66821849774", "(+66) 82 184 9774"],
    // Already spaced input normalises to the same output.
    ["+66 81 000 0000", "(+66) 81 000 0000"],
  ])("formats stored E.164 %s as %s", (input, expected) => {
    expect(formatPhoneDisplay(input)).toBe(expected);
  });

  /**
   * Grouping must follow the country, not a hardcoded mask — Singapore groups
   * 4-4 and the US 3-3-4. Hardcoding "00 000 0000" would mangle both.
   */
  it.each([
    ["+6591234567", "(+65) 9123 4567"],
    ["+14155552671", "(+1) 415 555 2671"],
  ])("respects the dial code's own grouping: %s -> %s", (input, expected) => {
    expect(formatPhoneDisplay(input)).toBe(expected);
  });

  /**
   * Legacy MyCashback rows carry no dial code. They are grouped for readability
   * but must never be shown a country code the record never stated.
   */
  it.each([
    ["0647903199", "064 790 3199"],
    ["0821849774", "082 184 9774"],
    ["021234567", "02 123 4567"],
  ])(
    "groups local %s as %s without inventing a dial code",
    (input, expected) => {
      const out = formatPhoneDisplay(input);
      expect(out).toBe(expected);
      expect(out).not.toContain("+");
      expect(out).not.toContain("(");
    },
  );

  /** Display must never hide or mangle what is on the record. */
  it.each([
    ["not-a-number", "not-a-number"],
    ["12345", "12345"],
    ["+99 000", "+99 000"],
  ])("returns unparseable %s unchanged", (input, expected) => {
    expect(formatPhoneDisplay(input)).toBe(expected);
  });

  it.each([
    [undefined, ""],
    [null, ""],
    ["", ""],
    ["   ", ""],
  ])("returns an empty string for %s", (input, expected) => {
    expect(formatPhoneDisplay(input as string | null | undefined)).toBe(
      expected,
    );
  });
});
