import { createElement, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Pull-to-refresh on /membership while a billing operation runs. The refresh
 * re-reads the status and reloads the store offering, and reloading the
 * offering re-prepares the store SDK. Doing that mid-checkout collides with
 * the purchase's own SDK configuration (the native client refuses a purchase
 * while a configuration is pending, which surfaces as a failed checkout) and
 * swaps the plan card for a closed state under the member's thumb. While an
 * operation runs, a pull must leave both alone.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const h = vi.hoisted(() => ({
  onRefresh: null as null | (() => Promise<unknown> | unknown),
  readOffering: vi.fn(),
}));

vi.mock("@mobile/components/AccountPageShell", () => ({
  AccountPageShell: ({
    children,
    onRefresh,
  }: {
    children: ReactNode;
    onRefresh?: () => Promise<unknown> | unknown;
  }) => {
    h.onRefresh = onRefresh ?? null;
    return children;
  },
}));
vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({ useGoGoPassPurchase: vi.fn() }));
vi.mock("@mobile/screens/v2/membership/membershipOfferingReader", () => ({
  readMembershipStoreOffering: h.readOffering,
}));
vi.mock("@mobile/billing/useGoGoPassValuePreview", () => ({
  useGoGoPassValuePreview: () => ({ preview: null, settled: true }),
}));
// The market answered feature.gogopass "live" (a real answer, not the
// compiled default).
vi.mock("@mobile/billing/useGoGoPassChromeAnswer", () => ({
  useGoGoPassChromeAnswer: () => ({ gogopass: "live", settled: true }),
}));

import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import type { MembershipStoreOffering } from "@mobile/screens/v2/membership/membershipOffering";
import { MembershipV2Screen } from "@mobile/screens/v2/membership/MembershipV2Screen";

type PurchaseHook = ReturnType<typeof useGoGoPassPurchase>;

const OFFERING: MembershipStoreOffering = {
  annual: null,
  monthly: {
    currencyCode: "THB",
    period: "monthly",
    priceMicros: 49_000_000,
    priceString: "฿49.00",
    productId: "gogopass_monthly_thb_v2",
    trial: null,
  },
};

const STATUS: GoGoPassSubscriptionStatus = {
  allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
  appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
  enabled: true,
  entitlementId: "gogopass",
  enrollment: { enrollmentOpen: true, maxMembers: 100 },
  isActive: false,
  status: "none",
};

const preparePaywall = vi.fn<PurchaseHook["preparePaywall"]>(async () => true);
const refresh = vi.fn<PurchaseHook["refresh"]>(async () => undefined);

function useHook(overrides: Partial<PurchaseHook>) {
  vi.mocked(useGoGoPassPurchase).mockReturnValue({
    canPurchase: true,
    changePlanWithOutcome: vi.fn(async () => "changed" as const),
    errorCode: null,
    manageSubscription: vi.fn(async () => true),
    paywallReady: true,
    phase: "ready",
    preparePaywall,
    purchase: vi.fn(async () => true),
    purchaseWithOutcome: vi.fn(async () => "active" as const),
    reconcile: vi.fn(async () => undefined),
    refresh,
    restore: vi.fn(async () => true),
    restoreCapable: false,
    status: STATUS,
    supportsManageSubscription: false,
    supportsPlanChange: false,
    supportsRestore: false,
    unavailableReason: null,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  h.readOffering.mockResolvedValue(OFFERING);
  h.onRefresh = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("pull-to-refresh racing a billing operation", () => {
  it.each(["purchasing", "restoring", "changing_plan", "managing"] as const)(
    "while %s: neither the status nor the store offering is reloaded",
    async (phase) => {
      useHook({});
      const { rerender } = render(createElement(MembershipV2Screen));
      await screen.findByTestId("membership-v2-cta");
      expect(preparePaywall).toHaveBeenCalledTimes(1);

      useHook({ canPurchase: false, phase, unavailableReason: "operation_in_progress" });
      rerender(createElement(MembershipV2Screen));
      await act(async () => {
        await h.onRefresh?.();
      });

      expect(refresh).not.toHaveBeenCalled();
      expect(preparePaywall).toHaveBeenCalledTimes(1);
      expect(h.readOffering).toHaveBeenCalledTimes(1);
      if (phase === "purchasing" || phase === "restoring") {
        // The plan card stays under the open sheet.
        expect(screen.getByTestId("membership-v2-cta")).toBeTruthy();
      }
    },
  );

  it("when idle: a pull re-reads the status and reloads the store offering", async () => {
    useHook({});
    render(createElement(MembershipV2Screen));
    await screen.findByTestId("membership-v2-cta");
    await act(async () => {
      await h.onRefresh?.();
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(preparePaywall).toHaveBeenCalledTimes(2);
    expect(h.readOffering).toHaveBeenCalledTimes(2);
  });
});
