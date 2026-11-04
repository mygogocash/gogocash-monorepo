import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PI-SPEC §7 — the bank-transfer submit and the payout-method save attach
 * Play Integrity headers, ask for a remediation dialog on a refusal, and then
 * show the code-based device copy. The native bridge is out of reach in
 * happy-dom, so the helper's two effectful entry points are replaced and the
 * real copy mapping is kept.
 */
const backend = vi.hoisted(() => ({ post: vi.fn() }));
const integrity = vi.hoisted(() => ({
  getPlayIntegrityHeaders: vi.fn(),
  maybeShowPlayIntegrityRemediation: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  session: {
    _id: "customer-1",
    access_token: "private-backend-jwt",
    // Set per test: a stablecoin-only market opens the manual (crypto) rail.
    market: undefined as string | undefined,
  },
}));
const observability = vi.hoisted(() => ({ captureHandledException: vi.fn() }));
const payoutMethods = vi.hoisted(() => ({ saveMethod: vi.fn() }));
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
  captureHandledException: observability.captureHandledException,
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
    saveMethod: payoutMethods.saveMethod,
    status: "ready",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@mobile/withdraw/playIntegrity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/withdraw/playIntegrity")>()),
  getPlayIntegrityHeaders: integrity.getPlayIntegrityHeaders,
  maybeShowPlayIntegrityRemediation: integrity.maybeShowPlayIntegrityRemediation,
}));

import { ApiError } from "@mobile/api/client";
import { playIntegrityErrorMessages } from "@mobile/i18n/toastMessages";
import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

// Obviously fake values; real tokens never belong in fixtures.
const INTEGRITY_RESULT = {
  handle: "fake-handle-1",
  headers: {
    "X-Play-Integrity-Nonce": "FAKEnonceFAKEnonceFAKEnonceFAKEnonceFAKEnon",
    "X-Play-Integrity-Token": "fake.integrity.token",
  },
};

// Errors render as "• {copy}", so match the copy inside the bullet line.
function inBanner(copy: string): RegExp {
  return new RegExp(copy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

function renderScreen(mode: "methodCreate" | "withdraw") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode }),
    ),
  );
}

function enterValidWithdrawal() {
  fireEvent.change(screen.getByPlaceholderText("0.00"), {
    target: { value: "1000" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Select your bank:/ }));
  fireEvent.click(screen.getByRole("button", { name: "Bangkok Bank" }));
}

function enterValidManualWithdrawal() {
  fireEvent.change(screen.getByPlaceholderText("0.00"), {
    target: { value: "25" },
  });
  fireEvent.change(screen.getByPlaceholderText("0x… MiniPay wallet address"), {
    target: { value: `0x${"a".repeat(40)}` },
  });
}

function manualCalls() {
  return backend.post.mock.calls.filter(
    ([path]) => path === "/withdraw/request-manual",
  );
}

function bankTransferCalls() {
  return backend.post.mock.calls.filter(
    ([path]) => path === "/withdraw/bank-transfer",
  );
}

describe("Play Integrity on the withdraw screen", () => {
  beforeEach(() => {
    backend.post.mockReset();
    auth.getSession.mockReset();
    auth.getSession.mockResolvedValue(auth.session);
    observability.captureHandledException.mockReset();
    payoutMethods.saveMethod.mockReset();
    integrity.getPlayIntegrityHeaders.mockReset();
    integrity.getPlayIntegrityHeaders.mockResolvedValue(INTEGRITY_RESULT);
    integrity.maybeShowPlayIntegrityRemediation.mockReset();
    integrity.maybeShowPlayIntegrityRemediation.mockResolvedValue(false);
    for (const spy of Object.values(analytics)) spy.mockReset();
    globalThis.localStorage.clear();
    auth.session.market = undefined;
  });

  it("bank transfer > challenges for the same Idempotency-Key and sends the integrity headers with it", async () => {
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

    renderScreen("withdraw");
    enterValidWithdrawal();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    await waitFor(() => expect(bankTransferCalls()).toHaveLength(1));
    const [, , headers, requestOptions] = bankTransferCalls()[0];
    const idempotencyKey = (headers as Record<string, string>)["Idempotency-Key"];
    expect(idempotencyKey).toEqual(expect.any(String));
    expect(headers).toEqual({
      "Idempotency-Key": idempotencyKey,
      ...INTEGRITY_RESULT.headers,
    });
    expect(requestOptions).toEqual({
      expectedSessionIdentity: {
        accessToken: "private-backend-jwt",
        accountId: "customer-1",
      },
    });
    expect(integrity.getPlayIntegrityHeaders).toHaveBeenCalledTimes(1);
    expect(integrity.getPlayIntegrityHeaders).toHaveBeenCalledWith({
      action: "withdraw.bank_transfer",
      idempotencyKey,
      post: expect.any(Function),
    });
    expect(integrity.maybeShowPlayIntegrityRemediation).not.toHaveBeenCalled();
  });

  it("bank transfer refused > offers the remediation dialog, then shows the device copy without reporting a crash", async () => {
    const refusal = new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_FAILED",
      undefined,
      undefined,
      { remediation: "GET_INTEGRITY" },
    );
    backend.post.mockImplementation((path: string) => {
      if (path !== "/withdraw/bank-transfer") {
        throw new Error(`Unexpected POST ${path}`);
      }
      return Promise.reject(refusal);
    });

    renderScreen("withdraw");
    enterValidWithdrawal();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    expect(
      await screen.findByText(inBanner(playIntegrityErrorMessages.deviceNotVerified)),
    ).toBeTruthy();
    expect(integrity.maybeShowPlayIntegrityRemediation).toHaveBeenCalledWith(
      refusal,
      INTEGRITY_RESULT,
    );
    expect(screen.queryByText(/Could not complete withdrawal/)).toBeNull();
    expect(observability.captureHandledException).not.toHaveBeenCalledWith(
      refusal,
      expect.anything(),
    );

    // A second tap is a new attempt: fresh challenge, same command key. Let the
    // refusal's state settle first: under CI load a click on the button as it
    // leaves its busy state is dropped (the #2219 findBy-then-click race).
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(bankTransferCalls()).toHaveLength(2));
    expect(integrity.getPlayIntegrityHeaders).toHaveBeenCalledTimes(2);
    const firstKey = (bankTransferCalls()[0][2] as Record<string, string>)["Idempotency-Key"];
    const secondKey = (bankTransferCalls()[1][2] as Record<string, string>)["Idempotency-Key"];
    expect(secondKey).toBe(firstKey);
    expect(integrity.getPlayIntegrityHeaders).toHaveBeenLastCalledWith(
      expect.objectContaining({ idempotencyKey: firstKey }),
    );
  });

  it("verification outage > shows the temporary-unavailable copy, not the generic failure", async () => {
    backend.post.mockImplementation((path: string) => {
      if (path !== "/withdraw/bank-transfer") {
        throw new Error(`Unexpected POST ${path}`);
      }
      return Promise.reject(
        new ApiError(
          playIntegrityErrorMessages.verificationUnavailable,
          503,
          "PLAY_INTEGRITY_UNAVAILABLE",
        ),
      );
    });

    renderScreen("withdraw");
    enterValidWithdrawal();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

    expect(
      await screen.findByText(inBanner(playIntegrityErrorMessages.verificationUnavailable)),
    ).toBeTruthy();
    expect(screen.queryByText(/Could not complete withdrawal/)).toBeNull();
    expect(screen.queryByText(/Connection interrupted/)).toBeNull();
  });

  it("payout-method save refused > shows the device copy and keeps it out of error tracking", async () => {
    const refusal = new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_REQUIRED",
    );
    payoutMethods.saveMethod.mockRejectedValue(refusal);

    renderScreen("methodCreate");
    fireEvent.change(
      screen.getByPlaceholderText("Select bank (e.g. SCB, Kasikorn)"),
      { target: { value: "Bangkok Bank" } },
    );
    fireEvent.change(screen.getByPlaceholderText("Account Number"), {
      target: { value: "1234567890" },
    });
    fireEvent.change(screen.getByPlaceholderText("Full Name"), {
      target: { value: "เอดา เลิฟเลซ" },
    });
    fireEvent.change(screen.getByPlaceholderText("English Name"), {
      target: { value: "Ada Lovelace" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));

    expect(
      await screen.findByText(inBanner(playIntegrityErrorMessages.deviceNotVerified)),
    ).toBeTruthy();
    expect(
      screen.queryByText(/Could not save your withdrawal method/),
    ).toBeNull();
    expect(observability.captureHandledException).not.toHaveBeenCalled();
  });
  describe("manual (stablecoin) withdrawal", () => {
    beforeEach(() => {
      // VN is stablecoin-only, so the crypto rail is the only one offered on
      // every platform, native Android included.
      auth.session.market = "VN";
    });

    it("Android > challenges for the same Idempotency-Key and sends the integrity headers with it", async () => {
      backend.post.mockImplementation((path: string) => {
        if (path === "/withdraw/request-manual") {
          return Promise.resolve({
            data: { _id: "withdraw-manual-1", status: "pending" },
            success: true,
          });
        }
        return Promise.reject(new Error(`Unexpected POST ${path}`));
      });

      renderScreen("withdraw");
      enterValidManualWithdrawal();
      fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

      await waitFor(() => expect(manualCalls()).toHaveLength(1));
      const [, body, headers, requestOptions] = manualCalls()[0];
      expect(body).toEqual({
        address: `0x${"a".repeat(40)}`,
        amount: 25,
        currency: expect.any(String),
      });
      const idempotencyKey = (headers as Record<string, string>)["Idempotency-Key"];
      expect(idempotencyKey).toEqual(expect.any(String));
      expect(headers).toEqual({
        "Idempotency-Key": idempotencyKey,
        ...INTEGRITY_RESULT.headers,
      });
      expect(requestOptions).toEqual({
        expectedSessionIdentity: {
          accessToken: "private-backend-jwt",
          accountId: "customer-1",
        },
      });
      expect(integrity.getPlayIntegrityHeaders).toHaveBeenCalledTimes(1);
      expect(integrity.getPlayIntegrityHeaders).toHaveBeenCalledWith({
        action: "withdraw.manual",
        idempotencyKey,
        post: expect.any(Function),
      });
      expect(bankTransferCalls()).toHaveLength(0);
    });

    it("web > sends only the Idempotency-Key and never asks for a challenge", async () => {
      const actual = await vi.importActual<
        typeof import("@mobile/withdraw/playIntegrity")
      >("@mobile/withdraw/playIntegrity");
      // The real helper: happy-dom renders react-native-web, so Platform.OS is "web".
      integrity.getPlayIntegrityHeaders.mockImplementation(
        actual.getPlayIntegrityHeaders,
      );
      backend.post.mockImplementation((path: string) => {
        if (path === "/withdraw/request-manual") {
          return Promise.resolve({
            data: { _id: "withdraw-manual-1", status: "pending" },
            success: true,
          });
        }
        return Promise.reject(new Error(`Unexpected POST ${path}`));
      });

      renderScreen("withdraw");
      enterValidManualWithdrawal();
      fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

      await waitFor(() => expect(manualCalls()).toHaveLength(1));
      const [, , headers] = manualCalls()[0];
      expect(Object.keys(headers as Record<string, string>)).toEqual([
        "Idempotency-Key",
      ]);
      expect(
        backend.post.mock.calls.filter(
          ([path]) => path === actual.PLAY_INTEGRITY_CHALLENGE_PATH,
        ),
      ).toHaveLength(0);
    });

    it("refused > offers the remediation dialog, then shows the device copy", async () => {
      const refusal = new ApiError(
        playIntegrityErrorMessages.deviceNotVerified,
        403,
        "PLAY_INTEGRITY_FAILED",
        undefined,
        undefined,
        { remediation: "GET_INTEGRITY" },
      );
      backend.post.mockImplementation((path: string) =>
        path === "/withdraw/request-manual"
          ? Promise.reject(refusal)
          : Promise.reject(new Error(`Unexpected POST ${path}`)),
      );

      renderScreen("withdraw");
      enterValidManualWithdrawal();
      fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

      expect(
        await screen.findByText(inBanner(playIntegrityErrorMessages.deviceNotVerified)),
      ).toBeTruthy();
      expect(integrity.maybeShowPlayIntegrityRemediation).toHaveBeenCalledWith(
        refusal,
        INTEGRITY_RESULT,
      );
      expect(screen.queryByText(/Could not complete withdrawal/)).toBeNull();
      expect(observability.captureHandledException).not.toHaveBeenCalledWith(
        refusal,
        expect.anything(),
      );
    });
  });
});
