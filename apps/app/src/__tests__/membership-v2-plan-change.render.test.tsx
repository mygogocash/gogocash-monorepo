import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Device locale is not under test (same seam as the other screen render tests).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({
  useGoGoPassPurchase: vi.fn(),
}));

const { platform, readOffering } = vi.hoisted(() => ({
  platform: { os: "android" as "android" | "ios" | "web" },
  readOffering: vi.fn(),
}));
vi.mock("@mobile/screens/v2/membership/membershipOfferingReader", () => ({
  readMembershipStoreOffering: readOffering,
}));
// The store scope is what differs per platform. Swapping only the screen's
// platform resolver keeps the rest of the shell on react-native-web.
vi.mock("@mobile/screens/v2/membership/membershipPaywallModel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/screens/v2/membership/membershipPaywallModel")>()),
  resolveMembershipPlatform: () => platform.os,
}));
// Market chrome settled with GoGoPass live; the value preview is a paywall
// input only (never for a member).
// The market answered feature.gogopass "live" (a real answer, not the
// compiled default).
vi.mock("@mobile/billing/useGoGoPassChromeAnswer", () => ({
  useGoGoPassChromeAnswer: () => ({ gogopass: "live", settled: true }),
}));
vi.mock("@mobile/billing/useGoGoPassValuePreview", () => ({
  useGoGoPassValuePreview: () => ({ preview: null, settled: true }),
}));

import { Linking } from "react-native";
import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import type {
  MembershipStoreOffering,
  MembershipStorePlan,
} from "@mobile/screens/v2/membership/membershipOffering";
import { MembershipV2Screen } from "@mobile/screens/v2/membership/MembershipV2Screen";

/*
 * Slice B3 on the real /membership screen: an active member switches between
 * monthly and yearly through a confirm sheet, in the store that sold the
 * subscription. The purchase hook is mocked; its rules are tested elsewhere.
 */

type PurchaseHook = ReturnType<typeof useGoGoPassPurchase>;

const MONTHLY: MembershipStorePlan = {
  currencyCode: "THB",
  period: "monthly",
  priceMicros: 49_000_000,
  priceString: "฿49.00",
  productId: "gogopass_monthly_thb_v2",
  trial: null,
};
const ANNUAL: MembershipStorePlan = {
  currencyCode: "THB",
  period: "annual",
  priceMicros: 490_000_000,
  priceString: "฿490.00",
  productId: "gogopass_annual_thb_v2",
  trial: null,
};
const OFFERING: MembershipStoreOffering = { annual: ANNUAL, monthly: MONTHLY };

function activeStatus(overrides: Partial<GoGoPassSubscriptionStatus> = {}): GoGoPassSubscriptionStatus {
  return {
    allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
    appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    benefits: {
      active: true,
      questBoostPercent: 20,
      ratingBoostPercent: 20,
      withdrawFeeWaiverCapThb: 20,
      withdrawFeeWaiversPerMonth: 2,
    },
    currentPeriodEnd: "2026-10-27T05:00:00.000Z",
    enabled: true,
    entitlementId: "gogopass",
    isActive: true,
    periodType: "normal",
    planChange: { allowed: true },
    productId: "gogopass_monthly_thb_v2",
    status: "active",
    store: "play_store",
    willRenew: true,
    ...overrides,
  };
}

const changePlanWithOutcome = vi.fn<PurchaseHook["changePlanWithOutcome"]>(async () => "changed");
const preparePaywall = vi.fn<PurchaseHook["preparePaywall"]>(async () => true);
const reconcile = vi.fn<PurchaseHook["reconcile"]>(async () => undefined);
const manageSubscription = vi.fn<PurchaseHook["manageSubscription"]>(async () => true);

function hook(overrides: Partial<PurchaseHook> = {}): PurchaseHook {
  return {
    canPurchase: false,
    changePlanWithOutcome,
    errorCode: null,
    manageSubscription,
    paywallReady: true,
    phase: "ready",
    preparePaywall,
    purchase: vi.fn(async () => true),
    purchaseWithOutcome: vi.fn(async () => "active" as const),
    reconcile,
    refresh: vi.fn(async () => undefined),
    restore: vi.fn(async () => true),
    restoreCapable: false,
    status: activeStatus(),
    supportsManageSubscription: true,
    supportsPlanChange: true,
    supportsRestore: false,
    unavailableReason: "already_active",
    ...overrides,
  };
}

function useHook(overrides: Partial<PurchaseHook> = {}) {
  vi.mocked(useGoGoPassPurchase).mockReturnValue(hook(overrides));
}

beforeEach(() => {
  vi.clearAllMocks();
  // GoGoPass fails closed (brief section 9): only "1" renders /membership.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  readOffering.mockResolvedValue(OFFERING);
  platform.os = "android";
  useHook();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

async function openSheet() {
  render(createElement(MembershipV2Screen));
  const action = await screen.findByTestId("membership-v2-plan-change-action");
  fireEvent.click(action);
  return screen.findByTestId("membership-v2-plan-change-sheet");
}

describe("MembershipV2Screen > plan change offer", () => {
  it("offers a monthly member the yearly plan at the store price, with the store-price saving", async () => {
    render(createElement(MembershipV2Screen));

    const action = await screen.findByTestId("membership-v2-plan-change-action");
    expect(action.textContent).toBe("Switch to yearly · ฿490.00/year");
    expect(screen.getByText("Your plan: Monthly")).toBeTruthy();
    expect(screen.getByTestId("membership-v2-plan-change-savings").textContent).toBe(
      "Save ฿98.00 vs 12 monthly payments",
    );
    expect(preparePaywall).toHaveBeenCalledTimes(1);
    expect(readOffering).toHaveBeenCalledWith({
      allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
    });
    // Still the manage view: no checkout for someone already paying.
    expect(screen.getByTestId("membership-v2-active")).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
  });

  it("shows nothing about plan change and reads no prices when the build cannot switch plans", () => {
    useHook({ supportsPlanChange: false });
    render(createElement(MembershipV2Screen));

    expect(screen.queryByTestId("membership-v2-plan-change")).toBeNull();
    expect(readOffering).not.toHaveBeenCalled();
    expect(screen.getByText("Manage subscription")).toBeTruthy();
  });

  it("offers a yearly member the monthly plan from the renewal date", async () => {
    useHook({ status: activeStatus({ productId: "gogopass_annual_thb_v2" }) });
    render(createElement(MembershipV2Screen));

    const action = await screen.findByTestId("membership-v2-plan-change-action");
    expect(action.textContent).toBe("Switch to monthly · ฿49.00/month");
    fireEvent.click(action);
    const sheet = await screen.findByTestId("membership-v2-plan-change-sheet");
    expect(sheet.textContent).toContain(
      "You keep your yearly plan until 27 Oct 2026. Your monthly plan starts after that.",
    );
    expect(screen.getByTestId("membership-v2-plan-change-confirm").textContent).toBe(
      "Switch to monthly",
    );
  });

  it("shows a switch the store already scheduled instead of another offer", async () => {
    useHook({
      status: activeStatus({
        planChange: {
          allowed: false,
          effectiveAt: "2026-10-27T05:00:00.000Z",
          pendingProductId: "gogopass_monthly_thb_v2",
        },
        productId: "gogopass_annual_thb_v2",
      }),
    });
    render(createElement(MembershipV2Screen));

    expect((await screen.findByTestId("membership-v2-plan-change-note")).textContent).toBe(
      "Switches to monthly on 27 Oct 2026.",
    );
    expect(screen.queryByTestId("membership-v2-plan-change-action")).toBeNull();
  });
});

describe("MembershipV2Screen > cross-store plan change", () => {
  it("names the other platform's store and opens no store sheet", () => {
    useHook({
      status: activeStatus({
        managementUrl: "https://apps.apple.com/account/subscriptions",
        store: "app_store",
      }),
    });
    render(createElement(MembershipV2Screen));

    expect(screen.getByTestId("membership-v2-plan-change-note").textContent).toBe(
      "Switch between monthly and yearly in App Store.",
    );
    expect(screen.queryByTestId("membership-v2-plan-change-action")).toBeNull();
    expect(readOffering).not.toHaveBeenCalled();
  });

  it.each(["android", "ios"] as const)(
    "on %s, gives a Web Billing subscriber an unlinked note and no way out to the web page (no steering)",
    (os) => {
      platform.os = os;
      const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
      useHook({
        status: activeStatus({ managementUrl: "https://pay.rev.cat/manage/abc", store: "rc_billing" }),
      });
      render(createElement(MembershipV2Screen));

      expect(screen.getByTestId("membership-v2-other-store").textContent).toBe(
        "You're already subscribed on another platform. Manage it there.",
      );
      expect(screen.queryByTestId("membership-v2-manage")).toBeNull();
      expect(screen.queryByTestId("membership-v2-plan-change")).toBeNull();
      expect(screen.queryByText(/Manage subscription/)).toBeNull();
      expect(openURL).not.toHaveBeenCalled();
      expect(readOffering).not.toHaveBeenCalled();
    },
  );
});

describe("MembershipV2Screen > plan change confirm sheet", () => {
  it("states what Google Play will do, with the renewal terms directly before the confirm button", async () => {
    const sheet = await openSheet();

    expect(sheet.textContent).toContain("Switch to yearly?");
    expect(sheet.textContent).toContain(
      "Your yearly plan starts today. Google Play credits the unused time on your monthly plan toward it and shows your next charge date before you confirm.",
    );
    const disclosure = screen.getByTestId("membership-v2-plan-change-disclosure");
    expect(disclosure.textContent).toBe(
      "฿490.00/year. Renews automatically every year until you cancel. Cancel anytime in your Google Play subscriptions, at least 24 hours before renewal.",
    );
    const confirm = screen.getByTestId("membership-v2-plan-change-confirm");
    expect(disclosure.nextElementSibling).toBe(confirm);
    expect(confirm.textContent).toBe("Switch to yearly · ฿490.00/year");
    expect(screen.getByTestId("membership-v2-plan-change-cancel").textContent).toBe("Keep monthly");
    expect(changePlanWithOutcome).not.toHaveBeenCalled();
  });

  it("says an upgrade during the free month ends the trial", async () => {
    useHook({ status: activeStatus({ periodType: "trial" }) });
    const sheet = await openSheet();
    expect(sheet.textContent).toContain("This ends your free trial.");
  });

  it("keeps the current plan when the member chooses to", async () => {
    await openSheet();
    fireEvent.click(screen.getByTestId("membership-v2-plan-change-cancel"));

    await waitFor(() => expect(screen.queryByTestId("membership-v2-plan-change-sheet")).toBeNull());
    expect(changePlanWithOutcome).not.toHaveBeenCalled();
  });

  it("switches after confirmation and reports the store's answer", async () => {
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-plan-change-confirm"));
    });

    expect(changePlanWithOutcome).toHaveBeenCalledWith("annual");
    expect(screen.queryByTestId("membership-v2-plan-change-sheet")).toBeNull();
    expect(screen.getByTestId("membership-v2-plan-change-outcome").textContent).toContain(
      "You're now on the yearly plan.",
    );
  });

  it("reports a scheduled downgrade with its date", async () => {
    changePlanWithOutcome.mockResolvedValueOnce("scheduled");
    useHook({ status: activeStatus({ productId: "gogopass_annual_thb_v2" }) });
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-plan-change-confirm"));
    });

    expect(changePlanWithOutcome).toHaveBeenCalledWith("monthly");
    expect(screen.getByTestId("membership-v2-plan-change-outcome").textContent).toContain(
      "Your plan switches to monthly on 27 Oct 2026.",
    );
  });

  it("says so plainly when the member closes the store sheet", async () => {
    changePlanWithOutcome.mockResolvedValueOnce("cancelled");
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-plan-change-confirm"));
    });

    expect(screen.getByTestId("membership-v2-plan-change-outcome").textContent).toContain(
      "Plan change cancelled. Your current plan stays the same.",
    );
  });

  it("asks for a status check while the change is still being confirmed", async () => {
    changePlanWithOutcome.mockResolvedValueOnce("confirming");
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-plan-change-confirm"));
    });

    const outcome = screen.getByTestId("membership-v2-plan-change-outcome");
    expect(outcome.textContent).toContain("We're still confirming it.");
    await act(async () => {
      fireEvent.click(screen.getByText("Check membership status"));
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("explains a Play payment that is still clearing in plan-change words", async () => {
    changePlanWithOutcome.mockImplementationOnce(async () => {
      useHook({ errorCode: "payment_pending", phase: "error" });
      return "error";
    });
    const { rerender } = render(createElement(MembershipV2Screen));
    fireEvent.click(await screen.findByTestId("membership-v2-plan-change-action"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-plan-change-confirm"));
    });
    rerender(createElement(MembershipV2Screen));

    expect(screen.getByTestId("membership-v2-notice").textContent).toContain(
      "Payment pending. We'll switch your plan when it clears.",
    );
    expect(screen.queryByText("Could not start GoGoPass checkout. Please try again.")).toBeNull();
  });
});
