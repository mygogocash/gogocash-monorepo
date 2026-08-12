import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1732 — proves the WIRING, not the predicate (that is covered exhaustively by
 * wallet-unclaimed-cashback-notice.test.ts). This cannot be verified in the
 * browser or in fixtures mode: the notice is deliberately suppressed whenever
 * `liveMetrics` is null, which is exactly what fixtures mode produces. Backend
 * mode with an all-zero live wallet is the only state that renders it.
 */
const linked = vi.hoisted(() => ({ current: false }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend" }),
}));

vi.mock("@mobile/account/useProfileWalletAmount", () => ({
  useLinkedMyCashbackAvailableTHB: () => null,
  useMyCashbackAccountLinked: () => linked.current,
}));

// All three wallet resources resolve ready. The wallet payload is a real
// CheckWithdrawResponse of zeros and list-check carries no status rows, so every
// metric maps to 0 — the exact shape #1732 reported.
vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: ({ resourceId }: { resourceId: string }) => {
    if (resourceId === "wallet") {
      return {
        data: {
          netAmount: 0,
          netAmountTHB: 0,
          totalPayoutTHB: 0,
          totalPayoutUSD: 0,
        },
        status: "ready",
      };
    }
    if (resourceId === "walletTransactions") {
      return { data: { totalsByStatusAndCurrency: [] }, status: "ready" };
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

describe("#1732 unlinked cashback notice wiring", () => {
  beforeEach(() => {
    linked.current = false;
  });

  it("unlinked cashback notice > given an unlinked member with an all-zero live wallet > then the notice renders", async () => {
    renderScreen();

    await waitFor(() => {
      expect(
        screen.getByTestId("wallet-unlinked-cashback-notice"),
      ).toBeTruthy();
    });
  });

  it("unlinked cashback notice > given a linked member > then the notice is absent", async () => {
    linked.current = true;
    renderScreen();

    await waitFor(() => {
      expect(screen.getByTestId("wallet-dashboard")).toBeTruthy();
    });
    expect(
      screen.queryByTestId("wallet-unlinked-cashback-notice"),
    ).toBeNull();
  });
});
