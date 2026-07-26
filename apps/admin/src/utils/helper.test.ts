import { describe, it, expect } from "vitest";
import { formatPrice, pathImage } from "@/utils/helper";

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

  it("given a local-media ref > then proxies through the authenticated same-origin BFF", () => {
    process.env.NEXT_PUBLIC_API_URL = "https://preview-api.example";
    expect(pathImage("local-media:banner-home/123-hero.png")).toBe(
      "/api/backend/admin/stored-media/stream?ref=" +
        encodeURIComponent("local-media:banner-home/123-hero.png"),
    );
    delete process.env.NEXT_PUBLIC_API_URL;
  });
});
