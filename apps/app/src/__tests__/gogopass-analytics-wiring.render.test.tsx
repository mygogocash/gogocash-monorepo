import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { router } from "expo-router";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * GoGoPass analytics map, slice B5 (brief section 8): the events fire from
 * the real surfaces the B slices built. The bus is mocked here, so these
 * assert exactly what each surface hands it; consent gating and projection
 * are the bus's own tests.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const { trackClientEvent, readOffering, openLink, valuePreviewState } = vi.hoisted(() => ({
  trackClientEvent: vi.fn(),
  readOffering: vi.fn(),
  openLink: vi.fn(),
  valuePreviewState: vi.fn(),
}));

vi.mock("@mobile/analytics/bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/bus")>()),
  trackClientEvent,
}));
vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({
  useGoGoPassPurchase: vi.fn(),
}));
vi.mock("@mobile/screens/v2/membership/membershipOfferingReader", () => ({
  readMembershipStoreOffering: readOffering,
}));
vi.mock("@mobile/legal/legalAcceptanceRecheck", () => ({
  requestLegalAcceptancePrompt: vi.fn(() => 1),
}));
vi.mock("@mobile/navigation/useCustomerServices", () => ({
  useCustomerServices: () => [
    { href: "/membership", id: "membership", label: "GoGoPass", requiresAuth: true, state: "available" },
  ],
}));
vi.mock("@mobile/navigation/useOpenCustomerV2Link", () => ({
  useOpenCustomerV2Link: () => openLink,
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));
// /membership also reads the market's app-chrome gate and the A5 value
// preview; settled live and no preview keep these tests on the events.
// The market answered feature.gogopass "live" (a real answer, not the
// compiled default).
vi.mock("@mobile/billing/useGoGoPassChromeAnswer", () => ({
  useGoGoPassChromeAnswer: () => ({ gogopass: "live", settled: true }),
}));
vi.mock("@mobile/billing/useGoGoPassValuePreview", () => ({
  useGoGoPassValuePreview: valuePreviewState,
}));

import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import {
  clearGoGoPassEntrySurface,
  peekGoGoPassEntrySurface,
  trackGoGoPassEntryTapped,
} from "@mobile/billing/gogopassTelemetry";
import { GoGoPassWithdrawUpsellCard } from "@mobile/billing/upsell/GoGoPassUpsellRows";
import {
  setGoGoPassUpsellCapStoreForTests,
  type GoGoPassUpsellCapStore,
} from "@mobile/billing/upsell/gogoPassUpsellCap";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import { MeGoGoPassCard } from "@mobile/screens/v2/me/MeGoGoPassCard";
import type { MeGoGoPassView } from "@mobile/screens/v2/me/meV2Model";
import type {
  MembershipStoreOffering,
  MembershipStorePlan,
} from "@mobile/screens/v2/membership/membershipOffering";
import { MembershipV2Screen } from "@mobile/screens/v2/membership/MembershipV2Screen";
import { HomeServiceLauncher } from "@mobile/screens/home/HomeServiceLauncher";
import { CustomerServicesV2Screen } from "@mobile/screens/v2/services/CustomerServicesV2Screen";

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
const TRIAL_OFFERING: MembershipStoreOffering = {
  annual: ANNUAL,
  monthly: { ...MONTHLY, trial: { period: { iso: "P1M", unit: "M", value: 1 } } },
};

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

function useHook(overrides: Partial<PurchaseHook> = {}) {
  vi.mocked(useGoGoPassPurchase).mockReturnValue({
    canPurchase: true,
    changePlanWithOutcome: vi.fn(async () => "changed" as const),
    errorCode: null,
    manageSubscription: vi.fn(async () => true),
    paywallReady: false,
    phase: "ready",
    preparePaywall: vi.fn(async () => true),
    purchase: vi.fn(async () => true),
    purchaseWithOutcome,
    reconcile: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    restore: vi.fn(async () => true),
    restoreCapable: false,
    status: status(),
    supportsManageSubscription: false,
    supportsPlanChange: false,
    supportsRestore: false,
    unavailableReason: null,
    ...overrides,
  });
}

function eventsNamed(name: string): unknown[] {
  return trackClientEvent.mock.calls.filter(([event]) => event === name).map(([, props]) => props);
}

beforeEach(() => {
  vi.clearAllMocks();
  // GoGoPass fails closed (brief section 9): only "1" renders /membership.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  clearGoGoPassEntrySurface();
  readOffering.mockResolvedValue(OFFERING);
  valuePreviewState.mockReturnValue({ preview: null, settled: true });
  useHook();
});

afterEach(() => {
  cleanup();
  setGoGoPassUpsellCapStoreForTests(null);
  vi.unstubAllEnvs();
});

/*
 * The paywall mounts a whole screen and waits on the (mocked) store offering
 * before prices show. Testing Library's 1s default for findBy/waitFor is not
 * enough on a loaded CI runner: "reports trial eligibility from the store
 * offering" failed there once while passing locally. Every async wait on the
 * screen gets the same explicit budget; the assertions are unchanged.
 */
const SCREEN_WAIT = { timeout: 10_000 } as const;

describe("paywall (MembershipV2Screen)", () => {
  it("reports one paywall view, direct, once the store prices show", async () => {
    const { rerender } = render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00", undefined, SCREEN_WAIT);
    rerender(createElement(MembershipV2Screen));

    expect(eventsNamed("gogopass_paywall_viewed")).toEqual([
      { surface: "direct", trial_eligible: false, value_card_shown: false },
    ]);
  });

  it("attributes the view to the entry the member tapped, then forgets it on leaving", async () => {
    trackGoGoPassEntryTapped("me_card");
    const view = render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00", undefined, SCREEN_WAIT);

    expect(eventsNamed("gogopass_paywall_viewed")).toEqual([
      { surface: "me_card", trial_eligible: false, value_card_shown: false },
    ]);
    view.unmount();
    expect(peekGoGoPassEntrySurface()).toBe("direct");
  });

  it("waits for the value preview before reporting the view, so value_card_shown is true when the card shows", async () => {
    valuePreviewState.mockReturnValue({ preview: null, settled: false });
    const view = render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00", undefined, SCREEN_WAIT);
    expect(eventsNamed("gogopass_paywall_viewed")).toEqual([]);

    valuePreviewState.mockReturnValue({
      preview: {
        currency: "THB",
        questAwardCount: 3,
        questBonusPoints: 340,
        windowDays: 90,
        windowEndAt: "2026-09-27T00:00:00.000Z",
        windowStartAt: "2026-06-29T00:00:00.000Z",
        withdrawFeeSavingsSatang: 6_000,
        withdrawFeeWaiverCount: 3,
      },
      settled: true,
    });
    view.rerender(createElement(MembershipV2Screen));
    await waitFor(
      () =>
        expect(eventsNamed("gogopass_paywall_viewed")).toEqual([
          { surface: "direct", trial_eligible: false, value_card_shown: true },
        ]),
      SCREEN_WAIT,
    );
  });

  it("reports trial eligibility from the store offering", async () => {
    readOffering.mockResolvedValue(TRIAL_OFFERING);
    render(createElement(MembershipV2Screen));
    await screen.findByText("Start free month", undefined, SCREEN_WAIT);

    expect(eventsNamed("gogopass_paywall_viewed")).toEqual([
      { surface: "direct", trial_eligible: true, value_card_shown: false },
    ]);
    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-cta"));
    });
    expect(eventsNamed("gogopass_purchase_started")).toEqual([{ period: "monthly", trial: true }]);
  });

  it("reports a real period change only, then the purchase start for that period", async () => {
    render(createElement(MembershipV2Screen));
    await screen.findByText("฿49.00", undefined, SCREEN_WAIT);

    fireEvent.click(screen.getByText("Monthly"));
    expect(eventsNamed("gogopass_period_toggled")).toEqual([]);
    fireEvent.click(screen.getByText("Yearly"));
    expect(eventsNamed("gogopass_period_toggled")).toEqual([{ period: "annual" }]);

    await act(async () => {
      fireEvent.click(screen.getByTestId("membership-v2-cta"));
    });
    expect(purchaseWithOutcome).toHaveBeenCalledWith("annual");
    expect(eventsNamed("gogopass_purchase_started")).toEqual([{ period: "annual", trial: false }]);
  });

  it("never reports a paywall view to an active member", async () => {
    useHook({
      canPurchase: false,
      status: status({ isActive: true, status: "active", store: "rc_billing" }),
      unavailableReason: "already_active",
    });
    render(createElement(MembershipV2Screen));
    await screen.findByText("GoGoPass is active", undefined, SCREEN_WAIT);
    expect(eventsNamed("gogopass_paywall_viewed")).toEqual([]);
  });

  it("reports manage_opened when a web member opens the manage page", async () => {
    const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    useHook({
      canPurchase: false,
      status: status({
        currentPeriodEnd: "2026-10-27T05:00:00.000Z",
        isActive: true,
        managementUrl: "https://pay.rev.cat/manage/abc",
        periodType: "normal",
        status: "active",
        store: "rc_billing",
        willRenew: true,
      }),
      unavailableReason: "already_active",
    });
    render(createElement(MembershipV2Screen));
    await act(async () => {
      fireEvent.click(await screen.findByText("Manage subscription", undefined, SCREEN_WAIT));
    });

    await waitFor(() => expect(openURL).toHaveBeenCalled(), SCREEN_WAIT);
    expect(eventsNamed("gogopass_manage_opened")).toEqual([{ store: "web" }]);
    openURL.mockRestore();
  });
});

describe("Me card (MeGoGoPassCard)", () => {
  const promo: MeGoGoPassView = { benefits: [], kind: "promo" };

  it("reports the offer once and the tap, and still opens", () => {
    const onOpen = vi.fn();
    const { rerender } = render(<MeGoGoPassCard onOpen={onOpen} onRetry={vi.fn()} view={promo} />);
    rerender(<MeGoGoPassCard onOpen={onOpen} onRetry={vi.fn()} view={promo} />);
    expect(eventsNamed("gogopass_entry_viewed")).toEqual([{ surface: "me_card" }]);

    fireEvent.click(screen.getByTestId("me-v2-gogopass-promo"));
    expect(eventsNamed("gogopass_entry_tapped")).toEqual([{ surface: "me_card" }]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(peekGoGoPassEntrySurface()).toBe("me_card");
  });

  it("reports the win-back offer too", () => {
    render(
      <MeGoGoPassCard
        onOpen={vi.fn()}
        onRetry={vi.fn()}
        view={{ benefits: [], endedIso: "2026-09-10T00:00:00.000Z", kind: "winback" }}
      />,
    );
    expect(eventsNamed("gogopass_entry_viewed")).toEqual([{ surface: "me_card" }]);
  });

  it("never reports a member's own card as an entry", () => {
    render(
      <MeGoGoPassCard
        onOpen={vi.fn()}
        onRetry={vi.fn()}
        view={{ benefits: [], kind: "active", pendingChangeIso: null, renewsIso: null }}
      />,
    );
    expect(eventsNamed("gogopass_entry_viewed")).toEqual([]);
  });
});

describe("upsell rows (GoGoPassUpsellRows)", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    const store: GoGoPassUpsellCapStore = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
    };
    setGoGoPassUpsellCapStoreForTests(store);
  });

  it("reports the impression, the dismissal and the tap by surface only", async () => {
    render(
      <GoGoPassWithdrawUpsellCard
        upsell={{
          feeSatang: 2_000,
          kind: "prospect",
          remainingSatang: 0,
          waivedSatang: 2_000,
          waiversPerMonth: 2,
        }}
      />,
    );
    await screen.findByText("With GoGoPass this ฿20 fee would be ฿0 (2 a month)");
    expect(eventsNamed("gogopass_entry_viewed")).toEqual([{ surface: "withdraw_fee" }]);

    fireEvent.click(screen.getByText("See GoGoPass"));
    expect(eventsNamed("gogopass_entry_tapped")).toEqual([{ surface: "withdraw_fee" }]);

    fireEvent.click(screen.getByLabelText("Dismiss GoGoPass suggestion"));
    expect(eventsNamed("gogopass_upsell_dismissed")).toEqual([{ surface: "withdraw_fee" }]);
  });
});

describe("More tile (CustomerServicesV2Screen)", () => {
  it("reports a GoGoPass tile tap as an entry and still opens it", () => {
    render(createElement(CustomerServicesV2Screen));
    fireEvent.click(screen.getByTestId("services-v2-row-membership"));

    expect(eventsNamed("gogopass_entry_tapped")).toEqual([{ surface: "more_tile" }]);
    expect(openLink).toHaveBeenCalledWith("/membership");
  });

  it("reports the legacy and desktop All services tile the same way", () => {
    const push = vi.spyOn(router, "push").mockImplementation(() => undefined);
    render(
      <HomeServiceLauncher
        services={[
          { href: "/membership", id: "membership", label: "GoGoPass", requiresAuth: true, state: "available" },
          { href: "/golink", id: "golink", label: "GoLink", requiresAuth: false, state: "available" },
        ]}
      />,
    );
    fireEvent.click(screen.getByLabelText("GoLink"));
    expect(eventsNamed("gogopass_entry_tapped")).toEqual([]);
    fireEvent.click(screen.getByLabelText("GoGoPass"));
    expect(eventsNamed("gogopass_entry_tapped")).toEqual([{ surface: "more_tile" }]);
    expect(push).toHaveBeenLastCalledWith("/membership");
    push.mockRestore();
  });
});
