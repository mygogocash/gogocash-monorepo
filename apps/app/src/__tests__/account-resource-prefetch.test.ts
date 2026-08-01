import { afterEach, describe, expect, it, vi } from "vitest";

const prefetchMocks = vi.hoisted(() => ({
  getSharedMobileApiClient: vi.fn(),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: prefetchMocks.getSharedMobileApiClient,
}));

import { prefetchAuthedAccountResources } from "@mobile/account/accountResourcePrefetch";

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
    );

    expect(get).toHaveBeenCalledWith("/user/profile", {
      expectedSessionIdentity: identity,
    });
    expect(post).toHaveBeenCalledWith(
      "/withdraw/check",
      undefined,
      undefined,
      { expectedSessionIdentity: identity },
    );
  });

  it("skips authenticated warmup when no initiating token exists", async () => {
    const prefetchQuery = vi.fn();

    await prefetchAuthedAccountResources(
      { prefetchQuery } as never,
      "https://api-staging.gogocash.co",
      "backend",
      { _id: "user-a" },
    );

    expect(prefetchQuery).not.toHaveBeenCalled();
    expect(prefetchMocks.getSharedMobileApiClient).not.toHaveBeenCalled();
  });
});
