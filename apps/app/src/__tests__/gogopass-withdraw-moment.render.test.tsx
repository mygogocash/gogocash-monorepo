import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GoGoPassUpsellAudience } from "@mobile/billing/upsell/gogoPassUpsellModel";

/*
 * Slice B4 on the real withdraw screen: behind EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL
 * a prospect sees one non-blocking row below the withdraw card, and a member
 * sees the server's own waiver quote as a fee line item. With the flag off the
 * screen is unchanged and makes no extra request.
 */

const backend = vi.hoisted(() => ({ post: vi.fn() }));
const audience = vi.hoisted(() => ({
  current: { kind: "hidden" } as GoGoPassUpsellAudience,
}));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: { _id: "customer-1", access_token: "private-backend-jwt" },
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.example.com",
  }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: vi.fn(),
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
      fee: { fee_withdraw_thb: 20, minimum_withdraw_thb: 300 },
      netAmount: 3_000,
      netAmountTHB: 3_000,
      totalPayoutTHB: 0,
      totalPayoutUSD: 0,
    },
    status: "ready",
  }),
}));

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
        type: "bank",
      },
    ],
    saveMethod: vi.fn(),
    status: "ready",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@mobile/billing/upsell/useGoGoPassUpsellAudience", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/billing/upsell/useGoGoPassUpsellAudience")
  >("@mobile/billing/upsell/useGoGoPassUpsellAudience");
  return { ...actual, useGoGoPassUpsellAudience: () => audience.current };
});

import { setGoGoPassUpsellCapStoreForTests } from "@mobile/billing/upsell/gogoPassUpsellCap";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

const POLICY = { questBoostPercent: 20, waiverCapSatang: 2_000, waiversPerMonth: 2 };
const PROSPECT_ROW = "With GoGoPass this ฿20 fee would be ฿0 (2 a month)";
const FLAG = "EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL";
const originalFlag = process.env[FLAG];

const MEMBER_QUOTE = {
  available_balance: 3_000,
  base_fee: 20,
  currency: "THB",
  discount: 20,
  final_fee: 0,
  min_withdraw: 300,
  remaining_cashback: 2_000,
  you_will_receive: 1_000,
  gogopass_waiver: {
    discount: 20,
    periodEnd: "2026-10-15T00:00:00.000Z",
    periodStart: "2026-09-15T00:00:00.000Z",
    remainingAfterClaim: 1,
    slot: 1,
  },
};

function renderWithdraw() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode: "withdraw" }),
    ),
  );
}

function enterAmount(value: string) {
  fireEvent.change(screen.getByPlaceholderText("0.00"), { target: { value } });
}

beforeEach(() => {
  // The base GoGoPass flag fails closed (brief section 9); these tests switch
  // only the upsell flag.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  backend.post.mockReset();
  auth.getSession.mockReset();
  auth.getSession.mockResolvedValue(auth.session);
  audience.current = { kind: "hidden" };
  const values = new Map<string, string>();
  setGoGoPassUpsellCapStoreForTests({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  });
  globalThis.localStorage.clear();
});

afterEach(() => {
  cleanup();
  setGoGoPassUpsellCapStoreForTests(null);
  if (originalFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = originalFlag;
  vi.unstubAllEnvs();
});

describe("withdraw GoGoPass moment", () => {
  it("flag off: no row and no preview request, even for a prospect or member", async () => {
    delete process.env[FLAG];
    audience.current = { kind: "prospect", policy: POLICY };
    renderWithdraw();
    enterAmount("1000");
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(screen.queryByText(PROSPECT_ROW)).toBeNull();
    expect(backend.post).not.toHaveBeenCalled();
  });

  it("prospect: one dismissible row from this withdrawal's real fee, fee rows unchanged", async () => {
    process.env[FLAG] = "1";
    audience.current = { kind: "prospect", policy: POLICY };
    renderWithdraw();
    expect(screen.queryByText(PROSPECT_ROW)).toBeNull();
    enterAmount("1000");
    expect(await screen.findByText(PROSPECT_ROW)).toBeTruthy();
    expect(screen.getByText("20.00 THB")).toBeTruthy();
    expect(screen.queryByText(/GoGoPass waiver/)).toBeNull();
    expect(backend.post).not.toHaveBeenCalled();
  });

  it("member: shows the server's waiver as a line item and the waived total", async () => {
    process.env[FLAG] = "1";
    audience.current = { kind: "member", periodType: "normal", policy: POLICY };
    backend.post.mockImplementation(async (path: string) => {
      if (path === "/withdraw/preview-fee") return MEMBER_QUOTE;
      throw new Error(`unexpected ${path}`);
    });
    renderWithdraw();
    enterAmount("1000");

    expect(
      await screen.findByText("GoGoPass waiver (1 of 2 this month)", undefined, {
        timeout: 2_000,
      }),
    ).toBeTruthy();
    expect(backend.post).toHaveBeenCalledWith(
      "/withdraw/preview-fee",
      { amount: 1000, currency: "THB", method: "bank_transfer" },
      undefined,
      expect.objectContaining({ expectedSessionIdentity: expect.anything() }),
    );
    expect(screen.getByText("−20.00 THB")).toBeTruthy();
    expect(screen.getByText("0.00 THB")).toBeTruthy();
    // The amount row and "You will receive" both read 1,000.00: the fee is waived.
    expect(screen.getAllByText("1,000.00 THB")).toHaveLength(2);
    expect(screen.queryByText("Coupon discount")).toBeNull();
    expect(screen.queryByText(PROSPECT_ROW)).toBeNull();
  });

  it("member: a quote without a waiver leaves the local fee untouched", async () => {
    process.env[FLAG] = "1";
    audience.current = { kind: "member", periodType: "normal", policy: POLICY };
    backend.post.mockResolvedValue({
      ...MEMBER_QUOTE,
      discount: 0,
      final_fee: 20,
      you_will_receive: 980,
      gogopass_waiver: undefined,
    });
    renderWithdraw();
    enterAmount("1000");
    await waitFor(() => expect(backend.post).toHaveBeenCalled(), { timeout: 2_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/GoGoPass waiver/)).toBeNull();
    expect(screen.getByText("20.00 THB")).toBeTruthy();
  });
});
