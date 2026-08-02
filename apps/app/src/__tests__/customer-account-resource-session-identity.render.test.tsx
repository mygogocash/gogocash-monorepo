import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resourceMocks = vi.hoisted(() => ({
  getSharedMobileApiClient: vi.fn(),
  session: {
    _id: "user-a",
    access_token: "backend-user-a",
  },
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: resourceMocks.getSharedMobileApiClient,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => resourceMocks.session,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ region: "TH" }),
}));

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { createMobileApiClient } from "@mobile/api/client";

describe("useCustomerAccountResource account ownership", () => {
  beforeEach(() => {
    resourceMocks.getSharedMobileApiClient.mockReset();
    resourceMocks.session = {
      _id: "user-a",
      access_token: "backend-user-a",
    };
  });

  it("does not send or cache a wallet request keyed for A after the client store belongs to B", async () => {
    const fetchImpl = vi.fn();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as typeof fetch,
      sessionStore: {
        clearSession: vi.fn(),
        getSession: vi.fn(async () => ({
          _id: "user-b",
          access_token: "backend-user-b",
        })),
        setSession: vi.fn(),
      },
    });
    resourceMocks.getSharedMobileApiClient.mockResolvedValue(client);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const { result } = renderHook(
      () =>
        useCustomerAccountResource({
          fixtureData: { netAmountTHB: 0 },
          resourceId: "wallet",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.status).toBe("error");
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ["customer-account-resource", "wallet"] })[0]
        ?.state.data,
    ).toBeUndefined();
  });
});
