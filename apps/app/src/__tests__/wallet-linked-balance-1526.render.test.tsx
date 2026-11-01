import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1526 — a linked member's wallet must show the same MyCashback and pending
 * figures the admin balance call shows. An unlinked member stays on the
 * existing path: the MyCashback frame stays hidden, even if a payload still
 * carries a balance next to the unlinked flag.
 *
 * The phone page is the design-guide wallet (production default). The legacy
 * summary is what `EXPO_PUBLIC_DESIGN_MIX=none` still renders, and it has the
 * same gate.
 */

const LINKED_MYCASHBACK = {
  availableTHB: 302.74,
  availableUSD: 8.45,
  totalMyCashbackTHB: 302.74,
  totalMyCashbackUSD: 8.45,
};

const UNLINKED_WITH_STALE_BALANCE = {
  ...LINKED_MYCASHBACK,
  myCashbackUserUnlinked: true as const,
};

const payloads = vi.hoisted(() => ({
  check: {
    netAmount: 0,
    netAmountTHB: 0,
    totalPayoutTHB: 0,
    totalPayoutUSD: 0,
  } as Record<string, unknown>,
  listCheck: {
    allConversions: [] as unknown[],
    totalsByStatusAndCurrency: [] as { status: string; totalTHB: number }[],
    withdrawList: [] as unknown[],
  },
  myCashback: null as Record<string, unknown> | null,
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
      apiUrl: "https://api.test",
    }),
  };
});

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "6a4f947670415b9562d70340",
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
    if (resourceId === "wallet") {
      return { ...shared, data: payloads.check, status: "ready" };
    }
    if (resourceId === "walletTransactions") {
      return { ...shared, data: payloads.listCheck, status: "ready" };
    }
    if (resourceId === "walletMyCashback") {
      return {
        ...shared,
        data: payloads.myCashback,
        status: payloads.myCashback ? "ready" : "loading",
      };
    }
    return { ...shared, data: null, status: "empty" };
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

function renderWallet(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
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

function legacyMetricText(testID: string): string {
  return screen.getByTestId(testID).textContent ?? "";
}

describe("#1526 linked wallet shows the admin figures", () => {
  afterEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  });

  beforeEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    payloads.myCashback = null;
    payloads.listCheck = {
      allConversions: [],
      totalsByStatusAndCurrency: [],
      withdrawList: [],
    };
  });

  it("given a linked member with MyCashback 302.74 and pending 158.53 > then both amounts show", async () => {
    payloads.myCashback = LINKED_MYCASHBACK;
    payloads.listCheck = {
      allConversions: [],
      totalsByStatusAndCurrency: [{ status: "pending", totalTHB: 158.53 }],
      withdrawList: [],
    };
    renderWallet(1280);

    const myCashback = await screen.findByTestId("wallet-metric-mycashback");
    expect(myCashback.textContent).toContain("302.74");
    const dashboard = screen.getByTestId("wallet-dashboard");
    expect(within(dashboard).getByText("Pending")).toBeTruthy();
    expect(dashboard.textContent).toContain("158.53");
    expect(
      screen.queryByTestId("wallet-unlinked-cashback-notice"),
    ).toBeNull();
  });

  it("given an unlinked member > then the MyCashback amount stays hidden and the notice stays", async () => {
    payloads.myCashback = UNLINKED_WITH_STALE_BALANCE;
    payloads.listCheck = {
      allConversions: [],
      totalsByStatusAndCurrency: [],
      withdrawList: [],
    };
    renderWallet(1280);

    await screen.findByTestId("wallet-unlinked-cashback-notice");
    expect(screen.queryByTestId("wallet-metric-mycashback")).toBeNull();
    expect(screen.queryByText("302.74")).toBeNull();
    expect(legacyMetricText("wallet-dashboard")).toContain("0.00");
  });
});

describe("#1526 phone guide wallet", () => {
  afterEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  });

  beforeEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideWallet";
    payloads.myCashback = null;
    payloads.listCheck = {
      allConversions: [],
      totalsByStatusAndCurrency: [],
      withdrawList: [],
    };
  });

  it("given a linked member with MyCashback 302.74 and pending 158.53 > then both tiles show", async () => {
    payloads.myCashback = LINKED_MYCASHBACK;
    payloads.listCheck = {
      allConversions: [],
      totalsByStatusAndCurrency: [{ status: "pending", totalTHB: 158.53 }],
      withdrawList: [],
    };
    renderWallet(390);

    expect(
      (await screen.findByTestId("guide-wallet-tile-mycashback")).textContent,
    ).toContain("302.74");
    expect(screen.getByTestId("guide-wallet-tile-pending").textContent).toContain(
      "158.53",
    );
  });

  it("given an unlinked member > then the MyCashback tile stays hidden", async () => {
    payloads.myCashback = UNLINKED_WITH_STALE_BALANCE;
    renderWallet(390);

    await screen.findByTestId("guide-wallet-tile-pending");
    expect(screen.queryByTestId("guide-wallet-tile-mycashback")).toBeNull();
    expect(screen.queryByText("302.74")).toBeNull();
    expect(screen.getByTestId("guide-wallet-tile-pending").textContent).toContain(
      "0.00",
    );
  });
});
