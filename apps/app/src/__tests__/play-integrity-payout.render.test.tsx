import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PI-SPEC §7 — payout destinations (create, edit, correction) are money
 * redirects, so each save gets its own Play Integrity challenge. The helper's
 * effectful entry points are replaced; the real copy mapping is kept.
 */
const backend = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
}));
const integrity = vi.hoisted(() => ({
  getPlayIntegrityHeaders: vi.fn(),
  maybeShowPlayIntegrityRemediation: vi.fn(),
}));
const session = vi.hoisted(() => ({
  _id: "customer-1",
  access_token: "private-backend-jwt",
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
  getSharedMobileApiClient: async () => backend,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => session,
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
import { PayoutDetailCorrectionPanel } from "@mobile/components/PayoutDetailCorrectionPanel";
import { playIntegrityErrorMessages } from "@mobile/i18n/toastMessages";
import { usePayoutMethods } from "@mobile/withdraw/usePayoutMethods";

// Obviously fake values; real tokens never belong in fixtures.
const INTEGRITY_RESULT = {
  handle: "fake-handle-1",
  headers: {
    "X-Play-Integrity-Nonce": "FAKEnonceFAKEnonceFAKEnonceFAKEnonceFAKEnon",
    "X-Play-Integrity-Token": "fake.integrity.token",
  },
};
const REQUEST_OPTIONS = {
  expectedSessionIdentity: {
    accessToken: "private-backend-jwt",
    accountId: "customer-1",
  },
};
const SAVED_RECORD = {
  _id: "method-1",
  account_name: "Ada Lovelace",
  account_no: "1234567890",
  bank_code: "002",
  bank_name: "Bangkok Bank",
  is_default: true,
};
const DRAFT = {
  accountName: "Ada Lovelace",
  accountNo: "1234567890",
  bankName: "Bangkok Bank",
  isDefault: true,
  type: "bank" as const,
};

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

beforeEach(() => {
  backend.get.mockReset();
  backend.get.mockResolvedValue([]);
  backend.post.mockReset();
  backend.patch.mockReset();
  integrity.getPlayIntegrityHeaders.mockReset();
  integrity.getPlayIntegrityHeaders.mockResolvedValue(INTEGRITY_RESULT);
  integrity.maybeShowPlayIntegrityRemediation.mockReset();
  integrity.maybeShowPlayIntegrityRemediation.mockResolvedValue(true);
});

describe("usePayoutMethods with Play Integrity", () => {
  async function renderReadyHook() {
    const hook = renderHook(() => usePayoutMethods(), { wrapper });
    await waitFor(() => expect(hook.result.current.status).toBe("empty"));
    return hook;
  }

  it("create and edit > each save gets its own challenge and carries the headers", async () => {
    backend.post.mockResolvedValue({ data: SAVED_RECORD, message: "ok", status: "success" });
    backend.patch.mockResolvedValue(SAVED_RECORD);
    const { result } = await renderReadyHook();

    await act(async () => {
      await result.current.saveMethod(DRAFT);
    });
    await act(async () => {
      await result.current.saveMethod(DRAFT, "method-1");
    });

    expect(integrity.getPlayIntegrityHeaders).toHaveBeenNthCalledWith(1, {
      action: "withdraw.method_create",
      post: expect.any(Function),
    });
    expect(integrity.getPlayIntegrityHeaders).toHaveBeenNthCalledWith(2, {
      action: "withdraw.method_update",
      post: expect.any(Function),
    });
    expect(backend.post).toHaveBeenCalledWith(
      "/withdraw/methods",
      expect.objectContaining({ account_no: "1234567890" }),
      INTEGRITY_RESULT.headers,
      REQUEST_OPTIONS,
    );
    expect(backend.patch).toHaveBeenCalledWith(
      "/withdraw/methods/method-1",
      expect.objectContaining({ account_no: "1234567890" }),
      INTEGRITY_RESULT.headers,
      REQUEST_OPTIONS,
    );
  });

  it("challenge goes through the shared client pinned to the saving account", async () => {
    backend.post.mockImplementation(async (path: string) =>
      path === "/play-integrity/challenge"
        ? { enabled: false }
        : { data: SAVED_RECORD, message: "ok", status: "success" },
    );
    integrity.getPlayIntegrityHeaders.mockImplementation(
      async ({ post }: { post: (path: string, body: unknown, options: { signal: AbortSignal }) => Promise<unknown> }) => {
        await post("/play-integrity/challenge", { action: "withdraw.method_create" }, {
          signal: new AbortController().signal,
        });
        return { headers: {} };
      },
    );
    const { result } = await renderReadyHook();

    await act(async () => {
      await result.current.saveMethod(DRAFT);
    });

    expect(backend.post).toHaveBeenCalledWith(
      "/play-integrity/challenge",
      { action: "withdraw.method_create" },
      undefined,
      { ...REQUEST_OPTIONS, signal: expect.any(AbortSignal) },
    );
    // No integrity headers → the exact legacy request shape.
    expect(backend.post).toHaveBeenCalledWith(
      "/withdraw/methods",
      expect.objectContaining({ account_no: "1234567890" }),
      undefined,
      REQUEST_OPTIONS,
    );
  });

  it("refused save > offers the remediation dialog, then rethrows the refusal", async () => {
    const refusal = new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_FAILED",
      undefined,
      undefined,
      { remediation: "CLOSE_ALL_ACCESS_RISK" },
    );
    backend.post.mockRejectedValue(refusal);
    const { result } = await renderReadyHook();

    let caught: unknown;
    await act(async () => {
      caught = await result.current.saveMethod(DRAFT).catch((error) => error);
    });

    expect(caught).toBe(refusal);
    expect(integrity.maybeShowPlayIntegrityRemediation).toHaveBeenCalledWith(
      refusal,
      INTEGRITY_RESULT,
    );
  });

  it("other save failures > do not open a dialog", async () => {
    backend.post.mockRejectedValue(new ApiError("Account number already exists", 409, "WITHDRAW_METHOD_DUPLICATE"));
    const { result } = await renderReadyHook();

    await act(async () => {
      await result.current.saveMethod(DRAFT).catch(() => undefined);
    });

    expect(integrity.maybeShowPlayIntegrityRemediation).not.toHaveBeenCalled();
  });
});

describe("PayoutDetailCorrectionPanel with Play Integrity", () => {
  const rows = [
    {
      accountName: "Somchai",
      accountNumber: "12345678",
      amountNet: 97.87,
      bankName: "Krungthai",
      currency: "THB",
      fields: ["account_number"],
      id: "w1",
      note: "",
    },
  ];

  function renderPanel() {
    return render(
      createElement(wrapper, null, createElement(PayoutDetailCorrectionPanel, { rows })),
    );
  }

  it("correction save > challenges for payout_details and sends the headers with the PATCH", async () => {
    backend.patch.mockResolvedValue({
      data: { method_updated: false, updated: 1, withdraw_ids: ["w1"] },
      message: "ok",
      status: "success",
    });
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Save updated bank details" }));

    expect(
      await screen.findByText("Bank details updated. We will transfer your cash shortly."),
    ).toBeTruthy();
    expect(integrity.getPlayIntegrityHeaders).toHaveBeenCalledWith({
      action: "withdraw.payout_details",
      post: expect.any(Function),
    });
    expect(backend.patch).toHaveBeenCalledWith(
      "/withdraw/payout-details",
      {
        account_name: "Somchai",
        account_number: "12345678",
        bank_name: "Krungthai",
      },
      INTEGRITY_RESULT.headers,
      REQUEST_OPTIONS,
    );
  });

  it("refused correction > offers the dialog and shows the device copy", async () => {
    const refusal = new ApiError(
      playIntegrityErrorMessages.deviceNotVerified,
      403,
      "PLAY_INTEGRITY_REQUIRED",
    );
    backend.patch.mockRejectedValue(refusal);
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Save updated bank details" }));

    expect(
      await screen.findByText(playIntegrityErrorMessages.deviceNotVerified),
    ).toBeTruthy();
    expect(integrity.maybeShowPlayIntegrityRemediation).toHaveBeenCalledWith(
      refusal,
      INTEGRITY_RESULT,
    );
    expect(
      screen.queryByText("Could not update bank details. Please try again."),
    ).toBeNull();
  });

  it("verification outage > shows the temporary-unavailable copy", async () => {
    backend.patch.mockRejectedValue(
      new ApiError(
        playIntegrityErrorMessages.verificationUnavailable,
        503,
        "PLAY_INTEGRITY_UNAVAILABLE",
      ),
    );
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Save updated bank details" }));

    expect(
      await screen.findByText(playIntegrityErrorMessages.verificationUnavailable),
    ).toBeTruthy();
    expect(integrity.maybeShowPlayIntegrityRemediation).not.toHaveBeenCalled();
  });

  it("any other failure > keeps the panel's own copy", async () => {
    backend.patch.mockRejectedValue(new ApiError("Internal Server Error", 500));
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Save updated bank details" }));

    expect(
      await screen.findByText("Could not update bank details. Please try again."),
    ).toBeTruthy();
  });
});
