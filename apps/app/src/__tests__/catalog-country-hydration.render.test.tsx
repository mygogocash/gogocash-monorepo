import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resourceMocks = vi.hoisted(() => ({
  getSharedMobileApiClient: vi.fn(),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: resourceMocks.getSharedMobileApiClient,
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
import { resetMobileSessionSnapshotCacheForTests } from "@mobile/auth/mobileSessionSnapshotCache";
import {
  getSharedSessionStore,
  resetSharedSessionStoreForTests,
} from "@mobile/auth/sharedSessionStore";

describe("catalog country waits for native session hydration", () => {
  afterEach(() => {
    resetSharedSessionStoreForTests();
    resetMobileSessionSnapshotCacheForTests();
    resourceMocks.getSharedMobileApiClient.mockReset();
  });

  beforeEach(() => {
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
  });

  it("given a VN member and a TH picker > then does not fetch or flash Thai fixtures before session hydrates", async () => {
    let resolveSession:
      | ((value: { market: string; access_token: string }) => void)
      | undefined;
    const pendingSession = new Promise<{ market: string; access_token: string }>(
      (resolve) => {
        resolveSession = resolve;
      },
    );
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => pendingSession),
      setSession: vi.fn(async () => {}),
    }));

    const get = vi.fn(async (_path: string) => ({ data: [] }));
    const client = {
      get,
      post: vi.fn(),
    };
    resourceMocks.getSharedMobileApiClient.mockResolvedValue(client);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const { result } = renderHook(
      () =>
        useCustomerAccountResource({
          fixtureData: { brands: ["Thai Shopee"] },
          resourceId: "topBrand",
        }),
      { wrapper },
    );

    expect(result.current.status).toBe("loading");
    expect(result.current.data).toBeNull();
    expect(get).not.toHaveBeenCalled();

    await act(async () => {
      resolveSession?.({
        access_token: "backend-user-vn",
        market: "VN",
      });
      await pendingSession;
    });

    await waitFor(() => {
      expect(get).toHaveBeenCalled();
    });

    const requestedPath = String(get.mock.calls[0]?.[0] ?? "");
    expect(requestedPath).toContain("/offer/top-brands");
    expect(requestedPath).toContain("country=VN");
    expect(requestedPath).not.toContain("country=TH");
    expect(result.current.data).not.toEqual({ brands: ["Thai Shopee"] });
  });
});
