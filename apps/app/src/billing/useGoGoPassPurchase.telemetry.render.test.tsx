import { act, renderHook, waitFor } from "@testing-library/react";
import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * GoGoPass analytics map, slice B5 (brief section 8): the purchase
 * controller hook is where the store's answer and the closed error code are
 * both known, so purchase, restore, plan change and Customer Center outcomes
 * are reported here, once, for every screen that uses the hook.
 */

const harness = vi.hoisted(() => ({
  configure: vi.fn(async () => undefined),
  get: vi.fn(),
  post: vi.fn(),
  presentCustomerCenter: vi.fn(async (): Promise<void> => undefined),
  purchase: vi.fn(
    async (
      _period: unknown,
      _guard: unknown,
      beginPurchase: () => Promise<void>,
      _productChange?: unknown,
    ) => beginPurchase(),
  ),
  restore: vi.fn(async () => undefined),
  session: { _id: "account-a", access_token: "account-a-token" },
  trackClientEvent: vi.fn(),
}));

vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: harness.trackClientEvent,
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
  randomUUID: vi.fn(() => "44444444-4444-4444-8444-444444444444"),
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
    supportsPlanChange: true,
    supportsRestore: true,
  },
}));

vi.mock("./revenuecatCustomerCenter", () => ({
  revenueCatCustomerCenterClient: {
    presentCustomerCenter: () => harness.presentCustomerCenter(),
    supportsCustomerCenter: true,
  },
}));

import { useGoGoPassPurchase } from "./useGoGoPassPurchase";
import {
  RevenueCatPaymentPendingError,
  RevenueCatPurchaseCancelledError,
} from "./revenuecatClient.types";

function status(overrides: Record<string, unknown> = {}) {
  return {
    allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
    appUserId: "revenuecat-a",
    enabled: true,
    entitlementId: "gogopass",
    isActive: false,
    status: "none",
    ...overrides,
  };
}

function activeStatus(overrides: Record<string, unknown> = {}) {
  return status({
    currentPeriodEnd: "2026-10-27T05:00:00.000Z",
    isActive: true,
    periodType: "normal",
    planChange: { allowed: true },
    productId: "gogopass_monthly",
    status: "active",
    store: "play_store",
    willRenew: true,
    ...overrides,
  });
}

function routePosts(syncResponse: Record<string, unknown>) {
  harness.post.mockImplementation(async (path: string, body?: { attemptId?: string }) => {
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
      return { permit: { attemptId: body?.attemptId, status: "purchase_started" } };
    }
    if (path === "/customer-billing/gogopass/permit/release") return { released: true };
    if (path === "/customer-billing/gogopass/sync") return syncResponse;
    throw new Error(`unexpected post ${path}`);
  });
}

function eventsNamed(name: string): unknown[] {
  return harness.trackClientEvent.mock.calls
    .filter(([event]) => event === name)
    .map(([, props]) => props);
}

async function renderReadyHook() {
  const hook = renderHook(() => useGoGoPassPurchase());
  await waitFor(() => expect(hook.result.current.phase).toBe("ready"));
  return hook;
}

const originalOS = Platform.OS;

function setPlatform(os: string) {
  Object.defineProperty(Platform, "OS", { configurable: true, value: os, writable: true });
}

beforeEach(() => {
  harness.trackClientEvent.mockClear();
  harness.configure.mockClear();
  harness.get.mockReset();
  harness.post.mockReset();
  harness.presentCustomerCenter.mockReset();
  harness.presentCustomerCenter.mockResolvedValue(undefined);
  harness.purchase.mockReset();
  harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) => beginPurchase());
  harness.restore.mockReset();
  harness.restore.mockResolvedValue(undefined);
  harness.get.mockResolvedValue(status());
  routePosts(status({ isActive: true, status: "active" }));
});

afterEach(() => {
  setPlatform(originalOS);
  vi.unstubAllEnvs();
});

describe("purchase_result", () => {
  it("given a completed purchase > then reports active", async () => {
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(eventsNamed("gogopass_purchase_result")).toEqual([{ outcome: "active" }]);
  });

  it("given the store sheet is dismissed > then reports cancelled", async () => {
    harness.purchase.mockImplementation(async () => {
      throw new RevenueCatPurchaseCancelledError();
    });
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(eventsNamed("gogopass_purchase_result")).toEqual([{ outcome: "cancelled" }]);
  });

  it("given a failure > then reports error with the closed code, never the message", async () => {
    harness.purchase.mockImplementation(async () => {
      throw new Error("store exploded with a receipt blob");
    });
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.purchaseWithOutcome("annual");
    });
    expect(eventsNamed("gogopass_purchase_result")).toEqual([
      { error_code: "purchase_failed", outcome: "error" },
    ]);
    expect(JSON.stringify(harness.trackClientEvent.mock.calls)).not.toContain("receipt");
  });
});

describe("restore_result", () => {
  it("given the restore re-activates the member > then reports restored", async () => {
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.restore();
    });
    expect(eventsNamed("gogopass_restore_result")).toEqual([{ outcome: "restored" }]);
  });

  it("given nothing to restore > then reports not_found", async () => {
    routePosts(status());
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.restore();
    });
    expect(eventsNamed("gogopass_restore_result")).toEqual([
      { error_code: "entitlement_pending", outcome: "not_found" },
    ]);
  });
});

describe("manage_opened (Customer Center)", () => {
  it("given the Customer Center completes > then reports the subscription's store", async () => {
    harness.get.mockResolvedValue(activeStatus({ store: "app_store" }));
    routePosts(activeStatus({ store: "app_store" }));
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.manageSubscription();
    });
    expect(eventsNamed("gogopass_manage_opened")).toEqual([{ store: "app_store" }]);
  });

  it("given the Customer Center fails to open > then reports nothing", async () => {
    harness.get.mockResolvedValue(activeStatus());
    harness.presentCustomerCenter.mockRejectedValue(new Error("no center"));
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.manageSubscription();
    });
    expect(eventsNamed("gogopass_manage_opened")).toEqual([]);
  });
});

describe("plan_change_result", () => {
  beforeEach(() => {
    setPlatform("android");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE", "1");
    harness.get.mockResolvedValue(activeStatus());
    harness.post.mockImplementation(async (path: string) => {
      if (path === "/customer-billing/gogopass/sync") {
        return activeStatus({ productId: "gogopass_annual" });
      }
      throw new Error(`unexpected post ${path}`);
    });
  });

  it("given an upgrade the store applied > then reports monthly to annual, changed", async () => {
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.changePlanWithOutcome("annual");
    });
    expect(eventsNamed("gogopass_plan_change_result")).toEqual([
      { from: "monthly", outcome: "changed", to: "annual" },
    ]);
  });

  it("given the payment is pending > then reports pending with its code", async () => {
    harness.purchase.mockImplementation(async () => {
      throw new RevenueCatPaymentPendingError();
    });
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.changePlanWithOutcome("annual");
    });
    expect(eventsNamed("gogopass_plan_change_result")).toEqual([
      { error_code: "payment_pending", from: "monthly", outcome: "pending", to: "annual" },
    ]);
  });
});
