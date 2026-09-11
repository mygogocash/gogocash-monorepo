import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WALLET_CURRENCY_CONVERT_NOTICE_THB } from "@mobile/account/walletCurrencyConvertNotice";

/**
 * #2625 — proves the WIRING for the pending foreign-currency convert notice.
 * Predicate coverage lives in wallet-currency-convert-notice.test.ts.
 */
const sessionRegion = vi.hoisted(() => ({ current: "TH" as string }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend" }),
}));

vi.mock("@mobile/account/useProfileWalletAmount", () => ({
  useLinkedMyCashbackAvailableTHB: () => null,
  useMyCashbackAccountLinked: () => true,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    region: sessionRegion.current,
    userId: "user-1",
  }),
}));

vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: ({ resourceId }: { resourceId: string }) => {
    if (resourceId === "wallet") {
      return {
        data: {
          netAmount: 10,
          netAmountTHB: 10,
          totalPayoutTHB: 10,
          totalPayoutUSD: 0,
        },
        status: "ready",
      };
    }
    if (resourceId === "walletTransactions") {
      return {
        data: [
          {
            amount: "+0.41",
            brand: "Klook Travel",
            brandIsLabel: false,
            currency: "USD",
            dateLabel: "Sep 10, 2026",
            id: "conv-usd",
            identifiers: [],
            info: "Awaiting store confirmation",
            infoIsOrderId: false,
            infoIsStatusFallback: true,
            kind: "earn",
            status: "pending",
            statusLabel: "Pending",
            ts: 1,
          },
        ],
        status: "ready",
      };
    }
    return { data: {}, status: "ready" };
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

function renderScreen() {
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

describe("#2625 wallet currency convert notice wiring", () => {
  beforeEach(() => {
    sessionRegion.current = "TH";
  });

  it("currency convert notice > given Thailand with pending USD cashback > then the notice renders", async () => {
    renderScreen();

    await waitFor(() => {
      expect(screen.getByTestId("wallet-currency-convert-notice")).toBeTruthy();
    });
    expect(
      screen.getByText(WALLET_CURRENCY_CONVERT_NOTICE_THB),
    ).toBeTruthy();
  });
});
