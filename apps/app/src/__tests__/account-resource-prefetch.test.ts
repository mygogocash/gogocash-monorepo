import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { resolveCustomerAccountResourceEndpoint } from "@mobile/account/customerAccountResourceEndpoints";
import { resolveCustomerAccountResourceQueryKey } from "@mobile/account/customerAccountResourceQueryKey";

const prefetchMocks = vi.hoisted(() => ({
  getSharedMobileApiClient: vi.fn(),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: prefetchMocks.getSharedMobileApiClient,
}));

import {
  prefetchAuthedAccountResources,
  prefetchPublicHomeResources,
} from "@mobile/account/accountResourcePrefetch";

describe("authenticated account resource prefetch", () => {
  afterEach(() => {
    prefetchMocks.getSharedMobileApiClient.mockReset();
  });

  it("pins profile and wallet warmup requests to the initiating account", async () => {
    const get = vi.fn(async () => ({ _id: "user-a", provider: "google" }));
    const post = vi.fn(async () => ({ netAmountTHB: 0, totalPayoutTHB: 0 }));
    prefetchMocks.getSharedMobileApiClient.mockResolvedValue({ get, post });
    const prefetchQuery = vi.fn(
      async ({ queryFn }: { queryFn: () => Promise<unknown> }) => queryFn(),
    );
    const queryClient = { prefetchQuery };
    const identity = {
      accessToken: "backend-user-a",
      accountId: "user-a",
    };

    await prefetchAuthedAccountResources(
      queryClient as never,
      "https://api-staging.gogocash.co",
      "backend",
      { _id: "user-a", access_token: "backend-user-a" },
      "TH",
    );

    expect(get).toHaveBeenCalledWith("/user/profile", {
      expectedSessionIdentity: identity,
    });
    expect(post).toHaveBeenCalledWith("/withdraw/check", undefined, undefined, {
      expectedSessionIdentity: identity,
    });
  });

  it("skips authenticated warmup when no initiating token exists", async () => {
    const prefetchQuery = vi.fn();

    await prefetchAuthedAccountResources(
      { prefetchQuery } as never,
      "https://api-staging.gogocash.co",
      "backend",
      { _id: "user-a" },
      "TH",
    );

    expect(prefetchQuery).not.toHaveBeenCalled();
    expect(prefetchMocks.getSharedMobileApiClient).not.toHaveBeenCalled();
  });
});

describe("public home resource prefetch", () => {
  it("warms the exact public Deals query in v2 without changing legacy warmup", async () => {
    const data = [{ id: "public-deal" }];
    const get = vi.fn(async () => data);
    prefetchMocks.getSharedMobileApiClient.mockResolvedValue({
      get,
      post: vi.fn(),
    });
    const client = new QueryClient();
    const apiUrl = "https://api-staging.gogocash.co";
    const endpoint = resolveCustomerAccountResourceEndpoint({
      resourceId: "publicCoupons",
      regionCode: "VN",
    });
    const queryKey = resolveCustomerAccountResourceQueryKey({
      apiUrl,
      endpoint,
      resourceId: "publicCoupons",
      regionCode: "VN",
      sessionScope: "public",
    });
    try {
      await prefetchPublicHomeResources(client, apiUrl, "backend", "VN");
      expect(get).not.toHaveBeenCalledWith(endpoint, undefined);
      await prefetchPublicHomeResources(client, apiUrl, "backend", "VN", {
        includeDeals: true,
      });
      expect(get).toHaveBeenCalledWith(endpoint, undefined);
      expect(client.getQueryData(queryKey)).toEqual(data);
    } finally {
      client.clear();
    }
  });
  afterEach(() => {
    prefetchMocks.getSharedMobileApiClient.mockReset();
  });

  it("given membership catalog country VN > then warms top brands for VN, not TH", async () => {
    const get = vi.fn(async (_path: string) => ({ data: [] }));
    prefetchMocks.getSharedMobileApiClient.mockResolvedValue({
      get,
      post: vi.fn(),
    });
    const prefetchQuery = vi.fn(
      async (options: {
        queryFn: () => Promise<unknown>;
        queryKey: readonly unknown[];
      }) => options.queryFn(),
    );

    await prefetchPublicHomeResources(
      { prefetchQuery } as never,
      "https://api-staging.gogocash.co",
      "backend",
      "VN",
    );

    const requestedPaths = get.mock.calls.map((call) => String(call[0]));
    expect(
      requestedPaths.some((path) => path.includes("/offer/top-brands")),
    ).toBe(true);
    expect(requestedPaths.every((path) => !path.includes("country=TH"))).toBe(
      true,
    );
    const topBrandPath = requestedPaths.find((path) =>
      path.includes("/offer/top-brands"),
    );
    expect(topBrandPath).toContain("country=VN");

    const regionCodes = prefetchQuery.mock.calls.map(
      (call) => call[0]?.queryKey[5],
    );
    expect(regionCodes.length).toBeGreaterThan(0);
    expect(regionCodes.every((code) => code === "VN")).toBe(true);
  });
});
