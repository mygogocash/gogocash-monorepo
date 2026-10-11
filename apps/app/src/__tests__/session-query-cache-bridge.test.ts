import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

vi.mock("@mobile/auth/firebaseIdTokenCache", () => ({
  clearFirebaseIdTokenCache: vi.fn(),
}));

import { createSessionQueryCacheBridge } from "../account/sessionQueryCacheBridge";
import { resolveCustomerAccountResourceQueryKey } from "../account/customerAccountResourceQueryKey";
import {
  handOffWithdrawCoupon,
  takeWithdrawCouponHandoff,
} from "../withdraw/withdrawCouponHandoff";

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

  it("given v2 Home engagement caches > when the session changes > then the Daily Rewards coupon code and the Home feed, Flash Sale and widget caches are dropped", () => {
    const queryClient = new QueryClient();
    // The member's Daily Rewards status carries a live fee-coupon code; it must
    // not stay in memory for the next person who signs in on this device.
    // (Key shapes mirror the hooks' builders; the render suite
    // home-v2-engagement pins the real builders against this bridge.)
    queryClient.setQueryData(
      ["daily-checkin", "status", "https://api", "user-a"],
      { coupon: { status: "active", code: "FREEWD-ABCDEFGH" } },
    );
    queryClient.setQueryData(["daily-checkin", "schedule", "https://api"], {
      days: [],
    });
    queryClient.setQueryData(["home-feed", "https://api", "TH"], {
      pages: [],
      pageParams: [],
    });
    queryClient.setQueryData(["flash-sale", "https://api", "TH"], {
      status: "none",
    });
    queryClient.setQueryData(["floating-widget", "https://api", "TH"], null);
    queryClient.setQueryData(["unrelated-public-cache"], { kept: true });
    let listener: (() => void) | undefined;
    createSessionQueryCacheBridge({
      queryClient,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    });

    listener?.();

    for (const root of [
      ["daily-checkin"],
      ["home-feed"],
      ["flash-sale"],
      ["floating-widget"],
    ]) {
      expect(
        queryClient.getQueryCache().findAll({ queryKey: [...root] }).length,
        root.join("/"),
      ).toBe(0);
    }
    expect(queryClient.getQueryData(["unrelated-public-cache"])).toEqual({
      kept: true,
    });
  });

  it("given a member's saved shops and products (รายการโปรด) > when the session changes > then the next member starts with none", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["saved-items", "https://api", "user-1", "shop", "TH", true], { refs: ["7"], stores: [] });
    queryClient.setQueryData(["saved-items", "https://api", "user-1", "product", null, true], { refs: ["pack"], stores: [] });
    let listener: (() => void) | undefined;
    createSessionQueryCacheBridge({
      queryClient,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    });

    listener?.();

    expect(queryClient.getQueryCache().findAll({ queryKey: ["saved-items"] })).toHaveLength(0);
  });

  it("given a Daily Rewards coupon handed off to /withdraw > when the session changes before the screen takes it > then the next member's withdraw screen gets no code", () => {
    // The Day-7 coupon is a bearer code held in memory for the next withdraw
    // mount. If member A taps Use and /withdraw never mounts (an expired
    // session redirects to sign-in), member B must not find A's code prefilled.
    handOffWithdrawCoupon("FREEWD-ABCDEFGH");
    let listener: (() => void) | undefined;
    createSessionQueryCacheBridge({
      queryClient: new QueryClient(),
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    });

    listener?.();

    expect(takeWithdrawCouponHandoff()).toBeNull();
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
