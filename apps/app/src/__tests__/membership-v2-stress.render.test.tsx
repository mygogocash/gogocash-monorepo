import { createElement, type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Linking, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Stress pass over the v2 /membership paywall and manage view: taps that
 * land twice before a re-render, every store answer, offerings that are
 * missing, partial or reshuffled, a status from a newer server, the
 * no-steering rule on phones, the LINE MINI App, and analytics that fire
 * once with nothing personal in them. The purchase hook is mocked (its own
 * races are in useGoGoPassPurchase.stress.render.test.tsx), so every tap
 * here reaches the screen's own guards.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const h = vi.hoisted(() => ({
  chromeAnswer: vi.fn(),
  lineRuntime: vi.fn(() => false),
  platform: { os: "web" as "android" | "ios" | "web" },
  readOffering: vi.fn(),
  trackClientEvent: vi.fn(),
  useValuePreview: vi.fn(),
}));

vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({ useGoGoPassPurchase: vi.fn() }));
vi.mock("@mobile/screens/v2/membership/membershipOfferingReader", () => ({
  readMembershipStoreOffering: h.readOffering,
}));
vi.mock("@mobile/legal/legalAcceptanceRecheck", () => ({
  requestLegalAcceptancePrompt: vi.fn(() => 1),
}));
vi.mock("@mobile/billing/useGoGoPassChromeAnswer", () => ({
  useGoGoPassChromeAnswer: h.chromeAnswer,
}));
vi.mock("@mobile/billing/useGoGoPassValuePreview", () => ({
  useGoGoPassValuePreview: h.useValuePreview,
}));
vi.mock("@mobile/account/lineAppSignInCompleteness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/account/lineAppSignInCompleteness")>()),
  detectLineMiniAppRuntime: h.lineRuntime,
}));
vi.mock("@mobile/screens/v2/membership/membershipPaywallModel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/screens/v2/membership/membershipPaywallModel")>()),
  resolveMembershipPlatform: () => h.platform.os,
}));
vi.mock("@mobile/analytics/bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/bus")>()),
  trackClientEvent: h.trackClientEvent,
}));

import type { GoGoPassValuePreview } from "@gogocash/contracts";
import { parseGoGoPassSubscriptionStatus } from "@mobile/api/billingTypes";
import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import type {
  MembershipStoreOffering,
  MembershipStorePlan,
} from "@mobile/screens/v2/membership/membershipOffering";
import { MembershipV2Screen } from "@mobile/screens/v2/membership/MembershipV2Screen";
import { ThemePreferenceOverride } from "@mobile/theme/ThemeProvider";

type PurchaseHook = ReturnType<typeof useGoGoPassPurchase>;

const APP_USER_ID = "57f417c0-61a5-4d02-b699-8d17512c1c45";
const MANAGE_URL = "https://pay.rev.cat/manage/abc";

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
const TRIAL_MONTH = { period: { iso: "P1M", unit: "M" as const, value: 1 } };
const OFFERING: MembershipStoreOffering = { annual: ANNUAL, monthly: MONTHLY };

function status(overrides: Partial<GoGoPassSubscriptionStatus> = {}): GoGoPassSubscriptionStatus {
  return {
    allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
    appUserId: APP_USER_ID,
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
    managementUrl: MANAGE_URL,
    periodType: "normal",
    planChange: { allowed: true },
    productId: "gogopass_monthly_thb_v2",
    status: "active",
    store: "rc_billing",
    willRenew: true,
    ...overrides,
  });

const fns = {
  changePlanWithOutcome: vi.fn<PurchaseHook["changePlanWithOutcome"]>(async () => "changed"),
  manageSubscription: vi.fn<PurchaseHook["manageSubscription"]>(async () => true),
  preparePaywall: vi.fn<PurchaseHook["preparePaywall"]>(async () => true),
  purchaseWithOutcome: vi.fn<PurchaseHook["purchaseWithOutcome"]>(async () => "active"),
  reconcile: vi.fn<PurchaseHook["reconcile"]>(async () => undefined),
  refresh: vi.fn<PurchaseHook["refresh"]>(async () => undefined),
  restore: vi.fn<PurchaseHook["restore"]>(async () => true),
};

function useHook(overrides: Partial<PurchaseHook> = {}) {
  vi.mocked(useGoGoPassPurchase).mockReturnValue({
    canPurchase: true,
    errorCode: null,
    paywallReady: true,
    phase: "ready",
    purchase: vi.fn(async () => true),
    restoreCapable: false,
    status: status(),
    supportsManageSubscription: false,
    supportsPlanChange: false,
    supportsRestore: false,
    unavailableReason: null,
    ...fns,
    ...overrides,
  });
}

function useActiveHook(overrides: Partial<PurchaseHook> = {}) {
  useHook({
    canPurchase: false,
    status: activeStatus(),
    unavailableReason: "already_active",
    ...overrides,
  });
}

function chrome(gogopass: "hidden" | "live", settled = true) {
  h.chromeAnswer.mockReturnValue({ gogopass: settled ? gogopass : null, settled });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function eventsNamed(name: string): unknown[] {
  return h.trackClientEvent.mock.calls.filter(([event]) => event === name).map(([, props]) => props);
}

function screenElement(): ReactElement {
  return createElement(MembershipV2Screen);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  h.platform.os = "web";
  h.lineRuntime.mockReturnValue(false);
  h.readOffering.mockResolvedValue(OFFERING);
  h.useValuePreview.mockReturnValue({ preview: null, settled: true });
  chrome("live");
  useHook();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------

describe("taps that land twice before the re-render", () => {
  it("a double tap on Subscribe starts one purchase and reports one purchase_started", async () => {
    const pending = deferred<"active">();
    fns.purchaseWithOutcome.mockImplementation(() => pending.promise);
    render(screenElement());
    const cta = await screen.findByTestId("membership-v2-cta");

    fireEvent.click(cta);
    fireEvent.click(cta);
    fireEvent.click(cta);

    expect(fns.purchaseWithOutcome).toHaveBeenCalledTimes(1);
    expect(fns.purchaseWithOutcome).toHaveBeenCalledWith("monthly");
    expect(eventsNamed("gogopass_purchase_started")).toEqual([{ period: "monthly", trial: false }]);
    await act(async () => pending.resolve("active"));
  });

  it("a Restore tapped while checkout is in flight never starts", async () => {
    const pending = deferred<"active">();
    fns.purchaseWithOutcome.mockImplementation(() => pending.promise);
    useHook({ restoreCapable: true, supportsRestore: true });
    render(screenElement());
    fireEvent.click(await screen.findByTestId("membership-v2-cta"));
    fireEvent.click(screen.getByTestId("membership-v2-legal-restore"));
    expect(fns.restore).not.toHaveBeenCalled();
    await act(async () => pending.resolve("active"));
  });

  it("a double tap on Restore restores once", async () => {
    const pending = deferred<boolean>();
    fns.restore.mockImplementation(() => pending.promise);
    useHook({ restoreCapable: true, supportsRestore: true });
    render(screenElement());
    const link = await screen.findByTestId("membership-v2-legal-restore");
    fireEvent.click(link);
    fireEvent.click(link);
    expect(fns.restore).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(true));
  });

  it("a double tap on the plan change confirm switches once", async () => {
    h.platform.os = "android";
    const pending = deferred<"changed">();
    fns.changePlanWithOutcome.mockImplementation(() => pending.promise);
    useActiveHook({
      status: activeStatus({ managementUrl: undefined, store: "play_store" }),
      supportsManageSubscription: true,
      supportsPlanChange: true,
    });
    render(screenElement());
    fireEvent.click(await screen.findByTestId("membership-v2-plan-change-action"));
    const confirm = screen.getByTestId("membership-v2-plan-change-confirm");
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(fns.changePlanWithOutcome).toHaveBeenCalledTimes(1);
    expect(fns.changePlanWithOutcome).toHaveBeenCalledWith("annual");
    await act(async () => pending.resolve("changed"));
  });

  it("a double tap on Manage subscription (web) opens the verified page once and reports it once", async () => {
    const opened = deferred<void>();
    const openURL = vi.spyOn(Linking, "openURL").mockImplementation(() => opened.promise);
    useActiveHook();
    render(screenElement());
    const manage = screen.getByTestId("membership-v2-manage");
    fireEvent.click(manage);
    fireEvent.click(manage);
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith(MANAGE_URL);
    await act(async () => opened.resolve());
    expect(eventsNamed("gogopass_manage_opened")).toEqual([{ store: "web" }]);
    openURL.mockRestore();
  });

  it("a double tap on Check membership status checks once", async () => {
    const pending = deferred<void>();
    fns.reconcile.mockImplementation(() => pending.promise);
    useHook({
      canPurchase: false,
      status: status({
        admissionReason: "purchase_reconciliation_pending",
        purchaseBlockedReason: "purchase_reconciliation_pending",
      }),
      unavailableReason: "operation_in_progress",
    });
    render(screenElement());
    const action = screen.getByTestId("membership-v2-state-action");
    fireEvent.click(action);
    fireEvent.click(action);
    expect(fns.reconcile).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve());
  });
});

describe("store answers", () => {
  it.each([
    ["payment_pending", "Payment pending. We'll activate GoGoPass when it clears."],
    [
      "entitlement_pending",
      "The store may have completed your purchase. Membership confirmation is still pending. Check membership status before trying again.",
    ],
    [
      "purchase_failed",
      "We couldn't confirm whether the store completed this purchase. Check membership status before trying again.",
    ],
  ] as const)(
    "%s: no second checkout button, the remedy is a status check",
    async (errorCode, message) => {
      useHook({
        canPurchase: false,
        errorCode,
        phase: "error",
        unavailableReason: "status_error",
      });
      render(screenElement());
      // The last tap was a purchase: the notice speaks for it.
      expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
      expect(screen.getByText(message)).toBeTruthy();
      fireEvent.click(screen.getByTestId("membership-v2-check-status"));
      expect(fns.reconcile).toHaveBeenCalledTimes(1);
    },
  );

  it("a cancelled sheet keeps the plan card and its CTA enabled, with no error code", async () => {
    useHook({ errorCode: "purchase_cancelled" });
    render(screenElement());
    const cta = await screen.findByTestId("membership-v2-cta");
    expect(cta.getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.getByText("Purchase cancelled. You can try again whenever you're ready.")).toBeTruthy();
    expect(screen.queryByText(/Error code/)).toBeNull();
  });
});

describe("offerings that are missing, partial or reshuffled", () => {
  it("no allowlisted package at all: store unavailable with a retry that reloads", async () => {
    h.readOffering.mockResolvedValue({ annual: null, monthly: null });
    render(screenElement());
    await waitFor(() => expect(screen.getByTestId("membership-v2-state-action")).toBeTruthy());
    expect(screen.getByText("We couldn't load GoGoPass prices from the store. Please try again.")).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    h.readOffering.mockResolvedValue(OFFERING);
    fireEvent.click(screen.getByTestId("membership-v2-state-action"));
    expect(await screen.findByTestId("membership-v2-cta")).toBeTruthy();
    expect(h.readOffering).toHaveBeenCalledTimes(2);
  });

  it("the store read throws: store unavailable, never a price", async () => {
    h.readOffering.mockRejectedValue(new Error("offerings fetch failed"));
    render(screenElement());
    await screen.findByText("We couldn't load GoGoPass prices from the store. Please try again.");
    expect(screen.queryByTestId("membership-v2-price")).toBeNull();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
  });

  it("the store could not be prepared for this member: the offering is never read", async () => {
    fns.preparePaywall.mockResolvedValue(false);
    render(screenElement());
    await screen.findByText("We couldn't load GoGoPass prices from the store. Please try again.");
    expect(h.readOffering).not.toHaveBeenCalled();
    fns.preparePaywall.mockResolvedValue(true);
  });

  it("yearly only: no period toggle, the yearly price and CTA, and the purchase buys yearly", async () => {
    h.readOffering.mockResolvedValue({ annual: ANNUAL, monthly: null });
    render(screenElement());
    expect(await screen.findByText("Subscribe · ฿490.00/year")).toBeTruthy();
    expect(screen.queryByText("Monthly")).toBeNull();
    expect(screen.queryByTestId("membership-v2-savings")).toBeNull();
    fireEvent.click(screen.getByTestId("membership-v2-cta"));
    expect(fns.purchaseWithOutcome).toHaveBeenCalledWith("annual");
    await waitFor(() =>
      expect(eventsNamed("gogopass_purchase_started")).toEqual([{ period: "annual", trial: false }]),
    );
  });

  it("the chosen period disappears on reload: the card and the purchase follow what is shown", async () => {
    const { rerender } = render(screenElement());
    await screen.findByText("฿49.00");
    fireEvent.click(screen.getByText("Yearly"));
    expect(screen.getByText("Subscribe · ฿490.00/year")).toBeTruthy();

    // A status refresh narrows the server allowlist; the offering reloads
    // for the new allowlist and yearly is gone.
    h.readOffering.mockResolvedValue({ annual: null, monthly: MONTHLY });
    useHook({ status: status({ allowedProductIds: ["gogopass_monthly_thb_v2"] }) });
    rerender(screenElement());

    expect(await screen.findByText("Subscribe · ฿49.00/month")).toBeTruthy();
    expect(screen.queryByText("Yearly")).toBeNull();
    fireEvent.click(screen.getByTestId("membership-v2-cta"));
    expect(fns.purchaseWithOutcome).toHaveBeenLastCalledWith("monthly");
    expect(eventsNamed("gogopass_purchase_started")).toEqual([{ period: "monthly", trial: false }]);
  });

  it("a trial only on yearly: monthly never promises it; yearly says Start free month and reports trial", async () => {
    h.readOffering.mockResolvedValue({ annual: { ...ANNUAL, trial: TRIAL_MONTH }, monthly: MONTHLY });
    render(screenElement());
    expect(await screen.findByText("Subscribe · ฿49.00/month")).toBeTruthy();
    expect(screen.queryByText("Start free month")).toBeNull();
    expect(screen.queryByTestId("membership-v2-trial")).toBeNull();
    fireEvent.click(screen.getByText("Yearly"));
    expect(screen.getByText("Start free month")).toBeTruthy();
    expect(screen.getByTestId("membership-v2-disclosure").textContent).toMatch(
      /^Free for 1 month, then ฿490\.00\/year\./,
    );
    fireEvent.click(screen.getByTestId("membership-v2-cta"));
    expect(fns.purchaseWithOutcome).toHaveBeenCalledWith("annual");
    expect(eventsNamed("gogopass_purchase_started")).toEqual([{ period: "annual", trial: true }]);
  });

  it("no trial note is shown to a non-member even when a stale allowance rides along", async () => {
    h.readOffering.mockResolvedValue({ annual: ANNUAL, monthly: { ...MONTHLY, trial: TRIAL_MONTH } });
    // The parser drops an allowance outside a trial period; a non-member has none.
    const parsed = parseGoGoPassSubscriptionStatus({ ...status(), trialFeeWaiverAllowance: 1 });
    expect(parsed?.trialFeeWaiverAllowance).toBeUndefined();
    useHook({ status: parsed ?? status() });
    render(screenElement());
    expect(await screen.findByText("Start free month")).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-trial-note")).toBeNull();
    expect(screen.queryByText(/withdrawal-fee waiver, up to/)).toBeNull();
  });
});

describe("a status from a newer server", () => {
  it("an unknown admission code (parsed to unavailable) shows a calm closed state and never prices checkout", () => {
    const parsed = parseGoGoPassSubscriptionStatus({
      ...status(),
      admissionReason: "kyc_required_2027",
      purchaseBlockedReason: "tier_unavailable",
    });
    expect(parsed?.admissionReason).toBe("unavailable");
    useHook({ canPurchase: false, status: parsed!, unavailableReason: "billing_unavailable" });
    render(screenElement());
    expect(screen.getByText("Online checkout isn't available right now. Please try again later.")).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    expect(h.readOffering).not.toHaveBeenCalled();
    expect(h.useValuePreview).toHaveBeenLastCalledWith(false);
  });
});

describe("no steering on phones (brief section 4)", () => {
  for (const os of ["ios", "android"] as const) {
    for (const store of ["rc_billing", "stripe"] as const) {
      it(`${os}, ${store} subscriber: an unlinked note, no Manage button, no website, no plan-change pointer`, () => {
        h.platform.os = os;
        const openURL = vi.spyOn(Linking, "openURL");
        useActiveHook({
          status: activeStatus({ store }),
          supportsManageSubscription: true,
          supportsPlanChange: true,
        });
        const { container } = render(screenElement());
        expect(screen.getByTestId("membership-v2-other-store").textContent).toBe(
          "You're already subscribed on another platform. Manage it there.",
        );
        expect(screen.queryByTestId("membership-v2-manage")).toBeNull();
        expect(screen.queryByTestId("membership-v2-plan-change")).toBeNull();
        const text = container.textContent ?? "";
        expect(text).not.toMatch(/https?:|www\.|website|pay\.rev\.cat|Manage subscription/i);
        const links = Array.from(container.querySelectorAll('[role="link"]')).map(
          (node) => node.textContent,
        );
        expect(links).toEqual(["Terms of Use", "Privacy Notice"]);
        expect(openURL).not.toHaveBeenCalled();
        openURL.mockRestore();
      });
    }
  }

  it("android, web subscriber with a billing issue: store-neutral, no Manage subscription pointer", () => {
    h.platform.os = "android";
    useActiveHook({ status: activeStatus({ billingIssue: true }) });
    const { container } = render(screenElement());
    expect(
      screen.getByText("We couldn't renew your membership. Update your payment to keep your benefits."),
    ).toBeTruthy();
    expect(container.textContent ?? "").not.toMatch(/Manage subscription|website|https?:/i);
  });

  it("ios, Play subscriber: names Google Play, no button, no link", () => {
    h.platform.os = "ios";
    useActiveHook({
      status: activeStatus({ managementUrl: "https://play.google.com/store/account/subscriptions", store: "play_store" }),
      supportsManageSubscription: true,
    });
    render(screenElement());
    expect(screen.getByTestId("membership-v2-other-store").textContent).toBe(
      "You're subscribed through Google Play. Manage it there.",
    );
    expect(screen.queryByTestId("membership-v2-manage")).toBeNull();
  });
});

describe("LINE MINI App", () => {
  it("a non-member sees GoGoPass as not available here: no store, no price, no preview", () => {
    // LINE is a web runtime: the web store client has no restore, so
    // restoreCapable is false there by construction.
    h.lineRuntime.mockReturnValue(true);
    const { container } = render(screenElement());
    expect(
      screen.getByText("GoGoPass isn't available in LINE yet. Open the GoGoCash app to subscribe."),
    ).toBeTruthy();
    expect(fns.preparePaywall).not.toHaveBeenCalled();
    expect(h.readOffering).not.toHaveBeenCalled();
    expect(h.useValuePreview).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    expect(screen.queryByTestId("membership-v2-price")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/Subscribe|Start free|\/month|\/year/);
    expect(eventsNamed("gogopass_paywall_viewed")).toEqual([]);
  });

  it("a paying member is honoured with the manage view, never checkout or store prices", () => {
    h.lineRuntime.mockReturnValue(true);
    useActiveHook({ supportsPlanChange: true });
    render(screenElement());
    expect(screen.getByTestId("membership-v2-active")).toBeTruthy();
    expect(screen.queryByTestId("membership-v2-cta")).toBeNull();
    expect(screen.queryByTestId("membership-v2-plan-change-action")).toBeNull();
    expect(h.readOffering).not.toHaveBeenCalled();
  });
});

describe("analytics", () => {
  const FORBIDDEN = [
    APP_USER_ID,
    "gogopass_monthly_thb_v2",
    "gogopass_annual_thb_v2",
    "฿",
    "49",
    MANAGE_URL,
    "pay.rev.cat",
  ];

  it("paywall_viewed fires once per visit across re-renders, toggles, retries and a late value preview", async () => {
    h.useValuePreview.mockReturnValue({ preview: null, settled: false });
    const { rerender } = render(screenElement());
    await screen.findByText("฿49.00");
    expect(eventsNamed("gogopass_paywall_viewed")).toEqual([]);

    const preview: GoGoPassValuePreview = {
      currency: "THB",
      questAwardCount: 3,
      questBonusPoints: 340,
      windowDays: 90,
      windowEndAt: "2026-09-27T00:00:00.000Z",
      windowStartAt: "2026-06-29T00:00:00.000Z",
      withdrawFeeSavingsSatang: 6_000,
      withdrawFeeWaiverCount: 3,
    };
    h.useValuePreview.mockReturnValue({ preview, settled: true });
    rerender(screenElement());
    fireEvent.click(screen.getByText("Yearly"));
    fireEvent.click(screen.getByText("Yearly"));
    fireEvent.click(screen.getByText("Monthly"));
    rerender(screenElement());

    expect(eventsNamed("gogopass_paywall_viewed")).toEqual([
      { surface: "direct", trial_eligible: false, value_card_shown: true },
    ]);
    // Re-selecting the current period is not a toggle.
    expect(eventsNamed("gogopass_period_toggled")).toEqual([
      { period: "annual" },
      { period: "monthly" },
    ]);
  });

  it("no event payload carries an id, a product, a price or a URL", async () => {
    h.readOffering.mockResolvedValue({ annual: ANNUAL, monthly: { ...MONTHLY, trial: TRIAL_MONTH } });
    render(screenElement());
    fireEvent.click(await screen.findByTestId("membership-v2-cta"));
    await waitFor(() => expect(fns.purchaseWithOutcome).toHaveBeenCalled());
    cleanup();
    const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    useActiveHook();
    render(screenElement());
    fireEvent.click(screen.getByTestId("membership-v2-manage"));
    await waitFor(() => expect(eventsNamed("gogopass_manage_opened")).toHaveLength(1));
    openURL.mockRestore();

    const gogopassEvents = h.trackClientEvent.mock.calls.filter(([name]) =>
      String(name).startsWith("gogopass_"),
    );
    expect(gogopassEvents.length).toBeGreaterThanOrEqual(3);
    const serialized = JSON.stringify(gogopassEvents);
    for (const token of FORBIDDEN) expect(serialized).not.toContain(token);
  });
});

// ---------------------------------------------------------------------------
// 320pt, dark mode, unclamped, readable
// ---------------------------------------------------------------------------

function parseRgb(value: string): [number, number, number, number] | null {
  const match = /rgba?\(([^)]+)\)/.exec(value);
  if (!match) return null;
  const parts = match[1].split(",").map((part) => Number.parseFloat(part.trim()));
  return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}

function luminance([r, g, b]: [number, number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: [number, number, number, number], b: [number, number, number, number]) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function backgroundOf(element: HTMLElement): [number, number, number, number] | null {
  let node: HTMLElement | null = element;
  while (node) {
    const bg = parseRgb(getComputedStyle(node).backgroundColor);
    if (bg && bg[3] > 0) return bg;
    node = node.parentElement;
  }
  return null;
}

/*
 * GoGoPass's own content blocks: prices, disclosure, CTA, notices, dates,
 * trial timeline, benefits, legal links and the manage lines. Shared chrome
 * (section headers, the bottom nav, PillTabs and StatusChip one-word labels)
 * clamps by its own design-system rule and is not this surface's copy.
 */
const CONTENT_BLOCKS = [
  "membership-v2-plan",
  "membership-v2-notice",
  "membership-v2-active",
  "membership-v2-state",
  "membership-v2-trial",
  "membership-v2-value",
  "membership-v2-benefits",
  "membership-v2-legal",
  "membership-v2-plan-change",
];

const same = (a: [number, number, number, number], rgb: [number, number, number]) =>
  a[0] === rgb[0] && a[1] === rgb[1] && a[2] === rgb[2];

/*
 * Two pairs are recorded design-system facts, not this surface's to retune:
 * white on the brand green (the founder's one-green-button rule,
 * on-primary-label.test.ts) and light `muted` (#7F7F7F) on white, pinned at
 * 4.00:1 in theme-token-contrast.test.ts pending a joint web + app change.
 */
function isRecordedException(
  fg: [number, number, number, number],
  bg: [number, number, number, number],
): boolean {
  if (same(bg, [0, 204, 153])) return true;
  return same(fg, [127, 127, 127]);
}

function contentTexts(container: HTMLElement): HTMLElement[] {
  const selector = CONTENT_BLOCKS.map((id) => `[data-testid="${id}"] [dir="auto"]`).join(", ");
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (node) => !node.closest('[role="tablist"]'),
  );
}

function lowContrastTexts(container: HTMLElement): string[] {
  const failures: string[] = [];
  for (const node of contentTexts(container)) {
    const text = node.textContent?.trim();
    if (!text || node.querySelector('[dir="auto"]')) continue;
    const fg = parseRgb(getComputedStyle(node).color);
    const bg = backgroundOf(node);
    if (!fg || !bg || isRecordedException(fg, bg)) continue;
    const ratio = contrast(fg, bg);
    if (ratio < 4.5) failures.push(`${text.slice(0, 60)} (${ratio.toFixed(2)}:1)`);
  }
  return failures;
}

function clampedTexts(container: HTMLElement): string[] {
  return contentTexts(container)
    .filter((node) => /r-textOverflow|WebkitBoxOrient|WebkitLineClamp/.test(node.className))
    .map((node) => node.textContent ?? "")
    .filter((text) => !["Active", "Free trial", "Payment issue"].includes(text));
}

function mountAt320(theme: "dark" | "light") {
  return render(
    <ThemePreferenceOverride preference={theme}>
      <View style={{ width: 320 }}>{screenElement()}</View>
    </ThemePreferenceOverride>,
  );
}

describe("320pt phone, light and dark: nothing clamped, every line readable", () => {
  for (const theme of ["light", "dark"] as const) {
    it(`paywall with a trial and a pending-payment notice (${theme})`, async () => {
      h.platform.os = "ios";
      h.readOffering.mockResolvedValue({ annual: ANNUAL, monthly: { ...MONTHLY, trial: TRIAL_MONTH } });
      useHook({ errorCode: "operation_in_progress" });
      const { container } = mountAt320(theme);
      await screen.findByText("Start free month");
      expect(clampedTexts(container)).toEqual([]);
      expect(lowContrastTexts(container)).toEqual([]);
    });

    it(`paywall with a payment still clearing (${theme})`, () => {
      useHook({ canPurchase: false, errorCode: "payment_pending", phase: "error", unavailableReason: "status_error" });
      const { container } = mountAt320(theme);
      screen.getByText("Payment pending. We'll activate GoGoPass when it clears.");
      expect(clampedTexts(container)).toEqual([]);
      expect(lowContrastTexts(container)).toEqual([]);
    });

    it(`manage view: trial member with a billing issue (${theme})`, () => {
      h.platform.os = "android";
      useActiveHook({
        status: activeStatus({
          billingIssue: true,
          periodType: "trial",
          store: "play_store",
          trialFeeWaiverAllowance: 1,
        }),
        supportsManageSubscription: true,
      });
      const { container } = mountAt320(theme);
      screen.getByText("Your free trial ends on 27 Oct 2026.");
      expect(clampedTexts(container)).toEqual([]);
      expect(lowContrastTexts(container)).toEqual([]);
    });
  }
});
