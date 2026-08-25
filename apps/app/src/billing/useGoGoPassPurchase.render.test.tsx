import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  configure: vi.fn(async () => undefined),
  get: vi.fn(),
  post: vi.fn(),
  purchase: vi.fn(
    async (
      _period: unknown,
      _guard: unknown,
      beginPurchase: () => Promise<void>,
    ) => beginPurchase(),
  ),
  retryAttemptId: null as string | null,
  retryClear: vi.fn(async () => undefined),
  retryRead: vi.fn(async () => null as string | null),
  retrySave: vi.fn(async (_attemptId: string) => undefined),
  restore: vi.fn(async () => undefined),
  session: {
    _id: "account-a",
    access_token: "account-a-token",
  } as { _id: string; access_token: string },
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(async () => ({
    get: harness.get,
    post: harness.post,
  })),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api.example.test" }),
}));

vi.mock("expo-crypto", () => ({
  randomUUID: vi.fn(() => "11111111-1111-4111-8111-111111111111"),
}));

vi.mock("./revenuecatConfig", () => ({
  getRevenueCatPublicApiKey: () => "test_public",
}));

vi.mock("./gogopassPurchaseRetryStorage", () => ({
  createGoGoPassPurchaseRetryStore: () => ({
    clear: async () => {
      harness.retryAttemptId = null;
      await harness.retryClear();
    },
    read: async () => {
      await harness.retryRead();
      return harness.retryAttemptId;
    },
    save: async (attemptId: string) => {
      harness.retryAttemptId = attemptId;
      await harness.retrySave(attemptId);
    },
  }),
}));

vi.mock("./revenuecatClient", () => ({
  revenueCatPlatformClient: {
    configure: harness.configure,
    purchase: harness.purchase,
    restore: harness.restore,
    supportsRestore: true,
  },
}));

import { useGoGoPassPurchase } from "./useGoGoPassPurchase";
import { RevenueCatPurchaseCancelledError } from "./revenuecatClient.types";

function status(appUserId: string) {
  return {
    allowedProductIds: ["gogopass_monthly"],
    appUserId,
    enabled: true,
    entitlementId: "gogopass",
    isActive: false,
    status: "none",
  };
}

describe("useGoGoPassPurchase session ownership", () => {
  beforeEach(() => {
    harness.get.mockReset();
    harness.post.mockReset();
    harness.configure.mockClear();
    harness.purchase.mockReset();
    harness.purchase.mockImplementation(
      async (_period, _guard, beginPurchase) => beginPurchase(),
    );
    harness.retryAttemptId = null;
    harness.retryClear.mockClear();
    harness.retryRead.mockClear();
    harness.retrySave.mockClear();
    harness.restore.mockClear();
    harness.session = {
      _id: "account-a",
      access_token: "account-a-token",
    };
    harness.get.mockResolvedValue(status("revenuecat-a"));
  });

  it("rebinds its billing API when the rendered account changes", async () => {
    const hook = renderHook(() => useGoGoPassPurchase());
    await waitFor(() => expect(harness.get).toHaveBeenCalledTimes(1));

    expect(harness.get).toHaveBeenLastCalledWith("/customer-billing/gogopass", {
      expectedSessionIdentity: {
        accessToken: "account-a-token",
        accountId: "account-a",
      },
    });

    harness.session = {
      _id: "account-b",
      access_token: "account-b-token",
    };
    harness.get.mockResolvedValue(status("revenuecat-b"));
    hook.rerender();

    await waitFor(() => expect(harness.get).toHaveBeenCalledTimes(2));
    expect(harness.get).toHaveBeenLastCalledWith("/customer-billing/gogopass", {
      expectedSessionIdentity: {
        accessToken: "account-b-token",
        accountId: "account-b",
      },
    });
  });

  it("never commits an older account response after the rendered account changes", async () => {
    let resolveAccountA!: (value: ReturnType<typeof status>) => void;
    const accountAResponse = new Promise<ReturnType<typeof status>>(
      (resolve) => {
        resolveAccountA = resolve;
      },
    );
    harness.get.mockImplementation(
      (
        _path: string,
        options?: {
          expectedSessionIdentity?: { accountId: string | null };
        },
      ) =>
        options?.expectedSessionIdentity?.accountId === "account-a"
          ? accountAResponse
          : Promise.resolve(status("revenuecat-b")),
    );

    const hook = renderHook(() => useGoGoPassPurchase());
    await waitFor(() => expect(harness.get).toHaveBeenCalledTimes(1));

    harness.session = {
      _id: "account-b",
      access_token: "account-b-token",
    };
    hook.rerender();
    expect(hook.result.current.status).toBeNull();

    await waitFor(() => {
      expect(hook.result.current.status?.appUserId).toBe("revenuecat-b");
      expect(hook.result.current.phase).toBe("ready");
    });

    resolveAccountA(status("revenuecat-a"));
    await accountAResponse;

    expect(hook.result.current.status?.appUserId).toBe("revenuecat-b");
    expect(hook.result.current.phase).toBe("ready");
  });

  it("keeps the same account owner across an access-token rotation", async () => {
    const hook = renderHook(() => useGoGoPassPurchase());
    await waitFor(() => expect(harness.get).toHaveBeenCalledTimes(1));

    harness.session = {
      _id: "account-a",
      access_token: "account-a-refreshed-token",
    };
    hook.rerender();
    await Promise.resolve();

    expect(harness.get).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status?.appUserId).toBe("revenuecat-a");
  });

  it.each([
    ["pilot_capacity_reached", "pilot_closed"],
    ["manual_membership_conflict", "billing_unavailable"],
    ["pilot_not_invited", "billing_unavailable"],
    ["purchase_reconciliation_pending", "operation_in_progress"],
    ["quest_incompatible", "billing_unavailable"],
    ["tier_unavailable", "billing_unavailable"],
    ["purchase_not_open", "launch_scheduled"],
  ] as const)(
    "maps server readiness %s without falsely reporting pilot capacity",
    async (purchaseBlockedReason, expectedReason) => {
      harness.get.mockResolvedValue({
        ...status("revenuecat-a"),
        enrollment: { enrollmentOpen: false, maxMembers: 100 },
        purchaseBlockedReason,
      });

      const hook = renderHook(() => useGoGoPassPurchase());

      await waitFor(() =>
        expect(hook.result.current.unavailableReason).toBe(expectedReason),
      );
    },
  );

  it("provides an explicit provider-sync recovery after a status error", async () => {
    harness.get.mockRejectedValueOnce(new Error("status unavailable"));
    harness.post.mockResolvedValueOnce({
      ...status("revenuecat-a"),
      benefits: {
        active: true,
        questBoostPercent: 20,
        ratingBoostPercent: 20,
        withdrawFeeWaiverCapThb: 20,
        withdrawFeeWaiversPerMonth: 2,
      },
      isActive: true,
      status: "active",
    });
    const hook = renderHook(() => useGoGoPassPurchase());
    await waitFor(() => expect(hook.result.current.phase).toBe("error"));
    expect(hook.result.current.errorCode).toBe("status_error");

    await act(async () => {
      await hook.result.current.reconcile();
    });

    expect(harness.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/sync",
      undefined,
      undefined,
      {
        expectedSessionIdentity: {
          accessToken: "account-a-token",
          accountId: "account-a",
        },
      },
    );
    expect(hook.result.current.phase).toBe("ready");
    expect(hook.result.current.status?.isActive).toBe(true);
  });

  it("keeps a same-session retry available after an explicit store-sheet cancellation", async () => {
    harness.post.mockImplementation(async (path: string, body?: unknown) => {
      const attemptId = (body as { attemptId?: string } | undefined)?.attemptId;
      if (path === "/customer-billing/gogopass/permit") {
        return {
          permit: {
            attemptId,
            expiresAt: "2026-08-11T00:00:00.000Z",
            status: "reserved",
          },
        };
      }
      if (path === "/customer-billing/gogopass/permit/start") {
        return { permit: { attemptId, status: "purchase_started" } };
      }
      throw new Error(`unexpected path ${path}`);
    });
    harness.purchase
      .mockImplementationOnce(async (_period, _guard, beginPurchase) => {
        await beginPurchase();
        throw new RevenueCatPurchaseCancelledError();
      })
      .mockImplementationOnce(async (_period, _guard, beginPurchase) => {
        await beginPurchase();
        throw new Error("provider outcome unknown");
      });
    const hook = renderHook(() => useGoGoPassPurchase());
    await waitFor(() => expect(hook.result.current.phase).toBe("ready"));

    await act(async () => {
      await hook.result.current.purchase("monthly");
    });

    expect(hook.result.current.errorCode).toBe("purchase_cancelled");
    expect(hook.result.current.unavailableReason).toBe("operation_in_progress");
    expect(hook.result.current.canPurchase).toBe(true);

    await act(async () => {
      await hook.result.current.purchase("monthly");
    });

    expect(hook.result.current.errorCode).toBe("purchase_failed");
    expect(hook.result.current.canPurchase).toBe(false);
  });

  it("recovers an explicitly cancelled attempt after the membership screen remounts", async () => {
    let serverPermitStarted = false;
    harness.post.mockImplementation(async (path: string, body?: unknown) => {
      const attemptId = (body as { attemptId?: string } | undefined)?.attemptId;
      if (path === "/customer-billing/gogopass/permit") {
        return {
          permit: serverPermitStarted
            ? { attemptId, status: "purchase_started" }
            : {
                attemptId,
                expiresAt: "2026-08-11T00:00:00.000Z",
                status: "reserved",
              },
        };
      }
      if (path === "/customer-billing/gogopass/permit/start") {
        serverPermitStarted = true;
        return { permit: { attemptId, status: "purchase_started" } };
      }
      if (path === "/customer-billing/gogopass/sync") {
        return { ...status("revenuecat-a"), isActive: true, status: "active" };
      }
      throw new Error(`unexpected path ${path}`);
    });
    harness.purchase.mockImplementationOnce(
      async (_period, _guard, beginPurchase) => {
        await beginPurchase();
        throw new RevenueCatPurchaseCancelledError();
      },
    );
    const firstMount = renderHook(() => useGoGoPassPurchase());
    await waitFor(() => expect(firstMount.result.current.phase).toBe("ready"));
    await act(async () => {
      await firstMount.result.current.purchase("monthly");
    });
    expect(harness.retryAttemptId).toBe("11111111-1111-4111-8111-111111111111");
    firstMount.unmount();

    harness.get.mockResolvedValue({
      ...status("revenuecat-a"),
      purchaseBlockedReason: "purchase_reconciliation_pending",
    });
    const secondMount = renderHook(() => useGoGoPassPurchase());
    await waitFor(() => expect(secondMount.result.current.phase).toBe("ready"));

    expect(secondMount.result.current.unavailableReason).toBe(
      "operation_in_progress",
    );
    expect(secondMount.result.current.canPurchase).toBe(true);
    await act(async () => {
      await secondMount.result.current.purchase("monthly");
    });

    expect(secondMount.result.current.status?.isActive).toBe(true);
    expect(harness.retryAttemptId).toBeNull();
    expect(harness.retryRead).toHaveBeenCalledTimes(2);
  });
});
