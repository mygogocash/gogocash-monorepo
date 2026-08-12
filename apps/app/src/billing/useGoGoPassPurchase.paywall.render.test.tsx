import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  configure: vi.fn(async () => undefined),
  customerCenterSupported: true,
  get: vi.fn(),
  post: vi.fn(),
  presentCustomerCenter: vi.fn(async (): Promise<void> => undefined),
  purchase: vi.fn(
    async (
      _period: unknown,
      _guard: unknown,
      beginPurchase: () => Promise<void>,
    ) => beginPurchase(),
  ),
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
  randomUUID: vi.fn(() => "22222222-2222-4222-8222-222222222222"),
}));

vi.mock("./revenuecatConfig", () => ({
  getRevenueCatPublicApiKey: () => "test_public",
}));

vi.mock("./gogopassPurchaseRetryStorage", () => ({
  createGoGoPassPurchaseRetryStore: () => null,
}));

vi.mock("./revenuecatClient", () => ({
  revenueCatPlatformClient: {
    configure: harness.configure,
    purchase: harness.purchase,
    restore: harness.restore,
    supportsRestore: true,
  },
}));

vi.mock("./revenuecatCustomerCenter", () => ({
  revenueCatCustomerCenterClient: {
    presentCustomerCenter: () => harness.presentCustomerCenter(),
    get supportsCustomerCenter() {
      return harness.customerCenterSupported;
    },
  },
}));

import { useGoGoPassPurchase } from "./useGoGoPassPurchase";
import { RevenueCatPurchaseCancelledError } from "./revenuecatClient.types";

function status(overrides: Record<string, unknown> = {}) {
  return {
    allowedProductIds: ["gogopass_monthly"],
    appUserId: "revenuecat-a",
    enabled: true,
    entitlementId: "gogopass",
    isActive: false,
    status: "none",
    ...overrides,
  };
}

function routePosts(syncResponse: Record<string, unknown>) {
  harness.post.mockImplementation(
    async (path: string, body?: { attemptId?: string }) => {
      if (path === "/customer-billing/gogopass/permit") {
        return {
          permit: {
            attemptId: body?.attemptId,
            expiresAt: "2026-08-12T00:00:00.000Z",
            status: "reserved",
          },
        };
      }
      if (path === "/customer-billing/gogopass/permit/start") {
        return {
          permit: { attemptId: body?.attemptId, status: "purchase_started" },
        };
      }
      if (path === "/customer-billing/gogopass/permit/release") {
        return { released: true };
      }
      if (path === "/customer-billing/gogopass/sync") {
        return syncResponse;
      }
      throw new Error(`unexpected post ${path}`);
    },
  );
}

async function renderReadyHook() {
  const hook = renderHook(() => useGoGoPassPurchase());
  await waitFor(() => expect(hook.result.current.phase).toBe("ready"));
  return hook;
}

beforeEach(() => {
  harness.configure.mockClear();
  harness.customerCenterSupported = true;
  harness.get.mockReset();
  harness.post.mockReset();
  harness.presentCustomerCenter.mockReset();
  harness.presentCustomerCenter.mockResolvedValue(undefined);
  harness.purchase.mockReset();
  harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) =>
    beginPurchase(),
  );
  harness.restore.mockClear();
  harness.session = { _id: "account-a", access_token: "account-a-token" };
  harness.get.mockResolvedValue(status());
  routePosts(status({ isActive: true, status: "active" }));
});

describe("useGoGoPassPurchase > preparePaywall", () => {
  it("given a ready billing status > then configures the SDK and reports paywallReady", async () => {
    const hook = await renderReadyHook();
    expect(hook.result.current.paywallReady).toBe(false);

    let prepared = false;
    await act(async () => {
      prepared = await hook.result.current.preparePaywall();
    });

    expect(prepared).toBe(true);
    expect(harness.configure).toHaveBeenCalledWith({
      apiKey: "test_public",
      appUserId: "revenuecat-a",
    });
    expect(hook.result.current.paywallReady).toBe(true);
    // Display preparation is not a billing operation: state stays ready.
    expect(hook.result.current.phase).toBe("ready");
  });

  it("given billing disabled > then reports not prepared and paywallReady stays false", async () => {
    harness.get.mockResolvedValue(status({ enabled: false }));
    const hook = await renderReadyHook();

    let prepared = true;
    await act(async () => {
      prepared = await hook.result.current.preparePaywall();
    });

    expect(prepared).toBe(false);
    expect(hook.result.current.paywallReady).toBe(false);
    expect(harness.configure).not.toHaveBeenCalled();
  });

  it("given the account changes after preparation > then paywallReady resets", async () => {
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.preparePaywall();
    });
    expect(hook.result.current.paywallReady).toBe(true);

    harness.session = { _id: "account-b", access_token: "account-b-token" };
    harness.get.mockResolvedValue(status({ appUserId: "revenuecat-b" }));
    hook.rerender();

    expect(hook.result.current.paywallReady).toBe(false);
  });
});

describe("useGoGoPassPurchase > purchaseWithOutcome", () => {
  it("given a completed purchase > then resolves active", async () => {
    const hook = await renderReadyHook();

    let outcome: string | null = null;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });

    expect(outcome).toBe("active");
    expect(hook.result.current.status?.isActive).toBe(true);
  });

  it("given the store sheet is dismissed > then resolves cancelled with the retry marker", async () => {
    harness.purchase.mockImplementation(async () => {
      throw new RevenueCatPurchaseCancelledError();
    });
    const hook = await renderReadyHook();

    let outcome: string | null = null;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });

    expect(outcome).toBe("cancelled");
    expect(hook.result.current.errorCode).toBe("purchase_cancelled");
  });

  it("given the purchase fails > then resolves error and surfaces the error state", async () => {
    harness.purchase.mockImplementation(async () => {
      throw new Error("store exploded");
    });
    const hook = await renderReadyHook();

    let outcome: string | null = null;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });

    expect(outcome).toBe("error");
    expect(hook.result.current.phase).toBe("error");
  });
});

describe("useGoGoPassPurchase > manageSubscription", () => {
  it("given the Customer Center completes > then reconciles and commits the synced status", async () => {
    routePosts(status({ isActive: false, status: "cancelled" }));
    harness.get.mockResolvedValue(status({ isActive: true, status: "active" }));
    const hook = await renderReadyHook();

    let managed = false;
    await act(async () => {
      managed = await hook.result.current.manageSubscription();
    });

    expect(managed).toBe(true);
    expect(harness.presentCustomerCenter).toHaveBeenCalledTimes(1);
    expect(harness.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/sync",
      undefined,
      undefined,
      expect.objectContaining({
        expectedSessionIdentity: expect.anything(),
      }),
    );
    // A cancellation is a valid management outcome and must be committed.
    expect(hook.result.current.status?.status).toBe("cancelled");
    expect(hook.result.current.phase).toBe("ready");
  });

  it("given management is in flight > then the phase reports managing", async () => {
    let releasePresent: () => void = () => undefined;
    harness.presentCustomerCenter.mockImplementation(
      () =>
        new Promise<void>((resolvePresent) => {
          releasePresent = resolvePresent;
        }),
    );
    const hook = await renderReadyHook();

    let managing: Promise<boolean> | null = null;
    act(() => {
      managing = hook.result.current.manageSubscription();
    });

    await waitFor(() => expect(hook.result.current.phase).toBe("managing"));
    expect(hook.result.current.unavailableReason).toBe("operation_in_progress");

    await act(async () => {
      releasePresent();
      await managing;
    });
    expect(hook.result.current.phase).toBe("ready");
  });

  it("given the Customer Center cannot present > then reports management_unavailable", async () => {
    const { RevenueCatCustomerCenterError } = await import(
      "./revenuecatCustomerCenter.types"
    );
    harness.presentCustomerCenter.mockImplementation(async () => {
      throw new RevenueCatCustomerCenterError(
        "unsupported_platform",
        "The RevenueCat Customer Center is unavailable on web.",
      );
    });
    const hook = await renderReadyHook();

    let managed = true;
    await act(async () => {
      managed = await hook.result.current.manageSubscription();
    });

    expect(managed).toBe(false);
    expect(hook.result.current.errorCode).toBe("management_unavailable");
    expect(hook.result.current.phase).toBe("error");
  });

  it("mirrors platform Customer Center support", async () => {
    const hook = await renderReadyHook();
    expect(hook.result.current.supportsManageSubscription).toBe(true);

    harness.customerCenterSupported = false;
    hook.rerender();
    expect(hook.result.current.supportsManageSubscription).toBe(false);
  });
});
