import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

vi.mock("@mobile/auth/firebaseIdTokenCache", () => ({
  clearFirebaseIdTokenCache: vi.fn(),
}));

import { createSessionQueryCacheBridge } from "../account/sessionQueryCacheBridge";
import { resolveCustomerAccountResourceQueryKey } from "../account/customerAccountResourceQueryKey";

function seedAccountQuery(queryClient: QueryClient) {
  queryClient.setQueryData(
    [
      "customer-account-resource",
      "profile",
      "/user/profile",
      "https://api",
      "user-a",
    ],
    { name: "cached-user" },
  );
}

describe("createSessionQueryCacheBridge", () => {
  it("given a session change notification > then identity-scoped query caches are removed", () => {
    const queryClient = new QueryClient();
    seedAccountQuery(queryClient);
    queryClient.setQueryData(["user-rating", "https://api", "user-a"], {
      score: 700,
    });
    queryClient.setQueryData(["gototrack-settings", "https://api", "user-a"], {
      enabled: true,
    });
    queryClient.setQueryData(
      ["gototrack-merchants", "https://api"],
      [
        {
          id: "shopee",
          name: "Shopee",
          enabled: true,
          androidPackages: [],
          domains: [],
        },
      ],
    );
    queryClient.setQueryData(
      ["quest-live-rank", "https://api", "2026-07-01", "2026-07-31", "user-a"],
      { my_rank: { point: 100 } },
    );
    queryClient.setQueryData(
      ["quest-my-rank", "https://api", "2026-07-01", "2026-07-31", "user-a"],
      { point: 100 },
    );
    queryClient.setQueryData(
      ["quest-my-point-sum", "https://api", "user-a"],
      [{ point: 100 }],
    );
    queryClient.setQueryData(
      ["missing-orders", "https://api", "user-a"],
      [{ orderId: "ORDER-A" }],
    );
    queryClient.setQueryData(
      ["linkedMyCashbackAccounts", "https://api", "user-a"],
      [{ id: "mycashback-a", masked: "***1234" }],
    );
    let listener: (() => void) | undefined;
    const subscribe = vi.fn((fn: () => void) => {
      listener = fn;
      return () => {};
    });

    createSessionQueryCacheBridge({ queryClient, subscribe });
    expect(queryClient.getQueryCache().findAll().length).toBe(9);

    listener?.();

    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ["customer-account-resource"] }).length,
    ).toBe(0);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ["user-rating"] }).length,
    ).toBe(0);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ["gototrack-settings"] })
        .length,
    ).toBe(0);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ["gototrack-merchants"] })
        .length,
    ).toBe(0);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ["quest-live-rank"] })
        .length,
    ).toBe(0);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ["quest-my-rank"] })
        .length,
    ).toBe(0);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ["quest-my-point-sum"] })
        .length,
    ).toBe(0);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: ["missing-orders"] })
        .length,
    ).toBe(0);
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ["linkedMyCashbackAccounts"] }).length,
    ).toBe(0);
  });

  it("given in-app chat caches > when the session changes > then updates and support data are removed (T13)", async () => {
    const { campaignUpdatesFeedQueryKey, campaignUpdatesSummaryQueryKey, supportChatSummaryQueryKey } =
      await import("../chat/chatQueryKeys");
    const queryClient = new QueryClient();
    queryClient.setQueryData(campaignUpdatesSummaryQueryKey("user-a", "https://api", "th"), {
      unread_count: 2,
    });
    queryClient.setQueryData(campaignUpdatesFeedQueryKey("user-a", "https://api", "th"), {
      pages: [],
    });
    queryClient.setQueryData(supportChatSummaryQueryKey("user-a", "https://api"), {
      thread: null,
    });
    let listener: (() => void) | undefined;
    createSessionQueryCacheBridge({
      queryClient,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    });

    listener?.();

    expect(queryClient.getQueryCache().findAll({ queryKey: ["campaign-updates"] })).toHaveLength(0);
    expect(queryClient.getQueryCache().findAll({ queryKey: ["support-chat"] })).toHaveLength(0);
  });

  it("given a same-account session update > then that account's cached data stays on screen and is marked stale", () => {
    // Right after a first sign-in the profile sync writes wallet/avatar into
    // the session. Dropping every account query at that point sent each screen
    // back to loading and refetched what had just arrived. A phone or email
    // link is the same kind of write and still needs a fresh profile, so the
    // data is kept but refetched.
    const queryClient = new QueryClient();
    seedAccountQuery(queryClient);
    let listener: ((change?: { sameAccount: boolean }) => void) | undefined;
    createSessionQueryCacheBridge({
      queryClient,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    });

    listener?.({ sameAccount: true });
    const kept = queryClient
      .getQueryCache()
      .findAll({ queryKey: ["customer-account-resource"] });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.state.data).toEqual({ name: "cached-user" });
    expect(kept[0]?.state.isInvalidated).toBe(true);

    listener?.({ sameAccount: false });
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ["customer-account-resource"] }).length,
    ).toBe(0);
  });

  it("given the bridge is torn down > then the session subscription is released", () => {
    const queryClient = new QueryClient();
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);

    const teardown = createSessionQueryCacheBridge({ queryClient, subscribe });
    teardown();

    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("given wallet cache entries for two users > when keys differ by session scope > then data does not collide", () => {
    const queryClient = new QueryClient();
    const userAKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/withdraw/check",
      regionCode: "TH",
      resourceId: "wallet",
      sessionScope: "user-a",
    });
    const userBKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/withdraw/check",
      regionCode: "TH",
      resourceId: "wallet",
      sessionScope: "user-b",
    });

    queryClient.setQueryData(userAKey, { availableTHB: 100 });

    expect(queryClient.getQueryData(userBKey)).toBeUndefined();
  });
});
