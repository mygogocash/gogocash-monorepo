import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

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
 * #3473: since the new design became the default (owner, 2026-10-23), the phone
 * Wallet is the design-guide page, and it never rendered the bank-details
 * correction panel. A member asked to fix their details could not do it on a
 * phone. The panel is back on that page, with the deadline.
 */
const AWAITING = {
  _id: "wd-await",
  account_name: "Somchai Jaidee",
  account_number: "1234567890",
  amount_net: 490,
  amount_total: 500,
  bank_name: "SCB",
  createdAt: "2026-11-01T03:00:00.000Z",
  currency: "THB",
  method: "bank_transfer",
  payout_correction_expires_at: "2026-11-24T17:00:00.000Z",
  payout_correction_fields: ["account_number"],
  status: "awaiting_payout_details",
};

const LIST_CHECK = {
  allConversions: [],
  totalsByStatusAndCurrency: [
    { status: "approved", totalTHB: 406.36, totalUSD: 11.34 },
  ],
  withdrawList: [AWAITING],
  withdrawSumThbApproved: { netAmount: 0, count: 0 },
  withdrawSumThbPending: { netAmount: 490, count: 1 },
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

const DEADLINE_LINE =
  "Update your bank details by 24 Nov 2026. If they are not updated in time, the request ends and the full amount, including the fee, goes back to your balance.";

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

describe("phone Wallet (design guide) > the bank-details correction panel (#3473)", () => {
  it("given a withdrawal waiting on bank details > then the panel shows on the guide page, with its last day", async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = CHECK;
    renderWallet();

    expect(
      await screen.findByTestId("payout-detail-correction-panel"),
    ).toBeTruthy();
    expect(screen.getByTestId("guide-wallet-title")).toBeTruthy();
    expect(
      screen.getByTestId("payout-detail-correction-deadline").textContent,
    ).toBe(DEADLINE_LINE);
  });

  it('given a withdrawal waiting on bank details > then the panel sits above "Cashback status"', async () => {
    payloads.listCheck = LIST_CHECK;
    payloads.check = CHECK;
    renderWallet();

    const panel = await screen.findByTestId("payout-detail-correction-panel");
    const cashbackStatus = screen.getByText("Cashback status");
    // DOCUMENT_POSITION_FOLLOWING: the section comes after the panel, so the
    // member sees the request before the status tiles.
    expect(
      panel.compareDocumentPosition(cashbackStatus) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("given nothing waiting on bank details > then no panel", async () => {
    payloads.listCheck = { ...LIST_CHECK, withdrawList: [] };
    payloads.check = CHECK;
    renderWallet();

    await screen.findByTestId("guide-wallet-title");
    expect(screen.queryByTestId("payout-detail-correction-panel")).toBeNull();
  });
});
