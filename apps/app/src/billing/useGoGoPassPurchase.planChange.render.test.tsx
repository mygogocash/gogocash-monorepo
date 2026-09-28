import { act, renderHook, waitFor } from "@testing-library/react";
import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  configure: vi.fn(async () => undefined),
  get: vi.fn(),
  post: vi.fn(),
  purchase: vi.fn(
    async (
      _period: unknown,
      _guard: unknown,
      beginPurchase: () => Promise<void>,
      _productChange?: unknown,
    ) => beginPurchase(),
  ),
  session: {
    _id: "account-a",
    access_token: "account-a-token",
  } as { _id: string; access_token: string },
  supportsPlanChange: true,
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
  randomUUID: vi.fn(() => "33333333-3333-4333-8333-333333333333"),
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
    restore: vi.fn(async () => undefined),
    get supportsPlanChange() {
      return harness.supportsPlanChange;
    },
    supportsRestore: true,
  },
}));

import { useGoGoPassPurchase } from "./useGoGoPassPurchase";
import {
  RevenueCatPaymentPendingError,
  RevenueCatPurchaseCancelledError,
} from "./revenuecatClient.types";

/*
 * Slice B3: the hook's plan-change surface. The controller owns the rules
 * (tested in revenuecatPurchase.test.ts); this pins what the screen sees.
 */

function status(overrides: Record<string, unknown> = {}) {
  return {
    allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
    appUserId: "revenuecat-a",
    currentPeriodEnd: "2026-10-27T05:00:00.000Z",
    enabled: true,
    entitlementId: "gogopass",
    isActive: true,
    periodType: "normal",
    planChange: { allowed: true },
    productId: "gogopass_monthly",
    status: "active",
    store: "play_store",
    willRenew: true,
    ...overrides,
  };
}

const originalOS = Platform.OS;

function setPlatform(os: string) {
  Object.defineProperty(Platform, "OS", { configurable: true, value: os, writable: true });
}

async function renderReadyHook() {
  const hook = renderHook(() => useGoGoPassPurchase());
  await waitFor(() => expect(hook.result.current.phase).toBe("ready"));
  return hook;
}

beforeEach(() => {
  harness.configure.mockClear();
  harness.get.mockReset();
  harness.post.mockReset();
  harness.purchase.mockReset();
  harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) =>
    beginPurchase(),
  );
  harness.supportsPlanChange = true;
  harness.get.mockResolvedValue(status());
  harness.post.mockImplementation(async (path: string) => {
    if (path === "/customer-billing/gogopass/sync") {
      return status({ productId: "gogopass_annual" });
    }
    throw new Error(`unexpected post ${path}`);
  });
  setPlatform("android");
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE", "1");
});

afterEach(() => {
  setPlatform(originalOS);
  vi.unstubAllEnvs();
});

describe("useGoGoPassPurchase > plan change", () => {
  it("offers in-app plan change on a native store client when the flag is on", async () => {
    const hook = await renderReadyHook();
    expect(hook.result.current.supportsPlanChange).toBe(true);
  });

  it("switches plans, commits the re-read status and reports the store's answer", async () => {
    const hook = await renderReadyHook();

    let outcome: string | undefined;
    await act(async () => {
      outcome = await hook.result.current.changePlanWithOutcome("annual");
    });

    expect(outcome).toBe("changed");
    expect(harness.purchase).toHaveBeenCalledWith(
      "annual",
      expect.objectContaining({ expectedAppUserId: "revenuecat-a", expectedCurrencyCode: "THB" }),
      expect.any(Function),
      { fromProductId: "gogopass_monthly", replacementMode: "WITH_TIME_PRORATION" },
    );
    expect(hook.result.current.status?.productId).toBe("gogopass_annual");
    expect(hook.result.current.phase).toBe("ready");
    expect(hook.result.current.errorCode).toBeNull();
  });

  it("marks the operation busy while the store sheet is open", async () => {
    let finish!: () => void;
    harness.purchase.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const hook = await renderReadyHook();

    let pending!: Promise<string>;
    act(() => {
      pending = hook.result.current.changePlanWithOutcome("annual");
    });
    await waitFor(() => expect(hook.result.current.phase).toBe("changing_plan"));
    expect(hook.result.current.supportsRestore).toBe(false);
    // The capability is not cleared while busy, so the paywall's Restore
    // link stays mounted (disabled) instead of vanishing under focus.
    expect(hook.result.current.restoreCapable).toBe(true);
    expect(hook.result.current.unavailableReason).toBe("operation_in_progress");

    await act(async () => {
      finish();
      await pending;
    });
    expect(hook.result.current.phase).toBe("ready");
  });

  it("returns cancelled with no error when the member closes the store sheet", async () => {
    harness.purchase.mockRejectedValueOnce(new RevenueCatPurchaseCancelledError());
    const hook = await renderReadyHook();

    let outcome: string | undefined;
    await act(async () => {
      outcome = await hook.result.current.changePlanWithOutcome("annual");
    });

    expect(outcome).toBe("cancelled");
    expect(hook.result.current.errorCode).toBeNull();
    expect(hook.result.current.status?.productId).toBe("gogopass_monthly");
  });

  it("surfaces a Play payment that is still clearing as payment_pending", async () => {
    harness.purchase.mockRejectedValueOnce(new RevenueCatPaymentPendingError());
    const hook = await renderReadyHook();

    let outcome: string | undefined;
    await act(async () => {
      outcome = await hook.result.current.changePlanWithOutcome("annual");
    });

    expect(outcome).toBe("error");
    expect(hook.result.current.errorCode).toBe("payment_pending");
  });

  it("keeps plan change off and refuses it when the flag is not exactly 1", async () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE", "true");
    const hook = await renderReadyHook();
    expect(hook.result.current.supportsPlanChange).toBe(false);

    let outcome: string | undefined;
    await act(async () => {
      outcome = await hook.result.current.changePlanWithOutcome("annual");
    });

    expect(outcome).toBe("error");
    expect(hook.result.current.errorCode).toBe("plan_change_unavailable");
    expect(harness.purchase).not.toHaveBeenCalled();
  });

  it("keeps plan change off on a client that cannot switch in its store sheet (web)", async () => {
    harness.supportsPlanChange = false;
    const hook = await renderReadyHook();
    expect(hook.result.current.supportsPlanChange).toBe(false);
  });

  it("blocks a subscription from the other platform's store with its own code", async () => {
    harness.get.mockResolvedValue(status({ store: "app_store" }));
    const hook = await renderReadyHook();

    await act(async () => {
      await hook.result.current.changePlanWithOutcome("annual");
    });

    expect(hook.result.current.errorCode).toBe("plan_change_elsewhere");
    expect(harness.configure).not.toHaveBeenCalled();
  });
});
