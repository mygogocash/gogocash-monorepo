import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use: the phone Wallet is the guide page.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideWallet";
});

// What the two wallet endpoints answer in each test.
const payloads = vi.hoisted(() => ({
  listCheck: null as Record<string, unknown> | null,
  check: null as Record<string, unknown> | null,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => false, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: () => ({ ...actual.getMobileEnv(), accountDataSource: "backend" }) };
});
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ _id: "wallet-user", access_token: "wallet-token", username: "Wallet user" }),
}));
vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: ({ resourceId }: { resourceId: string }) => {
    const shared = { endpoint: `/test/${resourceId}`, error: null, retry: vi.fn(), source: "backend" };
    if (resourceId === "wallet") return { ...shared, data: payloads.check, status: "ready" };
    if (resourceId === "walletTransactions") return { ...shared, data: payloads.listCheck, status: "ready" };
    return { ...shared, data: null, status: "empty" };
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

/**
 * Production, 2026-10-24: Total earned ฿406.36, Withdrawable ฿306.36,
 * Withdrawn ฿80.00 — 406.36 − 80 ≠ 306.36. The one withdrawal was ฿100 gross,
 * ฿80 net; its ฿20 fee came off the balance and showed nowhere. The status grid
 * now carries the fee always, and the in-progress and adjustment figures when
 * there are any, so the page adds up.
 */
const SETTLED_WITHDRAWAL = {
  _id: "wd-1",
  amount_net: 80,
  amount_total: 100,
  bank_name: "SCB",
  createdAt: "2026-10-20T03:00:00.000Z",
  currency: "THB",
  method: "bank",
  status: "approved",
};

const PRODUCTION_LIST_CHECK = {
  allConversions: [],
  totalsByStatusAndCurrency: [{ status: "approved", totalTHB: 406.36, totalUSD: 11.34 }],
  withdrawList: [SETTLED_WITHDRAWAL],
  withdrawSumThbApproved: { netAmount: 80, count: 1 },
  withdrawSumThbPending: { netAmount: 0, count: 0 },
  withdrawFeeSumThbApproved: { feeAmount: 20, count: 1 },
  withdrawSumThbInProgress: { grossAmount: 0, count: 0 },
  walletAdjustmentSumThb: { netAmount: 0, count: 0 },
};

const PRODUCTION_CHECK = { netAmount: 8.55, netAmountTHB: 306.36, totalPayoutTHB: 306.36, totalPayoutUSD: 8.55 };

function renderWallet() {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390, writable: true });
  act(() => window.dispatchEvent(new Event("resize")));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, null, createElement(CustomerWalletScreen))),
  );
}

const tileText = (testID: string) => screen.getByTestId(testID).textContent;

describe("Wallet status grid > the figures add up (withdrawal fees)", () => {
  beforeEach(() => {
    payloads.listCheck = PRODUCTION_LIST_CHECK;
    payloads.check = PRODUCTION_CHECK;
  });

  it("given the production member > then Withdrawal fees reads ฿20.00 beside Total withdrawn ฿80.00", async () => {
    renderWallet();

    expect(await screen.findByTestId("guide-wallet-tile-fees")).toBeTruthy();
    expect(tileText("guide-wallet-tile-fees")).toBe("Withdrawal fees฿20.00");
    expect(tileText("guide-wallet-tile-withdrawn")).toBe("Total withdrawn฿80.00");
    expect(screen.getByText("฿406.36")).toBeTruthy();
  });

  it("given nothing in progress and no adjustments > then those two tiles are not drawn", async () => {
    renderWallet();

    await screen.findByTestId("guide-wallet-tile-fees");
    expect(screen.queryByTestId("guide-wallet-tile-in-progress")).toBeNull();
    expect(screen.queryByTestId("guide-wallet-tile-adjustments")).toBeNull();
    expect(screen.queryByText("Withdrawals in progress")).toBeNull();
    expect(screen.queryByText("Balance adjustments")).toBeNull();
  });

  it("given a withdrawal in progress and a debit adjustment > then both tiles show, the debit signed", async () => {
    payloads.listCheck = {
      ...PRODUCTION_LIST_CHECK,
      withdrawSumThbInProgress: { grossAmount: 50, count: 1 },
      walletAdjustmentSumThb: { netAmount: -6.36, count: 1 },
    };
    payloads.check = { ...PRODUCTION_CHECK, netAmountTHB: 250, totalPayoutTHB: 250 };
    renderWallet();

    expect(await screen.findByTestId("guide-wallet-tile-in-progress")).toBeTruthy();
    expect(tileText("guide-wallet-tile-in-progress")).toBe("Withdrawals in progress฿50.00");
    expect(tileText("guide-wallet-tile-adjustments")).toBe("Balance adjustments-฿6.36");
    expect(tileText("guide-wallet-tile-fees")).toBe("Withdrawal fees฿20.00");
  });

  it("given an older API without the new fields > then the fee tile reads ฿0.00 and nothing crashes", async () => {
    const { withdrawFeeSumThbApproved, withdrawSumThbInProgress, walletAdjustmentSumThb, ...older } =
      PRODUCTION_LIST_CHECK;
    void withdrawFeeSumThbApproved;
    void withdrawSumThbInProgress;
    void walletAdjustmentSumThb;
    payloads.listCheck = older;
    renderWallet();

    expect(await screen.findByTestId("guide-wallet-tile-fees")).toBeTruthy();
    expect(tileText("guide-wallet-tile-fees")).toBe("Withdrawal fees฿0.00");
    expect(screen.queryByTestId("guide-wallet-tile-in-progress")).toBeNull();
    expect(screen.queryByTestId("guide-wallet-tile-adjustments")).toBeNull();
  });
});
