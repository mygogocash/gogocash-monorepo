import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * GoGoPass in the design guide (owner, 2026-10-18: "redesign the page to align
 * with the UX/UI design system, the same style as Personal information and My
 * Rating Score"; design mix `guidePass`). The Account bar and title, the offer
 * on the band's green, two plan cards and one main button, today's states and
 * calls. Back goes back the phone's way, as every page now does.
 */
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guidePass";
});
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 2, width: 390 }) };
});
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: true, replace: vi.fn() }));
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, router: { back: nav.back, canGoBack: () => nav.canGoBack, navigate: vi.fn(), push: vi.fn(), replace: nav.replace } };
});
// Only the engine is faked, so the real kit button, policy table and handlers run.
const moment = vi.hoisted(() => vi.fn(async (_kind: string) => {}));
vi.mock("@mobile/lib/haptics", () => ({ haptics: { moment } }));
const purchase = vi.fn(async (_period: "annual" | "monthly") => true);
const reconcile = vi.fn(async () => undefined);
vi.mock("@mobile/billing/useGoGoPassPurchase", () => ({ useGoGoPassPurchase: vi.fn() }));
vi.mock("@mobile/billing/GoGoPassPaywall", () => ({ isGoGoPassPaywallSupported: true, GoGoPassPaywall: () => null }));

import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import { CustomerMembershipScreen } from "@mobile/screens/CustomerMembershipScreen";

type Hook = ReturnType<typeof useGoGoPassPurchase>;
function hook(over: Partial<Hook> = {}, status: Partial<NonNullable<Hook["status"]>> = {}): Hook {
  return {
    canPurchase: true,
    errorCode: null,
    manageSubscription: vi.fn(async () => false),
    paywallReady: false,
    phase: "ready",
    preparePaywall: vi.fn(async () => false),
    purchase,
    purchaseWithOutcome: vi.fn(async () => "error" as const),
    reconcile,
    refresh: vi.fn(async () => undefined),
    restore: vi.fn(async () => true),
    status: {
      allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
      appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
      benefits: { active: false, questBoostPercent: 25, ratingBoostPercent: 25, withdrawFeeWaiverCapThb: 30, withdrawFeeWaiversPerMonth: 3 },
      enabled: true,
      entitlementId: "gogopass",
      enrollment: { enrollmentOpen: true, maxMembers: 100 },
      isActive: false,
      status: "none",
      ...status,
    },
    supportsManageSubscription: false,
    supportsRestore: true,
    unavailableReason: null,
    ...over,
  } as Hook;
}

beforeEach(() => {
  nav.back.mockReset();
  nav.replace.mockReset();
  nav.canGoBack = true;
  purchase.mockClear();
  reconcile.mockClear();
  moment.mockClear();
  vi.mocked(useGoGoPassPurchase).mockReturnValue(hook());
});

afterEach(() => {
  vi.mocked(useGoGoPassPurchase).mockReset();
});

describe("GoGoPass in the design guide", () => {
  it("page > given the piece on > the Account bar, the GoGoPass title and the offer with the server's numbers", () => {
    render(createElement(CustomerMembershipScreen));
    expect(screen.getByTestId("pass-guide-screen")).toBeTruthy();
    expect(screen.getByText("Account")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "GoGoPass" })).toBeTruthy();
    const offer = screen.getByTestId("pass-guide-offer");
    expect(within(offer).getByText("Membership offer")).toBeTruthy();
    expect(within(offer).getByText("Up to ฿30 off 3 withdrawals each membership month")).toBeTruthy();
    expect(within(offer).getByText("25% boost for GoGoQuest")).toBeTruthy();
  });

  it("plans > given the page > annual is picked; picking monthly moves the tick and the button's price", () => {
    render(createElement(CustomerMembershipScreen));
    const annual = screen.getByRole("radio", { name: "Annual, ฿490/yr" });
    const monthly = screen.getByRole("radio", { name: "Monthly, ฿49/mo" });
    expect(annual.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Start free for 3 months — then ฿490/year" })).toBeTruthy();
    fireEvent.click(monthly);
    expect(screen.getByRole("radio", { name: "Monthly, ฿49/mo" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Start free for 3 months — then ฿49/month" })).toBeTruthy();
  });

  it("purchase > given the main button > buys the picked plan, once even on a double tap", async () => {
    render(createElement(CustomerMembershipScreen));
    fireEvent.click(screen.getByRole("radio", { name: "Monthly, ฿49/mo" }));
    const button = screen.getByRole("button", { name: "Start free for 3 months — then ฿49/month" });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(purchase).toHaveBeenCalledTimes(1);
    expect(purchase).toHaveBeenCalledWith("monthly");
  });

  it("purchase > haptics > the tap plays the harder commit knock alone, with no kit press on top, then success once it lands", async () => {
    render(createElement(CustomerMembershipScreen));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start free for 3 months — then ฿490/year" }));
    });

    expect(moment.mock.calls).toEqual([["commit"], ["success"]]);
  });

  it("active > given a member with benefits paused > the active pill, the notice and Check membership status", async () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(hook({ canPurchase: false }, { benefits: { active: false, questBoostPercent: 20, ratingBoostPercent: 20, withdrawFeeWaiverCapThb: 20, withdrawFeeWaiversPerMonth: 2 }, isActive: true }));
    render(createElement(CustomerMembershipScreen));
    expect(within(screen.getByTestId("pass-guide-offer")).getByText("GoGoPass is active")).toBeTruthy();
    expect(within(screen.getByTestId("pass-guide-notice")).getByText(/^Benefits are paused/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Start free for 3 months/ })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check membership status" }));
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("unavailable > given the pilot is full > today's line, and no error", () => {
    vi.mocked(useGoGoPassPurchase).mockReturnValue(hook({ canPurchase: false, unavailableReason: "pilot_closed" }));
    render(createElement(CustomerMembershipScreen));
    expect(within(screen.getByTestId("pass-guide-notice")).getByText("Pilot enrollment is currently full.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("back > given a page behind > goes back the phone's way; nothing behind > Profile takes its place", () => {
    const { unmount } = render(createElement(CustomerMembershipScreen));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
    unmount();
    nav.canGoBack = false;
    render(createElement(CustomerMembershipScreen));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.replace).toHaveBeenCalledWith("/profile");
  });

  it("piece off > given today's page > its back is a button that goes back too, not a link to Profile", () => {
    const pieces = process.env.EXPO_PUBLIC_DESIGN_MIX;
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    try {
      render(createElement(CustomerMembershipScreen));
      expect(screen.queryByTestId("pass-guide-screen")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(nav.back).toHaveBeenCalledTimes(1);
    } finally {
      process.env.EXPO_PUBLIC_DESIGN_MIX = pieces;
    }
  });
});
