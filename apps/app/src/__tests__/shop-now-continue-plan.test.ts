import { describe, expect, it } from "vitest";

import { resolveShopNowContinuePlan } from "@mobile/features/shopNowContinuePlan";

describe("resolveShopNowContinuePlan", () => {
  it("resolveShopNowContinuePlan > given merchant fallback url > then opens merchant without googling", () => {
    expect(
      resolveShopNowContinuePlan({
        allowSearchFallback: true,
        brand: "Acme",
        merchantFallbackUrl: "https://merchant.example/tracked",
      }),
    ).toEqual({
      kind: "merchant",
      url: "https://merchant.example/tracked",
    });
  });

  it("resolveShopNowContinuePlan > given no merchant url and search allowed > then requires explicit search CTA", () => {
    expect(
      resolveShopNowContinuePlan({
        allowSearchFallback: true,
        brand: "Acme Shop",
        merchantFallbackUrl: undefined,
      }),
    ).toEqual({
      kind: "search",
      url: "https://www.google.com/search?q=Acme%20Shop",
    });
  });

  it("resolveShopNowContinuePlan > given no merchant url and search disallowed > then offers no continue destination", () => {
    expect(
      resolveShopNowContinuePlan({
        allowSearchFallback: false,
        brand: "Acme",
        merchantFallbackUrl: "",
      }),
    ).toEqual({ kind: "none" });
  });
});
