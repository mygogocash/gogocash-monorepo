import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use: the phone Wallet is the guide page.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideWallet";
});

// What the two wallet endpoints answer in each test.
const payloads = vi.hoisted(() => ({
  check: null as Record<string, unknown> | null,
  listCheck: null as Record<string, unknown> | null,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => false,
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: "backend",
    }),
  };
});
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "wallet-user",
    access_token: "wallet-token",
    username: "Wallet user",
  }),
}));
vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: ({ resourceId }: { resourceId: string }) => {
    const shared = {
      endpoint: `/test/${resourceId}`,
      error: null,
      retry: vi.fn(),
      source: "backend",
    };
    if (resourceId === "wallet")
      return { ...shared, data: payloads.check, status: "ready" };
    if (resourceId === "walletTransactions")
      return { ...shared, data: payloads.listCheck, status: "ready" };
    return { ...shared, data: null, status: "empty" };
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

/**
 * #3107 (founder decision, 29 Oct 2026, option A): the Wallet tells the member
 * from which day cashback becomes withdrawable only once the shop has paid
 * GoGoCash, with the date the server sends, on both Wallet designs.
 */
const GUIDE_MIX = "appTextRules,guideWallet";
/** 13 Nov 2026 00:00 in Bangkok, as the server sends it (17:00 UTC the day before). */
const CUT_OVER = "2026-11-12T17:00:00.000Z";
const NOTICE_LINE =
  "From 13 November 2026, cashback becomes withdrawable once the shop has paid GoGoCash. Until then it shows as Pending. Cashback approved before 13 November 2026 is not affected.";

const LIST_CHECK = {
  allConversions: [],
  totalsByStatusAndCurrency: [
    { status: "approved", totalTHB: 406.36, totalUSD: 11.34 },
  ],
  withdrawList: [],
  withdrawSumThbApproved: { netAmount: 0, count: 0 },
  withdrawSumThbPending: { netAmount: 0, count: 0 },
  withdrawFeeSumThbApproved: { feeAmount: 0, count: 0 },
  withdrawSumThbInProgress: { grossAmount: 0, count: 0 },
  walletAdjustmentSumThb: { netAmount: 0, count: 0 },
};

const CHECK = {
  netAmount: 8.55,
  netAmountTHB: 306.36,
  totalPayoutTHB: 306.36,
  totalPayoutUSD: 8.55,
};

function renderWallet() {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 390,
    writable: true,
  });
  act(() => window.dispatchEvent(new Event("resize")));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, null, createElement(CustomerWalletScreen)),
    ),
  );
}

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = GUIDE_MIX;
});

describe("#3107 Wallet > the paid-only notice", () => {
  it("guide page > given the server announces the cut-over > then the notice names the Bangkok day", async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = { ...CHECK, paidOnlyWithdrawFrom: CUT_OVER };
    renderWallet();

    expect(
      (await screen.findByTestId("wallet-paid-only-notice")).textContent,
    ).toBe(NOTICE_LINE);
    expect(screen.getByTestId("guide-wallet-title")).toBeTruthy();
  });

  it("guide page > given no cut-over from the server > then no notice", async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = CHECK;
    renderWallet();

    await screen.findByTestId("guide-wallet-title");
    expect(screen.queryByTestId("wallet-paid-only-notice")).toBeNull();
  });

  it("guide page > given a cut-over that is not the server's ISO instant > then no notice rather than a wrong date", async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = { ...CHECK, paidOnlyWithdrawFrom: "13 Nov 2026" };
    renderWallet();

    await screen.findByTestId("guide-wallet-title");
    expect(screen.queryByTestId("wallet-paid-only-notice")).toBeNull();
  });

  it("today's page > given the design mix off and the cut-over > then the notice shows there too", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    payloads.listCheck = LIST_CHECK;
    payloads.check = { ...CHECK, paidOnlyWithdrawFrom: CUT_OVER };
    renderWallet();

    expect(
      (await screen.findByTestId("wallet-paid-only-notice")).textContent,
    ).toBe(NOTICE_LINE);
    expect(screen.queryByTestId("guide-wallet-title")).toBeNull();
  });
});
