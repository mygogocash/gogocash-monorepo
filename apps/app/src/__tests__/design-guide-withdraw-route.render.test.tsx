import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Withdraw, design B wired to the real page (owner approved 2026-10-14,
 * canvas "ถอนเงิน" WdrR3*): the same quote, checks and submit as today
 * through fill → check → request sent. MyCashback is added automatically
 * when the member has some (owner, 2026-10-14: no switch).
 */
const backend = vi.hoisted(() => ({ post: vi.fn() }));
const nav = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));
const linked = vi.hoisted(() => ({ mcb: null as number | null }));
const wallet = vi.hoisted(() => ({ status: "ready" }));
const upsell = vi.hoisted(() => ({ on: false }));
const BANK = { accountName: "Ada Lovelace", accountNo: "1234567890", bankName: "Bangkok Bank", id: "bank-1", isDefault: true, type: "bank" };
const PROMPTPAY = { accountName: "Ada Lovelace", accountNo: "0812344321", bankName: "PromptPay (Phone)", id: "pp-1", isDefault: false, type: "promptpay" };
const payout = vi.hoisted(() => ({ methods: [] as Array<Record<string, unknown>> }));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: { _id: "customer-1", access_token: "private-backend-jwt" },
}));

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
    useLocalSearchParams: () => ({}),
    useRouter: () => ({ back: nav.back, canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: nav.replace }),
  };
});

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "https://api.example.com" }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: vi.fn(), patch: vi.fn(), post: backend.post }),
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: auth.getSession }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => auth.session,
}));

vi.mock("@mobile/observability/client", () => ({ captureHandledException: vi.fn() }));

vi.mock("@mobile/analytics/events", () => ({
  trackWithdrawBlocked: vi.fn(),
  trackWithdrawFailed: vi.fn(),
  trackWithdrawFormError: vi.fn(),
  trackWithdrawMethodSelected: vi.fn(),
  trackWithdrawStarted: vi.fn(),
}));

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({
    data: {
      fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 50 },
      netAmount: 3_000,
      netAmountTHB: 3_000,
      totalPayoutTHB: 0,
      totalPayoutUSD: 0,
    },
    status: wallet.status,
  }),
}));

vi.mock("@mobile/account/useProfileWalletAmount", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/useProfileWalletAmount")>();
  return { ...actual, useLinkedMyCashbackAvailableTHB: () => linked.mcb };
});

vi.mock("@mobile/withdraw/usePayoutMethods", () => ({
  usePayoutMethods: () => ({
    findMethodById: vi.fn(),
    methods: payout.methods,
    saveMethod: vi.fn(),
    status: "ready",
  }),
}));

vi.mock("@mobile/billing/upsell/useGoGoPassUpsellAudience", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/billing/upsell/useGoGoPassUpsellAudience")>();
  return { ...actual, isGoGoPassUpsellBuildEnabled: () => upsell.on };
});

vi.mock("@mobile/billing/upsell/GoGoPassMoments", () => ({ GoGoPassWithdrawMoment: () => null }));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

function renderWithdraw() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerMoneyActionScreen, { mode: "withdraw" })));
}

function bankTransferBody(): Record<string, unknown> {
  const call = backend.post.mock.calls.find(([path]) => path === "/withdraw/bank-transfer");
  return (call?.[1] ?? {}) as Record<string, unknown>;
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideWithdraw";
  screenSize.width = 390;
  linked.mcb = null;
  wallet.status = "ready";
  upsell.on = false;
  payout.methods = [BANK, PROMPTPAY];
  auth.getSession.mockResolvedValue(auth.session);
  backend.post.mockReset();
  backend.post.mockImplementation(async (path: string) =>
    path === "/withdraw/bank-transfer" ? { data: { _id: "wd-123", status: "pending" }, message: "ok", status: "success" } : {},
  );
  nav.push.mockReset();
  nav.replace.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  delete process.env.EXPO_PUBLIC_DESIGN_MIX;
});

describe("Withdraw · design B on the real page", () => {
  it("page > given the mix on a phone > shows the new page instead of today's", () => {
    renderWithdraw();
    expect(screen.getByTestId("withdraw-guide-screen")).toBeTruthy();
    expect(screen.queryByText("Withdraw your Cashback")).toBeNull();
  });

  it("page > given the mix off > keeps today's page", () => {
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    renderWithdraw();
    expect(screen.queryByTestId("withdraw-guide-screen")).toBeNull();
  });

  it("page > given a wide screen > keeps today's page", () => {
    screenSize.width = 1280;
    renderWithdraw();
    expect(screen.queryByTestId("withdraw-guide-screen")).toBeNull();
  });

  it("page > given the wallet still loading > keeps today's loading frame (not drawn)", () => {
    wallet.status = "loading";
    renderWithdraw();
    expect(screen.queryByTestId("withdraw-guide-screen")).toBeNull();
  });

  it("page > given GoGoPass offers in this build > keeps today's page, which shows the member's fee waiver (not drawn)", () => {
    upsell.on = true;
    renderWithdraw();
    expect(screen.queryByTestId("withdraw-guide-screen")).toBeNull();
  });

  it("page > given a crypto wallet saved as the default > the page it does not list cannot pay it", () => {
    payout.methods = [{ ...BANK, isDefault: false }, { accountName: "Ada", accountNo: "0xabc", bankName: "Crypto Wallet", id: "c-1", isDefault: true, type: "crypto" }];
    renderWithdraw();
    expect(screen.getByRole("button", { name: "Withdraw to account: Choose a payout method" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.queryByTestId("withdraw-guide-check")).toBeNull();
  });

  it("page > given the saved methods > the dropdown starts on the default and adds go to the payout page", () => {
    renderWithdraw();
    const field = screen.getByRole("button", { name: "Withdraw to account: Bangkok Bank ****7890" });
    fireEvent.click(field);
    fireEvent.click(screen.getByRole("button", { name: "Add a withdrawal method" }));
    expect(nav.push).toHaveBeenCalledWith("/method/create");
  });

  it("fill > given 500 > the summary takes today's 20 THB fee off", () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    expect(screen.getByText("Fee deducted 20.00 THB")).toBeTruthy();
    expect(screen.getByText("You will receive 480.00 THB")).toBeTruthy();
  });

  it("fill > given an amount above the balance > Next stays on the form and says why", () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.queryByTestId("withdraw-guide-check")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Insufficient available balance.");
  });

  it("confirm > given a good amount > sends today's bank transfer and shows the request with its reference", async () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const sheet = within(screen.getByTestId("withdraw-guide-check"));
    expect(sheet.getByText("Bangkok Bank ****7890")).toBeTruthy();
    await act(async () => {
      fireEvent.click(sheet.getByRole("button", { name: "Confirm and withdraw" }));
    });
    await waitFor(() => expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy());
    expect(bankTransferBody()).toMatchObject({ amount_net: 500, bank_name: "Bangkok Bank", include_mycashback: false });
    expect(screen.getByText("wd-123")).toBeTruthy();
    expect(screen.getByText("480.00")).toBeTruthy();
  });

  it("mycashback > given a linked balance > adds it on its own and sends it with the withdrawal", async () => {
    linked.mcb = 120.5;
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText("MyCashback added automatically 120.50 THB")).toBeTruthy();
    expect(screen.getByText("You will receive 600.50 THB")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm and withdraw" }));
    });
    await waitFor(() => expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy());
    expect(bankTransferBody()).toMatchObject({ amount_net: 500, include_mycashback: true });
    expect(screen.getByText("600.50")).toBeTruthy();
  });

  it("sent > given the history button > opens the withdrawals list", async () => {
    renderWithdraw();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm and withdraw" }));
    });
    await waitFor(() => expect(screen.getByTestId("withdraw-guide-sent")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "View withdrawal history" }));
    expect(nav.replace).toHaveBeenCalledWith({ params: { tab: "withdraw" }, pathname: "/wallet/transactions" });
    fireEvent.click(screen.getByRole("button", { name: "Back to my wallet" }));
    expect(nav.replace).toHaveBeenCalledWith("/wallet");
  });
});
