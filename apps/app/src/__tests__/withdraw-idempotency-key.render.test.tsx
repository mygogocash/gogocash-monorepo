import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Hermes exposes no `crypto` global, so a `globalThis.crypto?.randomUUID`
 * lookup falls through to its fallback on Android. Withdraw commands take their
 * Idempotency-Key from secureRandomUUID (expo-crypto's CSPRNG, with a
 * getRandomValues fallback on older web engines — see secure-random-id.test).
 */

const NATIVE_UUID = "5b0c1f7e-3a2d-4c8b-9e61-7d4f2a9c0b13";

const backend = vi.hoisted(() => ({ post: vi.fn() }));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: { _id: "customer-1", access_token: "private-backend-jwt" },
}));
const nativeCrypto = vi.hoisted(() => ({ randomUUID: vi.fn() }));

vi.mock("@mobile/security/secureRandomId", () => ({
  secureRandomUUID: nativeCrypto.randomUUID,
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

import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

describe("CustomerMoneyActionScreen withdraw Idempotency-Key", () => {
  beforeEach(() => {
    backend.post.mockReset();
    auth.getSession.mockReset();
    auth.getSession.mockResolvedValue(auth.session);
    nativeCrypto.randomUUID.mockReset();
    nativeCrypto.randomUUID.mockReturnValue(NATIVE_UUID);
    globalThis.localStorage.clear();
  });

  it("mints a new command's key with secureRandomUUID", async () => {
    backend.post.mockImplementation((path: string) => {
      if (path === "/withdraw/bank-transfer") {
        return Promise.resolve({
          data: { _id: "withdraw-1", status: "pending" },
          message: "Withdraw request created",
          status: "success",
        });
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    render(
      createElement(
        QueryClientProvider,
        {
          client: new QueryClient({
            defaultOptions: { queries: { retry: false } },
          }),
        },
        createElement(CustomerMoneyActionScreen, { mode: "withdraw" }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("withdraw-bank-select").textContent).toContain(
        "Bangkok Bank",
      ),
    );
    fireEvent.change(screen.getByPlaceholderText("0.00"), {
      target: { value: "1000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() =>
      expect(backend.post).toHaveBeenCalledWith(
        "/withdraw/bank-transfer",
        expect.anything(),
        expect.objectContaining({ "Idempotency-Key": NATIVE_UUID }),
        expect.anything(),
      ),
    );
    expect(nativeCrypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it("has no crypto-global fallback left on either withdraw path", () => {
    const source = readFileSync(
      resolve(__dirname, "../screens/CustomerMoneyActionScreen.tsx"),
      "utf8",
    );
    expect(source).toContain(
      'import { secureRandomUUID } from "@mobile/security/secureRandomId";',
    );
    expect(source).not.toContain("globalThis.crypto");
    expect(source).not.toMatch(/`\$\{Date\.now\(\)\}-\$\{decision\.amount\}`/);
  });
});
