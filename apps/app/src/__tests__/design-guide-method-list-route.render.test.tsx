import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Payout methods, design C wired to the real /method page (owner picked
 * 2026-10-14): today's saved methods, a tap opens today's edit page, Add opens
 * today's add page. Wide screens and a saved crypto wallet (not drawn) keep
 * today's page.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), navigate: vi.fn(), push: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));
const payout = vi.hoisted(() => ({ methods: [] as Array<Record<string, unknown>>, refetch: vi.fn(async () => undefined), status: "ready" }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: nav.back, canGoBack: () => true, navigate: nav.navigate, push: nav.push, replace: vi.fn() }),
  };
});

vi.mock("@mobile/withdraw/usePayoutMethods", () => ({
  usePayoutMethods: () => ({
    findMethodById: vi.fn(),
    methods: payout.methods,
    refetch: payout.refetch,
    saveMethod: vi.fn(),
    status: payout.status,
  }),
}));

import { CustomerWithdrawMethodScreen } from "@mobile/screens/CustomerWithdrawMethodScreen";
import { getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

const BANK = { accountName: "Ada Lovelace", accountNo: "1234567890", bankName: "Bangkok Bank", id: "bank-1", isDefault: true, type: "bank" };
const PROMPTPAY = { accountName: "Ada Lovelace", accountNo: "0812344321", bankName: "PromptPay (Phone)", id: "pp-1", isDefault: false, type: "promptpay" };

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideMethodList";
  screenSize.width = 390;
  payout.methods = [BANK, PROMPTPAY];
  payout.status = "ready";
  nav.push.mockReset();
  nav.back.mockReset();
  payout.refetch.mockClear();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Payout methods · design C on the real page", () => {
  it("page > given the mix on a phone > shows the new page instead of today's cards", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    expect(screen.getByTestId("method-list-guide-screen")).toBeTruthy();
    expect(screen.queryByText("[Default]")).toBeNull();
  });

  it("page > given the mix off > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    render(createElement(CustomerWithdrawMethodScreen));
    expect(screen.queryByTestId("method-list-guide-screen")).toBeNull();
  });

  it("page > given a wide screen > keeps today's page", () => {
    screenSize.width = 1280;
    render(createElement(CustomerWithdrawMethodScreen));
    expect(screen.queryByTestId("method-list-guide-screen")).toBeNull();
  });

  it("page > given a saved crypto wallet (not drawn) > keeps today's page", () => {
    payout.methods = [BANK, { accountName: "Ada", accountNo: "0xabc", bankName: "Crypto Wallet", id: "c-1", isDefault: false, type: "crypto" }];
    render(createElement(CustomerWithdrawMethodScreen));
    expect(screen.queryByTestId("method-list-guide-screen")).toBeNull();
  });

  it("open > given a tap on a saved method > opens today's edit page for it", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    fireEvent.click(screen.getByRole("button", { name: /Bangkok Bank, 7890/ }));
    expect(nav.push).toHaveBeenCalledWith("/method/create?id=bank-1");
  });

  it("add > given Add Methods > opens today's add page", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    fireEvent.click(screen.getByRole("button", { name: "Add Methods" }));
    expect(nav.push).toHaveBeenCalledWith("/method/create");
  });

  it("back > given Back > goes back", () => {
    render(createElement(CustomerWithdrawMethodScreen));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
  });

  it("refresh > given a pull on the new page > one RefreshControl on its scroll, and it re-reads the saved methods", async () => {
    const { container } = render(createElement(CustomerWithdrawMethodScreen));
    const control = getOnlyRefreshControl(container);
    expect(control.element?.contains(screen.getByTestId("method-list-guide-scroll"))).toBe(true);
    await pullToRefresh(container);
    expect(payout.refetch).toHaveBeenCalledTimes(1);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });

  it("refresh > given today's page (a saved crypto wallet) on a phone > a pull re-reads the saved methods too", async () => {
    payout.methods = [BANK, { accountName: "Ada", accountNo: "0xabc", bankName: "Crypto Wallet", id: "c-1", isDefault: false, type: "crypto" }];
    const { container } = render(createElement(CustomerWithdrawMethodScreen));
    await pullToRefresh(container);
    expect(payout.refetch).toHaveBeenCalledTimes(1);
  });
});
