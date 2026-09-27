import { describe, expect, it, vi } from "vitest";

import {
  mapNativeStorePlan,
  mapWebStorePlan,
  MembershipOfferingError,
  parseMembershipIsoPeriod,
  toMembershipPriceMicros,
  type NativeOfferingPackage,
  type WebOfferingPackage,
} from "@mobile/screens/v2/membership/membershipOffering";
import { createMembershipOfferingReader as createNativeReader } from "@mobile/screens/v2/membership/membershipOfferingReader.native";
import { createMembershipOfferingReader as createWebReader } from "@mobile/screens/v2/membership/membershipOfferingReader.web";

const ALLOWED = ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"];

function nativePackage(
  overrides: Partial<NativeOfferingPackage["product"]> = {},
): NativeOfferingPackage {
  return {
    product: {
      currencyCode: "THB",
      defaultOption: null,
      identifier: "gogopass_monthly_thb_v2",
      introPrice: null,
      price: 49,
      priceString: "฿49.00",
      ...overrides,
    },
  };
}

function webPackage(
  overrides: Partial<WebOfferingPackage["webBillingProduct"]> = {},
): WebOfferingPackage {
  return {
    webBillingProduct: {
      currentPrice: {
        amountMicros: 49_000_000,
        currency: "THB",
        formattedPrice: "฿49.00",
      },
      freeTrialPhase: null,
      identifier: "gogopass_monthly_thb_v2",
      ...overrides,
    },
  };
}

describe("membership offering > parsing store values", () => {
  it("parses the store's ISO 8601 trial durations and rejects anything else", () => {
    expect(parseMembershipIsoPeriod("P1M")).toEqual({ iso: "P1M", unit: "M", value: 1 });
    expect(parseMembershipIsoPeriod(" p7d ")).toEqual({ iso: "P7D", unit: "D", value: 7 });
    expect(parseMembershipIsoPeriod("P1Y")).toEqual({ iso: "P1Y", unit: "Y", value: 1 });
    for (const bad of ["", "P0M", "1M", "PT1H", "P1M2D", null, 30, undefined]) {
      expect(parseMembershipIsoPeriod(bad), String(bad)).toBeNull();
    }
  });

  it("carries native prices as integer micro-units", () => {
    expect(toMembershipPriceMicros(49)).toBe(49_000_000);
    expect(toMembershipPriceMicros(49.99)).toBe(49_990_000);
    expect(toMembershipPriceMicros(0)).toBe(0);
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "49", null]) {
      expect(toMembershipPriceMicros(bad), String(bad)).toBeNull();
    }
  });
});

describe("membership offering > native packages", () => {
  it("uses the store's formatted price and currency verbatim", () => {
    const plan = mapNativeStorePlan(nativePackage(), "monthly", {
      allowedProductIds: ALLOWED,
      iosIntroEligible: false,
      platform: "ios",
    });
    expect(plan).toEqual({
      currencyCode: "THB",
      period: "monthly",
      priceMicros: 49_000_000,
      priceString: "฿49.00",
      productId: "gogopass_monthly_thb_v2",
      trial: null,
    });
  });

  it("never prices a product the purchase guard would refuse", () => {
    const plan = mapNativeStorePlan(
      nativePackage({ identifier: "some_other_product" }),
      "monthly",
      { allowedProductIds: ALLOWED, iosIntroEligible: true, platform: "ios" },
    );
    expect(plan).toBeNull();
  });

  it("applies the purchase guard's currency and price terms, never a literal price", () => {
    const options = { allowedProductIds: ALLOWED, iosIntroEligible: false, platform: "android" } as const;
    // Another storefront's currency: the purchase would refuse it, so no price.
    expect(mapNativeStorePlan(nativePackage({ currencyCode: "USD", price: 1.49, priceString: "$1.49" }), "monthly", options)).toBeNull();
    // A free product is not a sale the guard accepts either.
    expect(mapNativeStorePlan(nativePackage({ price: 0, priceString: "฿0.00" }), "monthly", options)).toBeNull();
    // A THB price change in the store reaches the paywall without a release.
    expect(
      mapNativeStorePlan(nativePackage({ price: 59, priceString: "฿59.00" }), "monthly", options),
    ).toMatchObject({ priceMicros: 59_000_000, priceString: "฿59.00" });
  });

  it("drops a package with no usable price instead of inventing one", () => {
    for (const product of [
      { priceString: "" },
      { price: Number.NaN },
      { currencyCode: " " },
    ]) {
      expect(
        mapNativeStorePlan(nativePackage(product), "monthly", {
          allowedProductIds: ALLOWED,
          iosIntroEligible: false,
          platform: "android",
        }),
      ).toBeNull();
    }
  });

  it("iOS > shows the free month only when StoreKit says the member is eligible", () => {
    const trialPackage = nativePackage({
      introPrice: { period: "P1M", price: 0 },
    });
    const eligible = mapNativeStorePlan(trialPackage, "monthly", {
      allowedProductIds: ALLOWED,
      iosIntroEligible: true,
      platform: "ios",
    });
    const unknown = mapNativeStorePlan(trialPackage, "monthly", {
      allowedProductIds: ALLOWED,
      iosIntroEligible: false,
      platform: "ios",
    });
    expect(eligible?.trial).toEqual({ period: { iso: "P1M", unit: "M", value: 1 } });
    expect(unknown?.trial).toBeNull();
  });

  it("iOS > a paid introductory price is not presented as a free trial", () => {
    const plan = mapNativeStorePlan(
      nativePackage({ introPrice: { period: "P1M", price: 19 } }),
      "monthly",
      { allowedProductIds: ALLOWED, iosIntroEligible: true, platform: "ios" },
    );
    expect(plan?.trial).toBeNull();
  });

  it("Android > reads the free phase of the option purchasePackage buys", () => {
    const plan = mapNativeStorePlan(
      nativePackage({
        defaultOption: { freePhase: { billingPeriod: { iso8601: "P1M" } } },
      }),
      "monthly",
      { allowedProductIds: ALLOWED, iosIntroEligible: false, platform: "android" },
    );
    const noOffer = mapNativeStorePlan(
      nativePackage({ defaultOption: { freePhase: null } }),
      "monthly",
      { allowedProductIds: ALLOWED, iosIntroEligible: true, platform: "android" },
    );
    expect(plan?.trial?.period.iso).toBe("P1M");
    expect(noOffer?.trial).toBeNull();
  });
});

describe("membership offering > web packages", () => {
  it("uses the Web Billing price and the trial phase returned for this customer", () => {
    const plan = mapWebStorePlan(
      webPackage({ freeTrialPhase: { periodDuration: "P1M" } }),
      "monthly",
      ALLOWED,
    );
    expect(plan).toEqual({
      currencyCode: "THB",
      period: "monthly",
      priceMicros: 49_000_000,
      priceString: "฿49.00",
      productId: "gogopass_monthly_thb_v2",
      trial: { period: { iso: "P1M", unit: "M", value: 1 } },
    });
  });

  it("applies the purchase guard's currency and price terms on the web too", () => {
    expect(
      mapWebStorePlan(
        webPackage({ currentPrice: { amountMicros: 1_490_000, currency: "USD", formattedPrice: "$1.49" } }),
        "monthly",
        ALLOWED,
      ),
    ).toBeNull();
    expect(
      mapWebStorePlan(
        webPackage({ currentPrice: { amountMicros: 0, currency: "THB", formattedPrice: "฿0" } }),
        "monthly",
        ALLOWED,
      ),
    ).toBeNull();
  });

  it("rejects fractional micro-units and products off the allowlist", () => {
    expect(
      mapWebStorePlan(
        webPackage({
          currentPrice: { amountMicros: 49.5, currency: "THB", formattedPrice: "฿49" },
        }),
        "monthly",
        ALLOWED,
      ),
    ).toBeNull();
    expect(
      mapWebStorePlan(webPackage({ identifier: "legacy_stripe" }), "monthly", ALLOWED),
    ).toBeNull();
  });
});

describe("membership offering reader > native", () => {
  function nativeSdk(overrides: Record<string, unknown> = {}) {
    return {
      checkTrialOrIntroductoryPriceEligibility: vi.fn(async () => ({
        gogopass_monthly_thb_v2: { status: 2 },
        gogopass_annual_thb_v2: { status: 1 },
      })),
      getOfferings: vi.fn(async () => ({
        current: {
          annual: nativePackage({
            identifier: "gogopass_annual_thb_v2",
            introPrice: { period: "P1M", price: 0 },
            price: 490,
            priceString: "฿490.00",
          }),
          monthly: nativePackage({ introPrice: { period: "P1M", price: 0 } }),
        },
      })),
      isConfigured: vi.fn(async () => true),
      ...overrides,
    };
  }

  it("iOS > prices both plans and applies per-product trial eligibility", async () => {
    const sdk = nativeSdk();
    const read = createNativeReader(async () => sdk, "ios");
    const offering = await read({ allowedProductIds: ALLOWED });
    expect(offering.monthly?.priceString).toBe("฿49.00");
    expect(offering.monthly?.trial?.period.iso).toBe("P1M");
    expect(offering.annual?.priceString).toBe("฿490.00");
    expect(offering.annual?.trial).toBeNull();
    expect(sdk.checkTrialOrIntroductoryPriceEligibility).toHaveBeenCalledWith([
      "gogopass_monthly_thb_v2",
      "gogopass_annual_thb_v2",
    ]);
  });

  it("iOS > an eligibility failure shows regular prices rather than a trial", async () => {
    const sdk = nativeSdk({
      checkTrialOrIntroductoryPriceEligibility: vi.fn(async () => {
        throw new Error("StoreKit unavailable");
      }),
    });
    const offering = await createNativeReader(async () => sdk, "ios")({
      allowedProductIds: ALLOWED,
    });
    expect(offering.monthly?.priceString).toBe("฿49.00");
    expect(offering.monthly?.trial).toBeNull();
  });

  it("Android > never asks StoreKit eligibility", async () => {
    const sdk = nativeSdk();
    await createNativeReader(async () => sdk, "android")({ allowedProductIds: ALLOWED });
    expect(sdk.checkTrialOrIntroductoryPriceEligibility).not.toHaveBeenCalled();
  });

  it("refuses to read before the purchase controller configured the SDK", async () => {
    const sdk = nativeSdk({ isConfigured: vi.fn(async () => false) });
    await expect(
      createNativeReader(async () => sdk, "ios")({ allowedProductIds: ALLOWED }),
    ).rejects.toBeInstanceOf(MembershipOfferingError);
    expect(sdk.getOfferings).not.toHaveBeenCalled();
  });

  it("reports a missing current offering as no plans", async () => {
    const sdk = nativeSdk({ getOfferings: vi.fn(async () => ({ current: null })) });
    const offering = await createNativeReader(async () => sdk, "android")({
      allowedProductIds: ALLOWED,
    });
    expect(offering).toEqual({ annual: null, monthly: null });
  });
});

describe("membership offering reader > web", () => {
  it("reads the shared Web Billing instance the purchase client configured", async () => {
    const getOfferings = vi.fn(async () => ({
      current: {
        annual: webPackage({
          currentPrice: {
            amountMicros: 490_000_000,
            currency: "THB",
            formattedPrice: "฿490.00",
          },
          identifier: "gogopass_annual_thb_v2",
        }),
        monthly: webPackage(),
      },
    }));
    const read = createWebReader(async () => ({
      getSharedInstance: () => ({ getOfferings }),
      isConfigured: () => true,
    }));
    const offering = await read({ allowedProductIds: ALLOWED });
    expect(offering.monthly?.priceMicros).toBe(49_000_000);
    expect(offering.annual?.priceString).toBe("฿490.00");
  });

  it("refuses to read before configuration", async () => {
    const getSharedInstance = vi.fn();
    const read = createWebReader(async () => ({
      getSharedInstance,
      isConfigured: () => false,
    }));
    await expect(read({ allowedProductIds: ALLOWED })).rejects.toBeInstanceOf(
      MembershipOfferingError,
    );
    expect(getSharedInstance).not.toHaveBeenCalled();
  });
});
