import { describe, expect, it, vi } from "vitest";

import {
  mapNativeStorePlan,
  mapWebStorePlan,
  type NativeOfferingPackage,
  type WebOfferingPackage,
} from "@mobile/screens/v2/membership/membershipOffering";
import { createMembershipOfferingReader } from "@mobile/screens/v2/membership/membershipOfferingReader.native";

import { createRevenueCatPlatformClient } from "./revenuecatClient.native";
import { RevenueCatClientError } from "./revenuecatClient.types";
import { createRevenueCatPlatformClient as createWebClient } from "./revenuecatClient.web";

/*
 * Stress pass over what the paywall prices and what the store sheet sells.
 * One rule holds both ends: a package is priced, and bought, only when it is
 * an allowlisted product in the GoGoPass currency at a real positive price,
 * sold for the period its slot names. An offering that is missing, partial,
 * mis-slotted (the yearly product in the monthly slot) or carries unknown
 * ids must never produce a price the store sheet then contradicts.
 */

const ALLOWED = ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"];

function nativePackage(
  overrides: Partial<NativeOfferingPackage["product"]> & Record<string, unknown> = {},
): NativeOfferingPackage {
  return {
    product: {
      currencyCode: "THB",
      identifier: "gogopass_monthly_thb_v2",
      price: 49,
      priceString: "฿49.00",
      ...overrides,
    } as NativeOfferingPackage["product"],
  };
}

function webPackage(
  overrides: { identifier?: string; normalPeriodDuration?: string | null; amountMicros?: number; currency?: string; formattedPrice?: string; freeTrial?: string | null } = {},
): WebOfferingPackage {
  return {
    webBillingProduct: {
      currentPrice: {
        amountMicros: overrides.amountMicros ?? 49_000_000,
        currency: overrides.currency ?? "THB",
        formattedPrice: overrides.formattedPrice ?? "฿49.00",
      },
      freeTrialPhase:
        overrides.freeTrial === undefined ? null : { periodDuration: overrides.freeTrial },
      identifier: overrides.identifier ?? "gogopass_monthly_thb_v2",
      ...(overrides.normalPeriodDuration === undefined
        ? {}
        : { normalPeriodDuration: overrides.normalPeriodDuration }),
    } as WebOfferingPackage["webBillingProduct"],
  };
}

const ios = { allowedProductIds: ALLOWED, iosIntroEligible: false, platform: "ios" as const };
const android = { allowedProductIds: ALLOWED, iosIntroEligible: false, platform: "android" as const };

describe("which packages the paywall may price", () => {
  it.each([
    ["an unknown product id", { identifier: "gogopass_monthly_usd" }],
    ["a differently cased id", { identifier: "GOGOPASS_MONTHLY_THB_V2" }],
    ["another currency", { currencyCode: "USD" }],
    ["a zero price", { price: 0 }],
    ["a negative price", { price: -49 }],
    ["a NaN price", { price: Number.NaN }],
    ["an infinite price", { price: Number.POSITIVE_INFINITY }],
    ["a string price", { price: "49" as unknown as number }],
    ["a blank price string", { priceString: "   " }],
    ["no currency", { currencyCode: "" }],
  ])("drops %s", (_label, overrides) => {
    expect(mapNativeStorePlan(nativePackage(overrides), "monthly", ios)).toBeNull();
  });

  it("normalises a lower-case currency like the purchase guard does", () => {
    expect(mapNativeStorePlan(nativePackage({ currencyCode: "thb" }), "monthly", ios)).toMatchObject({
      currencyCode: "THB",
    });
  });

  it("prices a Play base-plan id only when the server allowlisted that exact id (fails closed, like the guard)", () => {
    const basePlan = nativePackage({ identifier: "gogopass_monthly_thb_v2:monthly" });
    expect(mapNativeStorePlan(basePlan, "monthly", android)).toBeNull();
    expect(
      mapNativeStorePlan(basePlan, "monthly", {
        ...android,
        allowedProductIds: [...ALLOWED, "gogopass_monthly_thb_v2:monthly"],
      }),
    ).toMatchObject({ productId: "gogopass_monthly_thb_v2:monthly" });
  });

  it("drops the yearly product sitting in the monthly slot (native)", () => {
    const misSlotted = nativePackage({
      identifier: "gogopass_annual_thb_v2",
      price: 490,
      priceString: "฿490.00",
      subscriptionPeriod: "P1Y",
    });
    expect(mapNativeStorePlan(misSlotted, "monthly", ios)).toBeNull();
    expect(mapNativeStorePlan(misSlotted, "annual", ios)).toMatchObject({ period: "annual" });
  });

  it("drops the monthly product sitting in the annual slot (native)", () => {
    const misSlotted = nativePackage({ subscriptionPeriod: "P1M" });
    expect(mapNativeStorePlan(misSlotted, "annual", android)).toBeNull();
  });

  it("accepts a yearly product the store reports as twelve months", () => {
    const yearly = nativePackage({
      identifier: "gogopass_annual_thb_v2",
      price: 490,
      priceString: "฿490.00",
      subscriptionPeriod: "P12M",
    });
    expect(mapNativeStorePlan(yearly, "annual", android)).toMatchObject({ period: "annual" });
  });

  it("keeps a package whose period the store did not report (the slot is the only signal)", () => {
    expect(mapNativeStorePlan(nativePackage({ subscriptionPeriod: null }), "monthly", ios)).not.toBeNull();
    expect(mapNativeStorePlan(nativePackage(), "monthly", ios)).not.toBeNull();
  });

  it("drops the yearly product sitting in the monthly slot (web)", () => {
    const misSlotted = webPackage({
      amountMicros: 490_000_000,
      formattedPrice: "฿490.00",
      identifier: "gogopass_annual_thb_v2",
      normalPeriodDuration: "P1Y",
    });
    expect(mapWebStorePlan(misSlotted, "monthly", ALLOWED)).toBeNull();
    expect(mapWebStorePlan(misSlotted, "annual", ALLOWED)).toMatchObject({ period: "annual" });
  });

  it("web: a non-integer micros amount or an unknown id is never priced", () => {
    expect(mapWebStorePlan(webPackage({ amountMicros: 49.5 }), "monthly", ALLOWED)).toBeNull();
    expect(mapWebStorePlan(webPackage({ identifier: "gogopass_monthly_usd" }), "monthly", ALLOWED)).toBeNull();
  });
});

describe("trial eligibility is shown only when the store says eligible", () => {
  const introFree = { introPrice: { period: "P1M", price: 0 } };

  it("iOS: only ELIGIBLE with a free intro price shows a trial", () => {
    expect(mapNativeStorePlan(nativePackage(introFree), "monthly", { ...ios, iosIntroEligible: true })?.trial).toEqual({
      period: { iso: "P1M", unit: "M", value: 1 },
    });
    expect(mapNativeStorePlan(nativePackage(introFree), "monthly", ios)?.trial).toBeNull();
  });

  it("iOS: a paid introductory price is not a free trial", () => {
    const paidIntro = { introPrice: { period: "P1M", price: 19 } };
    expect(
      mapNativeStorePlan(nativePackage(paidIntro), "monthly", { ...ios, iosIntroEligible: true })?.trial,
    ).toBeNull();
  });

  it("Android: only a free phase in the default option shows a trial", () => {
    const withFree = { defaultOption: { freePhase: { billingPeriod: { iso8601: "P1M" } } } };
    expect(mapNativeStorePlan(nativePackage(withFree), "monthly", android)?.trial?.period.iso).toBe("P1M");
    expect(mapNativeStorePlan(nativePackage({ defaultOption: null }), "monthly", android)?.trial).toBeNull();
    const malformed = { defaultOption: { freePhase: { billingPeriod: { iso8601: "P1M2D" } } } };
    expect(mapNativeStorePlan(nativePackage(malformed), "monthly", android)?.trial).toBeNull();
  });

  it.each([
    [0, "UNKNOWN"],
    [1, "INELIGIBLE"],
    [3, "NO_INTRO_OFFER_EXISTS"],
  ])("iOS reader: eligibility status %s (%s) shows the regular price", async (statusCode) => {
    const sdk = {
      checkTrialOrIntroductoryPriceEligibility: vi.fn(async () => ({
        gogopass_monthly_thb_v2: { status: statusCode },
      })),
      getOfferings: vi.fn(async () => ({
        current: { annual: null, monthly: nativePackage(introFree) },
      })),
      isConfigured: vi.fn(async () => true),
    };
    const read = createMembershipOfferingReader(async () => sdk, "ios");
    const offering = await read({ allowedProductIds: ALLOWED });
    expect(offering.monthly?.trial).toBeNull();
    expect(offering.annual).toBeNull();
  });

  it("iOS reader: an eligibility lookup that throws shows the regular price, not an error", async () => {
    const sdk = {
      checkTrialOrIntroductoryPriceEligibility: vi.fn(async () => {
        throw new Error("StoreKit unavailable");
      }),
      getOfferings: vi.fn(async () => ({
        current: { annual: null, monthly: nativePackage(introFree) },
      })),
      isConfigured: vi.fn(async () => true),
    };
    const offering = await createMembershipOfferingReader(async () => sdk, "ios")({
      allowedProductIds: ALLOWED,
    });
    expect(offering.monthly).not.toBeNull();
    expect(offering.monthly?.trial).toBeNull();
  });

  it("reader: no current offering at all is two empty slots, never a throw", async () => {
    const sdk = {
      checkTrialOrIntroductoryPriceEligibility: vi.fn(async () => ({})),
      getOfferings: vi.fn(async () => ({ current: null })),
      isConfigured: vi.fn(async () => true),
    };
    await expect(
      createMembershipOfferingReader(async () => sdk, "android")({ allowedProductIds: ALLOWED }),
    ).resolves.toEqual({ annual: null, monthly: null });
  });

  it("reader: refuses to read an SDK nobody configured for this member", async () => {
    const sdk = {
      checkTrialOrIntroductoryPriceEligibility: vi.fn(async () => ({})),
      getOfferings: vi.fn(async () => ({ current: null })),
      isConfigured: vi.fn(async () => false),
    };
    await expect(
      createMembershipOfferingReader(async () => sdk, "ios")({ allowedProductIds: ALLOWED }),
    ).rejects.toMatchObject({ code: "not_configured" });
    expect(sdk.getOfferings).not.toHaveBeenCalled();
  });
});

describe("the store sheet refuses what the paywall would not price", () => {
  const guard = {
    allowedProductIds: ALLOWED,
    expectedAppUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    expectedCurrencyCode: "THB",
  };

  it("native: the yearly product in the monthly slot never opens a sheet", async () => {
    const monthlySlot = {
      identifier: "$rc_monthly",
      product: {
        currencyCode: "THB",
        identifier: "gogopass_annual_thb_v2",
        price: 490,
        priceString: "฿490.00",
        subscriptionPeriod: "P1Y",
      },
    };
    const sdk = {
      configure: vi.fn(),
      getOfferings: vi.fn(async () => ({ current: { annual: null, monthly: monthlySlot } })),
      logIn: vi.fn(async () => ({})),
      purchasePackage: vi.fn(async () => ({})),
      restorePurchases: vi.fn(async () => ({})),
    };
    const client = createRevenueCatPlatformClient(async () => sdk, () => null, "ios");
    await client.configure({ apiKey: "appl_public", appUserId: guard.expectedAppUserId });
    const begin = vi.fn(async () => undefined);
    const attempt = client.purchase("monthly", guard, begin);
    await expect(attempt).rejects.toBeInstanceOf(RevenueCatClientError);
    await expect(attempt).rejects.toMatchObject({ code: "package_mismatch" });
    expect(begin).not.toHaveBeenCalled();
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it("native: a correctly slotted product still sells", async () => {
    const monthlySlot = {
      identifier: "$rc_monthly",
      product: {
        currencyCode: "THB",
        identifier: "gogopass_monthly_thb_v2",
        price: 49,
        priceString: "฿49.00",
        subscriptionPeriod: "P1M",
      },
    };
    const sdk = {
      configure: vi.fn(),
      getOfferings: vi.fn(async () => ({ current: { annual: null, monthly: monthlySlot } })),
      logIn: vi.fn(async () => ({})),
      purchasePackage: vi.fn(async () => ({})),
      restorePurchases: vi.fn(async () => ({})),
    };
    const client = createRevenueCatPlatformClient(async () => sdk, () => null, "android");
    await client.configure({ apiKey: "goog_public", appUserId: guard.expectedAppUserId });
    await client.purchase("monthly", guard, async () => undefined);
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it("web: the yearly product in the monthly slot never opens checkout", async () => {
    const monthlySlot = {
      identifier: "$rc_monthly",
      webBillingProduct: {
        currentPrice: { amountMicros: 490_000_000, currency: "THB", formattedPrice: "฿490.00" },
        identifier: "gogopass_annual_thb_v2",
        normalPeriodDuration: "P1Y",
      },
    };
    const purchases = {
      changeUser: vi.fn(async () => undefined),
      getOfferings: vi.fn(async () => ({ current: { annual: null, monthly: monthlySlot } })),
      purchase: vi.fn(async () => ({})),
    };
    const client = createWebClient(async () => ({ configure: vi.fn(() => purchases) }));
    await client.configure({ apiKey: "rcb_public", appUserId: guard.expectedAppUserId });
    const begin = vi.fn(async () => undefined);
    await expect(client.purchase("monthly", guard, begin)).rejects.toMatchObject({
      code: "package_mismatch",
    });
    expect(begin).not.toHaveBeenCalled();
    expect(purchases.purchase).not.toHaveBeenCalled();
  });
});
