import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const flags = vi.hoisted(() => ({ mode: "enabled" as "enabled" | "hidden" }));
const mwa = vi.hoisted(() => ({ available: true, nativeModule: true }));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: {
    _id: "64b000000000000000000001",
    access_token: "private-backend-jwt",
  },
}));
const analytics = vi.hoisted(() => ({
  trackWithdrawBlocked: vi.fn(),
  trackWithdrawFailed: vi.fn(),
  trackWithdrawFormError: vi.fn(),
  trackWithdrawMethodSelected: vi.fn(),
  trackWithdrawStarted: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useLocalSearchParams: () => ({}) };
});
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.example.com",
  }),
}));
vi.mock("@mobile/config/featureFlags", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/featureFlags")>();
  return { ...actual, getSolanaWalletMode: () => flags.mode };
});
vi.mock("@mobile/solana/mobileWallet", () => ({
  createMobileWalletPlatformClient: vi.fn(),
  mobileWalletPlatformClient: {
    supportsMobileWallet: true,
    isAvailable: () => mwa.available,
    connect: vi.fn(),
    signConsent: vi.fn(),
    requiresSingleSession: () => false,
    signConsentSingleSession: vi.fn(),
  },
}));
vi.mock("@mobile/withdraw/solana/mwaNativeModule", () => ({
  isMobileWalletNativeModulePresent: () => mwa.nativeModule,
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: backend.get,
    patch: vi.fn(),
    post: backend.post,
  }),
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: auth.getSession }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => auth.session,
}));
vi.mock("@mobile/observability/client", () => ({
  captureHandledException: vi.fn(),
}));
vi.mock("@mobile/analytics/events", () => analytics);
vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({
    data: {
      fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 300 },
      netAmount: 3_000,
      netAmountTHB: 3_000,
      totalPayoutTHB: 0,
      totalPayoutUSD: 0,
    },
    status: "ready",
  }),
}));
vi.mock("@mobile/account/useProfileWalletAmount", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/account/useProfileWalletAmount")>();
  return { ...actual, useLinkedMyCashbackAvailableTHB: () => 500 };
});
vi.mock("@mobile/billing/upsell/useGoGoPassUpsellAudience", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@mobile/billing/upsell/useGoGoPassUpsellAudience")
    >();
  return { ...actual, isGoGoPassUpsellBuildEnabled: () => true };
});
vi.mock("@mobile/billing/upsell/GoGoPassMoments", async () => {
  const { Text } = await import("react-native");
  const { createElement: h } = await import("react");
  return {
    GoGoPassWithdrawMoment: () =>
      h(Text, { testID: "gogopass-withdraw-moment" }, "GoGoPass"),
  };
});
vi.mock("@mobile/withdraw/usePayoutMethods", () => ({
  usePayoutMethods: () => ({
    findMethodById: vi.fn(),
    methods: [
      {
        accountName: "Ada Lovelace",
        accountNo: "1234567890",
        bankName: "Bangkok Bank",
        id: "bank-1",
        isDefault: true,
        type: "bank" as const,
      },
    ],
    saveMethod: vi.fn(),
    status: "ready",
  }),
}));
vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

import { invalidateCustomerWalletQueries } from "@mobile/account/invalidateCustomerWalletQueries";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";
import { mobileWalletPlatformClient } from "@mobile/solana/mobileWallet";

/*
 * #2997 wiring in the frozen CustomerMoneyActionScreen: "Solana wallet (USDC)"
 * appears only when getSolanaWalletMode() is "enabled", the MWA module is
 * present and GET config agrees; while it is selected the bank selector,
 * coupons, the MyCashback toggle, the GoGoPass moment and the bank Withdraw
 * button are hidden and the Solana panel takes their place.
 */

const CONFIG = {
  enabled: true,
  unavailable_reason: null,
  cluster: "devnet",
  program_id: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
  usdc_mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  siws_domain: "app-staging.gogocash.co",
  siws_uri: "https://app-staging.gogocash.co",
  ledger_currency: "THB",
  min_payout_atomic: "1000000",
  max_payout_atomic: "5000000",
  active_withdrawal_id: null,
};

function renderWithdraw() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rendered = render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode: "withdraw" }),
    ),
  );
  return { ...rendered, queryClient };
}

const ACTIVE_ID = "cddbbad6db231771bc0060be";
const PROCESSING = {
  withdrawal_id: ACTIVE_ID,
  status: "pending",
  claim_state: "reserved",
  display_state: "processing",
  cluster: "devnet",
  recipient: "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4",
  payout_amount_atomic: "2673002",
  ledger_currency: "THB",
  deducted_minor: "10000",
  fee_minor: "1000",
  receipt_address: null,
  signature: null,
  explorer_url: null,
  created_at: "2026-10-02T06:21:10.000Z",
  finalized_at: null,
  next_poll_ms: 5000,
};

async function selectSolanaMethod() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Withdrawal Method" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Solana wallet (USDC)" }));
  return screen.findByTestId("solana-withdraw-panel");
}

const configCalls = () =>
  backend.get.mock.calls.filter(([path]) => path === "/withdraw/solana/config");

describe("CustomerMoneyActionScreen: Solana wallet (USDC) method", () => {
  beforeEach(() => {
    flags.mode = "enabled";
    mwa.available = true;
    mwa.nativeModule = true;
    vi.stubEnv("EXPO_PUBLIC_SOLANA_CLUSTER", "devnet");
    backend.get.mockReset();
    backend.get.mockImplementation(async (path: string) =>
      path === "/withdraw/solana/config" ? CONFIG : {},
    );
    backend.post.mockReset();
    backend.post.mockResolvedValue({});
    auth.getSession.mockResolvedValue(auth.session);
    analytics.trackWithdrawMethodSelected.mockReset();
    vi.mocked(invalidateCustomerWalletQueries).mockClear();
    vi.mocked(mobileWalletPlatformClient.connect).mockReset();
    globalThis.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("offers the method and swaps the bank form for the Solana panel", async () => {
    renderWithdraw();
    await waitFor(() => expect(configCalls()).toHaveLength(1));

    // Bank form first, with everything the Solana method hides.
    expect(screen.getByTestId("withdraw-bank-select")).toBeTruthy();
    expect(screen.getByTestId("withdraw-coupon-input")).toBeTruthy();
    expect(screen.getByTestId("withdraw-mycashback-toggle")).toBeTruthy();
    expect(screen.getByTestId("gogopass-withdraw-moment")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();

    fireEvent.click(
      await screen.findByRole("button", { name: "Withdrawal Method" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Solana wallet (USDC)" }),
    );

    expect(await screen.findByTestId("solana-withdraw-panel")).toBeTruthy();
    expect(screen.getByTestId("solana-withdraw-step-connect")).toBeTruthy();
    expect(screen.queryByTestId("withdraw-bank-select")).toBeNull();
    expect(screen.queryByTestId("withdraw-coupon-input")).toBeNull();
    expect(screen.queryByTestId("withdraw-mycashback-toggle")).toBeNull();
    expect(screen.queryByTestId("gogopass-withdraw-moment")).toBeNull();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    // The existing event carries only the method name.
    expect(analytics.trackWithdrawMethodSelected).toHaveBeenLastCalledWith(
      null,
      { method: "solana_usdc", isFirstTime: false },
    );

    // Back to the bank: the bank form returns.
    fireEvent.click(screen.getByRole("button", { name: "Withdrawal Method" }));
    fireEvent.click(screen.getByRole("button", { name: "Bank Transfer" }));
    expect(await screen.findByTestId("withdraw-bank-select")).toBeTruthy();
    expect(screen.queryByTestId("solana-withdraw-panel")).toBeNull();
  });

  it("stays invisible, with no config request, when the build ceiling is hidden", async () => {
    flags.mode = "hidden";
    renderWithdraw();
    expect(
      await screen.findByLabelText("Withdrawal Method: Bank Transfer"),
    ).toBeTruthy();
    expect(screen.queryByText("Solana wallet (USDC)")).toBeNull();
    expect(configCalls()).toHaveLength(0);
  });

  it("stays invisible, with no config request, when the MWA module is absent", async () => {
    mwa.available = false;
    renderWithdraw();
    expect(
      await screen.findByLabelText("Withdrawal Method: Bank Transfer"),
    ).toBeTruthy();
    expect(configCalls()).toHaveLength(0);
  });

  it("stays invisible, with no config request, on a binary without the MWA native module", async () => {
    mwa.nativeModule = false;
    renderWithdraw();
    expect(
      await screen.findByLabelText("Withdrawal Method: Bank Transfer"),
    ).toBeTruthy();
    expect(configCalls()).toHaveLength(0);
  });

  it.each([
    ["config says disabled", { ...CONFIG, enabled: false, unavailable_reason: "disabled" }],
    ["config is for mainnet", { ...CONFIG, cluster: "mainnet" }],
    ["config names the production SIWS URI", { ...CONFIG, siws_uri: "https://app.gogocash.co" }],
  ])("stays invisible when %s", async (_label, config) => {
    backend.get.mockImplementation(async (path: string) =>
      path === "/withdraw/solana/config" ? config : {},
    );
    renderWithdraw();
    await waitFor(() => expect(configCalls()).toHaveLength(1));
    expect(
      screen.getByLabelText("Withdrawal Method: Bank Transfer"),
    ).toBeTruthy();
    expect(screen.queryByText("Solana wallet (USDC)")).toBeNull();
  });

  it("while the rail is paused, an active withdrawal keeps the method listed and is followed read-only (§7.1)", async () => {
    backend.get.mockImplementation(async (path: string) =>
      path === "/withdraw/solana/config"
        ? {
            ...CONFIG,
            enabled: false,
            unavailable_reason: "paused",
            active_withdrawal_id: ACTIVE_ID,
          }
        : path === `/withdraw/solana/withdrawals/${ACTIVE_ID}`
          ? PROCESSING
          : {},
    );
    renderWithdraw();
    await waitFor(() => expect(configCalls()).toHaveLength(1));

    await selectSolanaMethod();
    expect(await screen.findByTestId("solana-withdraw-step-pending")).toBeTruthy();
    expect(screen.getByTestId("solana-withdraw-resumed")).toBeTruthy();
    expect(screen.queryByTestId("solana-withdraw-connect")).toBeNull();
    // Following the claim refreshes the wallet balance and history.
    await waitFor(() =>
      expect(invalidateCustomerWalletQueries).toHaveBeenCalled(),
    );
    expect(mobileWalletPlatformClient.connect).not.toHaveBeenCalled();
  });

  it("a config refetch that stops offering the rail keeps a mid-flow panel mounted", async () => {
    vi.mocked(mobileWalletPlatformClient.connect).mockReturnValue(
      new Promise(() => {}),
    );
    const { queryClient } = renderWithdraw();
    await waitFor(() => expect(configCalls()).toHaveLength(1));
    await selectSolanaMethod();
    fireEvent.click(screen.getByTestId("solana-withdraw-connect"));
    expect(await screen.findByTestId("solana-withdraw-step-connecting")).toBeTruthy();

    backend.get.mockImplementation(async (path: string) =>
      path === "/withdraw/solana/config"
        ? { ...CONFIG, enabled: false, unavailable_reason: "paused" }
        : {},
    );
    await queryClient.invalidateQueries({
      queryKey: ["withdraw", "solana", "config"],
    });
    await waitFor(() => expect(configCalls()).toHaveLength(2));

    expect(screen.getByTestId("solana-withdraw-panel")).toBeTruthy();
    expect(screen.getByTestId("solana-withdraw-step-connecting")).toBeTruthy();
    expect(screen.queryByTestId("withdraw-bank-select")).toBeNull();
  });

  it("an idle panel goes back to the bank form when a refetch stops offering the rail", async () => {
    const { queryClient } = renderWithdraw();
    await waitFor(() => expect(configCalls()).toHaveLength(1));
    await selectSolanaMethod();
    expect(screen.getByTestId("solana-withdraw-step-connect")).toBeTruthy();

    backend.get.mockImplementation(async (path: string) =>
      path === "/withdraw/solana/config"
        ? { ...CONFIG, enabled: false, unavailable_reason: "paused" }
        : {},
    );
    await queryClient.invalidateQueries({
      queryKey: ["withdraw", "solana", "config"],
    });
    expect(await screen.findByTestId("withdraw-bank-select")).toBeTruthy();
    expect(screen.queryByTestId("solana-withdraw-panel")).toBeNull();
  });
});
