import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The wallet resource reaches the shared client + env + session + locale seams.
// Mock each so the hook runs in backend mode against a controllable response,
// without touching Expo native modules or a real network.
const postMock = vi.fn();

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    get: postMock,
    post: postMock,
  }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "wallet-user",
    access_token: "wallet-user-token",
  }),
}));

vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ region: "TH" }),
}));

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return createElement(QueryClientProvider, { client }, children);
}

function renderWallet() {
  return renderHook(
    () =>
      useCustomerAccountResource({
        fixtureData: { netAmountTHB: 3180.24 },
        resourceId: "wallet",
      }),
    { wrapper },
  );
}

describe("useCustomerAccountResource — wallet unusable payload (P0 false-insufficient)", () => {
  beforeEach(() => {
    postMock.mockReset();
  });

  it("given a valid zero-balance wallet > then status is ready with balance 0 (NOT empty)", async () => {
    // checkWithdraw always returns netAmountTHB + totalPayoutTHB — a genuine zero
    // wallet returns both as 0, which normalizes to a ready 0-balance wallet.
    postMock.mockResolvedValue({
      netAmountTHB: 0,
      totalPayoutTHB: 0,
      data: [],
    });
    const { result } = renderWallet();
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.error).toBeNull();
  });

  it("given an empty-ish payload that fails to normalize > then status is a retryable error (NOT empty)", async () => {
    // A 200 body that lacks the wallet totals but recurses empty via `data: []`
    // used to be classified `empty` → coerced to a fake ฿0 → false "Insufficient
    // available balance." It must now surface as a blocking, retryable error.
    postMock.mockResolvedValue({ data: [] });
    const { result } = renderWallet();
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.data).toBeNull();
    expect(typeof result.current.retry).toBe("function");
  });

  it("given a bare empty object payload > then status is a retryable error (NOT empty)", async () => {
    postMock.mockResolvedValue({});
    const { result } = renderWallet();
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.data).toBeNull();
  });

  it("given a manual refresh > exposes an awaitable retry that settles after the request", async () => {
    postMock
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ data: [], netAmountTHB: 0, totalPayoutTHB: 0 });
    const { result } = renderWallet();
    await waitFor(() => expect(result.current.status).toBe("error"));

    const retry = result.current.retry();

    expect(retry).toBeInstanceOf(Promise);
    await retry;
    expect(postMock).toHaveBeenCalledTimes(2);
  });
});
