import { describe, expect, it } from "vitest";
import {
  isCustomerSubscriptionStatus,
  isGoGoPassSubscriptionStatus,
} from "../api/billingTypes";
import { mapSubscriptionStatus } from "../api/billingMapper";

describe("isCustomerSubscriptionStatus", () => {
  it("given the legacy Stripe status payload > then narrows without RevenueCat fields", () => {
    expect(
      isCustomerSubscriptionStatus({ enabled: false, status: "disabled" }),
    ).toBe(true);
    expect(
      isCustomerSubscriptionStatus({ enabled: true, status: "active" }),
    ).toBe(true);
  });

  it("given page-model fixtures, arrays, or null > then rejects", () => {
    expect(isCustomerSubscriptionStatus({ title: "x", ctaLabel: "y" })).toBe(
      false,
    );
    expect(isCustomerSubscriptionStatus([])).toBe(false);
    expect(isCustomerSubscriptionStatus(null)).toBe(false);
  });

  it.each([
    ["current period end", { currentPeriodEnd: "not-a-date" }],
    ["active flag", { isActive: "yes" }],
  ])("rejects malformed optional Stripe %s data", (_label, malformedFields) => {
    expect(
      isCustomerSubscriptionStatus({
        enabled: false,
        status: "disabled",
        ...malformedFields,
      }),
    ).toBe(false);
  });
});

describe("isGoGoPassSubscriptionStatus", () => {
  it("given the RevenueCat projection > then requires its identity and product allowlist", () => {
    expect(
      isGoGoPassSubscriptionStatus({
        allowedProductIds: ["gogopass_monthly"],
        appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
        currentPeriodEnd: "2026-07-12T00:00:00.000Z",
        benefits: {
          active: true,
          questBoostPercent: 20,
          ratingBoostPercent: 20,
          withdrawFeeWaiverCapThb: 20,
          withdrawFeeWaiversPerMonth: 2,
        },
        enabled: true,
        enrollment: { enrollmentOpen: true, maxMembers: 100 },
        entitlementId: "gogopass",
        isActive: true,
        managementUrl: "https://apps.apple.com/account/subscriptions",
        status: "active",
      }),
    ).toBe(true);
  });

  it("given a legacy Stripe status or an unsafe allowlist > then rejects", () => {
    expect(
      isGoGoPassSubscriptionStatus({ enabled: true, status: "active" }),
    ).toBe(false);
    expect(
      isGoGoPassSubscriptionStatus({
        allowedProductIds: [],
        appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
        enabled: true,
        entitlementId: "gogopass",
        isActive: false,
        status: "none",
      }),
    ).toBe(false);
  });

  it.each([
    [
      "benefits",
      {
        benefits: {
          active: true,
          questBoostPercent: "20",
          ratingBoostPercent: 20,
          withdrawFeeWaiverCapThb: 20,
          withdrawFeeWaiversPerMonth: 2,
        },
      },
    ],
    ["enrollment", { enrollment: { enrollmentOpen: "yes", maxMembers: 100 } }],
    ["purchase blocker", { purchaseBlockedReason: "unknown_blocker" }],
  ])("rejects malformed optional %s data", (_label, malformedFields) => {
    expect(
      isGoGoPassSubscriptionStatus({
        allowedProductIds: ["gogopass_monthly"],
        appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
        enabled: true,
        entitlementId: "gogopass",
        isActive: false,
        status: "none",
        ...malformedFields,
      }),
    ).toBe(false);
  });

  it.each([
    "http://billing.example/manage",
    "https://user:password@billing.example/manage",
    "javascript:alert(1)",
  ])("rejects an unsafe GoGoPass management URL: %s", (managementUrl) => {
    expect(
      isGoGoPassSubscriptionStatus({
        allowedProductIds: ["gogopass_monthly"],
        appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
        enabled: true,
        entitlementId: "gogopass",
        isActive: true,
        managementUrl,
        status: "active",
      }),
    ).toBe(false);
  });

  it("rejects an unsafe management URL even while GoGoPass is disabled", () => {
    expect(
      isGoGoPassSubscriptionStatus({
        enabled: false,
        managementUrl: "javascript:alert(1)",
        status: "disabled",
      }),
    ).toBe(false);
  });

  it.each([
    ["product allowlist", { allowedProductIds: ["gogopass_monthly", 49] }],
    ["app user ID", { appUserId: 49 }],
    ["entitlement ID", { entitlementId: 49 }],
    ["active flag", { isActive: "yes" }],
    ["verification timestamp", { lastVerifiedAt: "not-a-date" }],
    ["product ID", { productId: 49 }],
    ["store", { store: 49 }],
    ["renewal flag", { willRenew: "no" }],
  ])(
    "rejects malformed disabled-response %s data",
    (_label, malformedFields) => {
      expect(
        isGoGoPassSubscriptionStatus({
          enabled: false,
          status: "disabled",
          ...malformedFields,
        }),
      ).toBe(false);
    },
  );
});

describe("mapSubscriptionStatus", () => {
  it("given active or trialing > then isActive", () => {
    expect(
      mapSubscriptionStatus({ enabled: true, status: "active" }).isActive,
    ).toBe(true);
    expect(
      mapSubscriptionStatus({ enabled: true, status: "trialing" }).isActive,
    ).toBe(true);
  });

  it("given disabled, none, or canceled > then not active", () => {
    expect(
      mapSubscriptionStatus({ enabled: false, status: "disabled" }).isActive,
    ).toBe(false);
    expect(
      mapSubscriptionStatus({ enabled: true, status: "none" }).isActive,
    ).toBe(false);
    expect(
      mapSubscriptionStatus({ enabled: true, status: "canceled" }).isActive,
    ).toBe(false);
  });
});
