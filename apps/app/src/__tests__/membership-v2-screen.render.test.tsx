import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Linking, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Device locale is not under test (same seam as the other screen render tests).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({
  useGoGoPassPurchase: vi.fn(),
}));

const { chromeAnswer, readOffering, requestPrompt, useValuePreview } = vi.hoisted(() => ({
  chromeAnswer: vi.fn(),
  readOffering: vi.fn(),
  requestPrompt: vi.fn(() => 1),
  useValuePreview: vi.fn(),
}));
vi.mock("@mobile/screens/v2/membership/membershipOfferingReader", () => ({
  readMembershipStoreOffering: readOffering,
}));
vi.mock("@mobile/legal/legalAcceptanceRecheck", () => ({
  requestLegalAcceptancePrompt: requestPrompt,
}));
// The market's own feature.gogopass answer (network or last good, null when
// there is none) and the A5 value preview are the screen's two other inputs;
// the shell keeps the real chrome hook.
vi.mock("@mobile/billing/useGoGoPassChromeAnswer", () => ({
  useGoGoPassChromeAnswer: chromeAnswer,
}));
vi.mock("@mobile/billing/useGoGoPassValuePreview", () => ({
  useGoGoPassValuePreview: useValuePreview,
}));

import { router } from "expo-router";
import { resolveAppChrome, type GoGoPassValuePreview } from "@gogocash/contracts";
import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import type {
  MembershipStoreOffering,
  MembershipStorePlan,
} from "@mobile/screens/v2/membership/membershipOffering";
import { MembershipV2Screen } from "@mobile/screens/v2/membership/MembershipV2Screen";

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

function status(overrides: Partial<GoGoPassSubscriptionStatus> = {}): GoGoPassSubscriptionStatus {
  return {
    allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
    appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    benefits: {
      active: false,
      questBoostPercent: 20,
      ratingBoostPercent: 20,
      withdrawFeeWaiverCapThb: 20,
      withdrawFeeWaiversPerMonth: 2,
    },
    enabled: true,
    entitlementId: "gogopass",
    enrollment: { enrollmentOpen: true, maxMembers: 100 },
    isActive: false,
    status: "none",
    ...overrides,
  };
}

const purchaseWithOutcome = vi.fn<PurchaseHook["purchaseWithOutcome"]>(async () => "active");
const preparePaywall = vi.fn<PurchaseHook["preparePaywall"]>(async () => true);
const reconcile = vi.fn<PurchaseHook["reconcile"]>(async () => undefined);
const refresh = vi.fn<PurchaseHook["refresh"]>(async () => undefined);
const restore = vi.fn<PurchaseHook["restore"]>(async () => true);
const manageSubscription = vi.fn<PurchaseHook["manageSubscription"]>(async () => true);

function hook(overrides: Partial<PurchaseHook> = {}): PurchaseHook {
  return {
    canPurchase: true,
    changePlanWithOutcome: vi.fn(async () => "changed" as const),
    errorCode: null,
    manageSubscription,
    paywallReady: false,
    phase: "ready",
    preparePaywall,
    purchase: vi.fn(async () => true),
    purchaseWithOutcome,
    reconcile,
    refresh,
    restore,
    restoreCapable: false,
    status: status(),
    supportsManageSubscription: false,
    supportsPlanChange: false,
    supportsRestore: false,
    unavailableReason: null,
    ...overrides,
  };
}

function useHook(overrides: Partial<PurchaseHook> = {}) {
  vi.mocked(useGoGoPassPurchase).mockReturnValue(hook(overrides));
}

const activeStatus = (overrides: Partial<GoGoPassSubscriptionStatus> = {}) =>
  status({
    benefits: {
      active: true,
      questBoostPercent: 20,
      ratingBoostPercent: 20,
      withdrawFeeWaiverCapThb: 20,
      withdrawFeeWaiversPerMonth: 2,
    },
    currentPeriodEnd: "2026-10-27T05:00:00.000Z",
    isActive: true,
    managementUrl: "https://pay.rev.cat/manage/abc",
    periodType: "normal",
    status: "active",
    store: "rc_billing",
    willRenew: true,
    ...overrides,
  });

function chrome(gogopass: "hidden" | "live", settled = true) {
  chromeAnswer.mockReturnValue({ gogopass: settled ? gogopass : null, settled });
}

/**
 * A cold start whose GET /app-chrome failed with no last-good answer. The
 * session chrome would settle on the compiled default (feature.gogopass
 * "live"), but the market never actually answered.
 */
function chromeFetchFailed() {
  expect(resolveAppChrome([], "TH").features.gogopass).toBe("live");
  chromeAnswer.mockReturnValue({ gogopass: null, settled: true });
}

const PREVIEW: GoGoPassValuePreview = {
  currency: "THB",
  questAwardCount: 3,
  questBonusPoints: 340,
  windowDays: 90,
  windowEndAt: "2026-09-27T00:00:00.000Z",
  windowStartAt: "2026-06-29T00:00:00.000Z",
  withdrawFeeSavingsSatang: 6_000,
  withdrawFeeWaiverCount: 3,
};

beforeEach(() => {
  vi.clearAllMocks();
  // GoGoPass fails closed (brief section 9): only "1" renders /membership.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  readOffering.mockResolvedValue(OFFERING);
  requestPrompt.mockReturnValue(1);
  chrome("live");
  useValuePreview.mockReturnValue({ preview: null, settled: true });
  useHook();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("MembershipV2Screen > paywall", () => {
  it("prepares the store and prices the preselected monthly plan from the offering", async () => {
    render(createElement(MembershipV2Screen));

    expect(await screen.findByText("฿49.00")).toBeTruthy();
    expect(preparePaywall).toHaveBeenCalledTimes(1);
    expect(readOffering).toHaveBeenCalledWith({
      allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
    });
    expect(screen.getByText("per month")).toBeTruthy();
    expect(screen.getByTestId("membership-v2-price").getAttribute("aria-label")).toBe(
      "฿49.00 per month",
    );
    expect(screen.getByTestId("membership-v2-disclosure").textContent).toBe(
      "฿49.00/month. Renews automatically every month until you cancel. Cancel anytime from Manage subscription.",
    );
    expect(screen.getByText("Subscribe · ฿49.00/month")).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-savings")).toBeNull();
  });

  it("puts the disclosure directly before the CTA, so focus reaches the terms first", async () => {
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");
    const disclosure = screen.getByTestId("membership-v2-disclosure");
    const cta = screen.getByTestId("membership-v2-cta");
    expect(disclosure.compareDocumentPosition(cta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(disclosure.nextElementSibling).toBe(cta);
  });

  it("states the benefits with their caps from the server config", async () => {
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");
    expect(
      screen.getByText("2 withdrawal-fee waivers a month, up to ฿20 each (Thai baht withdrawals)"),
    ).toBeTruthy();
    expect(screen.getByText("+20% points on eligible Quests")).toBeTruthy();
    expect(screen.getByText("+20% boost on My Rating Score")).toBeTruthy();
  });

  it("switches to yearly with the saving computed from store prices, then buys that plan", async () => {
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");

    fireEvent.click(screen.getByText("Yearly"));
    expect(screen.getByText("฿490.00")).toBeTruthy();
    expect(screen.getByText("Save ฿98.00 vs 12 monthly payments")).toBeTruthy();
    expect(screen.getByTestId("membership-v2-disclosure").textContent).toContain(
      "Renews automatically every year",
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-cta"));
    });
    expect(purchaseWithOutcome).toHaveBeenCalledWith("annual");
  });

  it("buys the monthly plan by default and welcomes the member once active", async () => {
    const { rerender } = render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");

    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-cta"));
    });
    expect(purchaseWithOutcome).toHaveBeenCalledWith("monthly");

    useHook({ canPurchase: false, status: activeStatus(), unavailableReason: "already_active" });
    rerender(createElement(MembershipV2Screen));
    expect(screen.getByText("GoGoPass is active")).toBeTruthy();
    expect(
      screen.getByText(
        "Welcome to GoGoPass! Your withdrawal-fee waivers apply automatically on Thai baht withdrawals.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
  });

  it("follows the store when it reprices, never a literal", async () => {
    readOffering.mockResolvedValue({
      annual: null,
      monthly: { ...MONTHLY, priceMicros: 59_000_000, priceString: "฿59.00" },
    });
    render(createElement(MembershipV2Screen));
    expect(await screen.findByText("Subscribe · ฿59.00/month")).toBeTruthy();
    expect(screen.queryByText(/฿49/)).toBeNull();
    // One plan offered: no toggle to a plan the store does not sell.
    expect(screen.queryByText("Yearly")).toBeNull();
  });

  it("shows the free month and its timeline only for an eligible member, with no waiver count the server did not grant", async () => {
    readOffering.mockResolvedValue({
      annual: ANNUAL,
      monthly: { ...MONTHLY, trial: { period: { iso: "P1M", unit: "M", value: 1 } } },
    });
    render(createElement(MembershipV2Screen));

    expect(await screen.findByText("Start free month")).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Your free month starts")).toBeTruthy();
    // No trialFeeWaiverAllowance on a non-member's status: no promise.
    expect(screen.queryByTestId("membership-v2-trial-note")).toBeNull();
    expect(screen.getByTestId("membership-v2-disclosure").textContent).toBe(
      "Free for 1 month, then ฿49.00/month. Renews automatically every month until you cancel. Cancel anytime from Manage subscription.",
    );
    // The reminder step stays hidden until the reminder job ships.
    expect(screen.queryByText("We'll remind you before your trial ends")).toBeNull();
  });

  it("with a store trial, says the monthly benefits start with the first paid month", async () => {
    readOffering.mockResolvedValue({
      annual: ANNUAL,
      monthly: { ...MONTHLY, trial: { period: { iso: "P1M", unit: "M", value: 1 } } },
    });
    render(createElement(MembershipV2Screen));
    await screen.findByText("Start free month");

    const benefits = screen.getByTestId("membership-v2-benefits").textContent ?? "";
    expect(benefits).toContain("Monthly benefits start with your first paid month.");
    expect(benefits).toContain(
      "2 withdrawal-fee waivers a month, up to ฿20 each (Thai baht withdrawals)",
    );
  });

  it("without a store trial, the benefits carry no paid-month note", async () => {
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");
    expect(screen.getByTestId("membership-v2-benefits").textContent).not.toContain(
      "first paid month",
    );
  });

  it("keeps Terms of Use and Privacy Notice beside the CTA", async () => {
    const push = vi.spyOn(router, "push");
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");

    fireEvent.click(screen.getByText("Terms of Use"));
    fireEvent.click(screen.getByText("Privacy Notice"));
    expect(push).toHaveBeenNthCalledWith(1, "/terms-of-service");
    expect(push).toHaveBeenNthCalledWith(2, "/privacy-notice");
    // Web Billing has no restore.
    expect(screen.queryByText("Restore purchases")).toBeNull();
  });

  it("offers restore where the store supports it", async () => {
    useHook({ restoreCapable: true, supportsRestore: true });
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");

    await act(async () => {
      fireEvent.click(screen.getByText("Restore purchases"));
    });
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it("keeps Restore in place, disabled and saying Restoring…, while a restore runs, and leaves the plan CTA's label alone", async () => {
    const { rerender } = render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");
    // The hook clears supportsRestore while any operation is busy; the
    // capability flag does not, so the link must not unmount under focus.
    useHook({
      canPurchase: false,
      phase: "restoring",
      restoreCapable: true,
      supportsRestore: false,
      unavailableReason: "operation_in_progress",
    });
    rerender(createElement(MembershipV2Screen));

    const link = screen.getByTestId("membership-v2-legal-restore");
    expect(link.textContent).toBe("Restoring…");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    const cta = screen.getByTestId("membership-v2-cta");
    expect(cta.textContent).toBe("Subscribe · ฿49.00/month");
    expect(cta.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("Starting secure checkout…")).toBeNull();
  });

  it("keeps Restore visible but disabled while checkout runs", async () => {
    const { rerender } = render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");
    useHook({
      canPurchase: false,
      phase: "purchasing",
      restoreCapable: true,
      supportsRestore: false,
      unavailableReason: "operation_in_progress",
    });
    rerender(createElement(MembershipV2Screen));

    const link = screen.getByTestId("membership-v2-legal-restore");
    expect(link.textContent).toBe("Restore purchases");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("membership-v2-cta").textContent).toBe("Starting secure checkout…");
  });

  it("shows the personal value card from the member's real history (A5)", async () => {
    useValuePreview.mockReturnValue({ preview: PREVIEW, settled: true });
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");

    expect(
      screen.getByText(
        "In the last 90 days GoGoPass would have saved you ฿60 in withdrawal fees and added 340 Quest points.",
      ),
    ).toBeTruthy();
    // Asked only for a member who can buy, once the store prices are up.
    expect(useValuePreview).toHaveBeenLastCalledWith(true);
  });

  it("shows no value card without a preview (none, malformed or failed)", async () => {
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");
    expect(screen.queryByTestId("membership-v2-value")).toBeNull();
  });

  it("never asks for the value preview when the member cannot buy", () => {
    useHook({ canPurchase: false, status: activeStatus(), unavailableReason: "already_active" });
    render(createElement(MembershipV2Screen));
    expect(useValuePreview).toHaveBeenCalled();
    expect(useValuePreview.mock.calls.every(([enabled]) => enabled === false)).toBe(true);
  });
});

describe("MembershipV2Screen > states", () => {
  it("shows a skeleton and no checkout while the status loads", () => {
    useHook({ canPurchase: false, phase: "loading", status: null, unavailableReason: "status_loading" });
    render(createElement(MembershipV2Screen));
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    expect(screen.getByLabelText("Checking your GoGoPass status…")).toBeTruthy();
    expect(readOffering).not.toHaveBeenCalled();
  });

  it("offers a retry when the store cannot be prepared", async () => {
    preparePaywall.mockResolvedValueOnce(false);
    render(createElement(MembershipV2Screen));

    expect(
      await screen.findByText("We couldn't load GoGoPass prices from the store. Please try again."),
    ).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByText("Try again"));
    });
    expect(await screen.findByText("฿49.00")).toBeTruthy();
    expect(preparePaywall).toHaveBeenCalledTimes(2);
  });

  it("offers a status retry when the status could not be read", async () => {
    useHook({ canPurchase: false, errorCode: "status_error", phase: "error", status: null, unavailableReason: "status_error" });
    render(createElement(MembershipV2Screen));
    await act(async () => {
      fireEvent.click(screen.getByText("Try again"));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["not_in_region", "GoGoPass is only available in Thailand for now."],
    ["sales_closed", "New GoGoPass sign-ups are paused right now. Please check back later."],
    ["unavailable", "Online checkout isn't available right now. Please try again later."],
  ] as const)("admission %s closes checkout with its reason", (reason, message) => {
    useHook({
      canPurchase: false,
      status: status({ admissionReason: reason, purchaseBlockedReason: "tier_unavailable" }),
      unavailableReason: "billing_unavailable",
    });
    render(createElement(MembershipV2Screen));
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    expect(preparePaywall).not.toHaveBeenCalled();
  });

  it("routes a terms re-acceptance to the Terms prompt, and says so when it cannot open", () => {
    useHook({
      canPurchase: false,
      status: status({ admissionReason: "terms_required", purchaseBlockedReason: "tier_unavailable" }),
      unavailableReason: "billing_unavailable",
    });
    render(createElement(MembershipV2Screen));

    fireEvent.click(screen.getByText("Review Terms"));
    expect(requestPrompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("We could not open the Terms right now. Please try again in a moment.")).toBeNull();

    requestPrompt.mockReturnValue(0);
    fireEvent.click(screen.getByText("Review Terms"));
    expect(
      screen.getByText("We could not open the Terms right now. Please try again in a moment."),
    ).toBeTruthy();
  });

  it("a cancelled store sheet leaves checkout open with a neutral line and no code", async () => {
    useHook({ errorCode: "purchase_cancelled" });
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");
    expect(
      screen.getByText("Purchase cancelled. You can try again whenever you're ready."),
    ).toBeTruthy();
    expect(screen.queryByText(/Error code/)).toBeNull();
    expect(screen.getByTestId("membership-v2-cta")).toBeTruthy();
  });

  it("a failed store outcome shows only its own notice and the status check", async () => {
    useHook({
      canPurchase: false,
      errorCode: "purchase_failed",
      phase: "error",
      unavailableReason: "status_error",
    });
    render(createElement(MembershipV2Screen));
    expect(
      screen.getByText(
        "We couldn't confirm whether the store completed this purchase. Check membership status before trying again.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Error code: purchase_failed")).toBeTruthy();
    expect(
      screen.queryByText("Online checkout isn't available right now. Please try again later."),
    ).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-check-status"));
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("an unconfirmed purchase asks for a status check", async () => {
    useHook({ errorCode: "entitlement_pending" });
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00");
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-check-status"));
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
});

describe("MembershipV2Screen > manage view", () => {
  it("opens the verified Web Billing manage page for a web subscriber", async () => {
    const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    useHook({ canPurchase: false, status: activeStatus(), unavailableReason: "already_active" });
    render(createElement(MembershipV2Screen));

    expect(screen.getByText("Renews on 27 Oct 2026.")).toBeTruthy();
    expect(screen.getByText("Your GoGoPass benefits are ready.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText("Manage subscription"));
    });
    expect(openURL).toHaveBeenCalledWith("https://pay.rev.cat/manage/abc");
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    expect(readOffering).not.toHaveBeenCalled();
  });

  it("names the other platform's store instead of linking to it", () => {
    useHook({
      canPurchase: false,
      status: activeStatus({ managementUrl: "https://apps.apple.com/account/subscriptions", store: "app_store" }),
      unavailableReason: "already_active",
    });
    render(createElement(MembershipV2Screen));
    expect(screen.getByTestId("membership-v2-other-store").textContent).toBe(
      "You're subscribed through App Store. Manage it there.",
    );
    expect(screen.queryByText("Manage subscription")).toBeNull();
  });

  it("shows a billing issue and paused benefits with a status check", async () => {
    useHook({
      canPurchase: false,
      status: activeStatus({
        benefits: {
          active: false,
          questBoostPercent: 20,
          ratingBoostPercent: 20,
          withdrawFeeWaiverCapThb: 20,
          withdrawFeeWaiversPerMonth: 2,
        },
        billingIssue: true,
      }),
      unavailableReason: "already_active",
    });
    render(createElement(MembershipV2Screen));
    expect(screen.getByText("Payment issue")).toBeTruthy();
    expect(
      screen.getByText(
        "We couldn't renew your GoGoPass. Update your payment from Manage subscription to keep your benefits.",
      ),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-check-status"));
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
});

describe("MembershipV2Screen > App Review sandbox and stale verification", () => {
  const benefitsOff = {
    active: false,
    questBoostPercent: 20,
    ratingBoostPercent: 20,
    withdrawFeeWaiverCapThb: 20,
    withdrawFeeWaiversPerMonth: 2,
  };

  it("a just-verified membership with benefits off reads as active, with no status-check loop", () => {
    // The reviewer sandbox (A6) in a paid period: active, verified moments
    // ago, money benefits hard-off. Checking the status again can never
    // change that. (A trial in the same state has its own line, below.)
    useHook({
      canPurchase: false,
      status: activeStatus({
        benefits: benefitsOff,
        lastVerifiedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
      unavailableReason: "already_active",
    });
    render(createElement(MembershipV2Screen));

    expect(screen.getByText("GoGoPass is active")).toBeTruthy();
    expect(
      screen.getByText(
        "Your GoGoPass subscription is active. Its benefits don't apply to this account (for example, a store test account).",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/paused while we verify/)).toBeNull();
    expect(screen.queryByTestId("membership-v2-check-status")).toBeNull();
  });

  it("a just-verified free trial the trial policy grants nothing says benefits don't apply during the trial, with no status check", () => {
    // 2+ net refunds, trial benefits switched off, or the reviewer sandbox on
    // a store trial: the server sends benefits off with allowance 0.
    useHook({
      canPurchase: false,
      status: activeStatus({
        benefits: benefitsOff,
        lastVerifiedAt: new Date(Date.now() - 60_000).toISOString(),
        periodType: "trial",
        trialFeeWaiverAllowance: 0,
      }),
      unavailableReason: "already_active",
    });
    render(createElement(MembershipV2Screen));

    expect(screen.getByText("GoGoPass is active")).toBeTruthy();
    expect(
      screen.getByText("GoGoPass benefits don't apply during this free trial."),
    ).toBeTruthy();
    expect(screen.queryByText("Your GoGoPass benefits are ready.")).toBeNull();
    expect(screen.queryByText(/store test account/)).toBeNull();
    expect(screen.queryByText(/paused while we verify/)).toBeNull();
    expect(screen.queryByTestId("membership-v2-check-status")).toBeNull();
  });

  it("a stale verification keeps the paused line and the status check", async () => {
    useHook({
      canPurchase: false,
      status: activeStatus({
        benefits: benefitsOff,
        lastVerifiedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      }),
      unavailableReason: "already_active",
    });
    render(createElement(MembershipV2Screen));

    expect(
      screen.getByText(
        "Benefits are paused while we verify your membership. No new benefit will be spent until verification succeeds.",
      ),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-check-status"));
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
});

describe("MembershipV2Screen > app-chrome feature.gogopass gate", () => {
  it("a non-member reached by a deep link sees GoGoPass as not available while the gate is off", () => {
    chrome("hidden");
    render(createElement(MembershipV2Screen));
    expect(
      screen.getByText("Online checkout isn't available right now. Please try again later."),
    ).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-plan")).toBeNull();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    // No store SDK preparation, no offering read, no value preview.
    expect(preparePaywall).not.toHaveBeenCalled();
    expect(readOffering).not.toHaveBeenCalled();
    expect(useValuePreview.mock.calls.every(([enabled]) => enabled === false)).toBe(true);
  });

  it("does not price checkout until the market's answer has settled", async () => {
    chrome("live", false);
    const { rerender } = render(createElement(MembershipV2Screen));
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    expect(preparePaywall).not.toHaveBeenCalled();

    chrome("live", true);
    rerender(createElement(MembershipV2Screen));
    expect(await screen.findByText("฿49.00")).toBeTruthy();
  });

  it("a failed chrome fetch (compiled default only) keeps checkout closed for a non-member", async () => {
    chromeFetchFailed();
    render(createElement(MembershipV2Screen));
    expect(
      screen.getByText("Online checkout isn't available right now. Please try again later."),
    ).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByTestId("membership-v2-plan")).toBeNull();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    expect(preparePaywall).not.toHaveBeenCalled();
    expect(readOffering).not.toHaveBeenCalled();
  });

  it("an active member still reaches the manage view when the chrome fetch failed", () => {
    chromeFetchFailed();
    useHook({ canPurchase: false, status: activeStatus(), unavailableReason: "already_active" });
    render(createElement(MembershipV2Screen));
    expect(screen.getByText("GoGoPass is active")).toBeTruthy();
    expect(screen.getByText("Renews on 27 Oct 2026.")).toBeTruthy();
  });

  it("an active member still reaches the manage view while the gate is off", () => {
    chrome("hidden");
    useHook({ canPurchase: false, status: activeStatus(), unavailableReason: "already_active" });
    render(createElement(MembershipV2Screen));
    expect(screen.getByText("GoGoPass is active")).toBeTruthy();
    expect(screen.getByText("Renews on 27 Oct 2026.")).toBeTruthy();
  });
});

describe("MembershipV2Screen > FAQ (no steering on native)", () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it.each(["ios", "android"] as const)(
    "on %s the FAQ never mentions web subscription billing",
    async (os) => {
      Platform.OS = os;
      render(createElement(MembershipV2Screen));
      await screen.findByText("Billing & membership FAQ");
      expect(screen.queryByText("Does account deletion cancel my subscription?")).toBeNull();
      expect(screen.getByTestId("membership-v2-screen").textContent).not.toMatch(
        /web subscription/i,
      );
      expect(screen.getByText("Can I cancel anytime?")).toBeTruthy();
    },
  );

  it("on the web the FAQ keeps the account-deletion answer", async () => {
    Platform.OS = "web";
    render(createElement(MembershipV2Screen));
    await screen.findByText("Billing & membership FAQ");
    expect(screen.getByText("Does account deletion cancel my subscription?")).toBeTruthy();
  });
});

describe("MembershipV2Screen > rollout flag", () => {
  it('renders nothing (redirect) when EXPO_PUBLIC_ENABLE_GOGOPASS is "0"', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    render(createElement(MembershipV2Screen));
    expect(screen.queryByTestId("membership-v2-screen")).toBeNull();
  });

  it("renders nothing (redirect) when EXPO_PUBLIC_ENABLE_GOGOPASS is unset (fail-closed)", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;
    render(createElement(MembershipV2Screen));
    expect(screen.queryByTestId("membership-v2-screen")).toBeNull();
  });

  it('renders the paywall when EXPO_PUBLIC_ENABLE_GOGOPASS is "1"', async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    render(createElement(MembershipV2Screen));
    await waitFor(() => expect(screen.getByTestId("membership-v2-screen")).toBeTruthy());
  });
});
