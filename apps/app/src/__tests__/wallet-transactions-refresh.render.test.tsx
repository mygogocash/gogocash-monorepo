import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Wallet "View more" (/wallet/transactions, design mix only): the account shell
 * owns the page scroller, so it carries the one RefreshControl, and a pull
 * re-reads the member's transactions (the same list the Wallet page reads).
 */
const rows = vi.hoisted(() => ({ retry: vi.fn(async () => undefined) }));
const screenSize = vi.hoisted(() => ({ width: 390 }));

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

vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));

// The transactions resource, with its refetch watched.
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: Parameters<typeof actual.useCustomerAccountResource>[0]) =>
      options.resourceId === "walletTransactions"
        ? { data: [], endpoint: "/wallet/list-check", error: null, retry: rows.retry, source: "backend", status: "ready" }
        : actual.useCustomerAccountResource(options),
  };
});

import WalletTransactionsRoute from "../../app/wallet/transactions";
import { getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideWallet";
  screenSize.width = 390;
  rows.retry.mockClear();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("All transactions · pull to refresh", () => {
  it("given a pull > one RefreshControl on the page scroller, and the transactions are read again", async () => {
    const { container } = render(createElement(WalletTransactionsRoute));
    expect(screen.getByTestId("guide-wallet-all-header")).toBeTruthy();
    expect(getOnlyRefreshControl(container).element?.contains(screen.getByTestId("guide-wallet-all-header"))).toBe(true);
    await pullToRefresh(container);
    expect(rows.retry).toHaveBeenCalled();
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });
});
