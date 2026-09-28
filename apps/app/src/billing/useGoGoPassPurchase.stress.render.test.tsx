import { act, renderHook, waitFor } from "@testing-library/react";
import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Stress cases for the GoGoPass purchase controller hook: rapid repeated
 * taps, a pull-to-refresh racing a store sheet, network loss on either side
 * of the charge, a Play / Ask to Buy payment that stays pending, and a status
 * from a newer server. The hook is the one owner of billing state for every
 * screen that uses it (the paywall and Account settings), so a duplicate call
 * must never clobber the operation already in flight, drop its result, or
 * report it twice.
 */

type Deferred<T> = {
  promise: Promise<T>;
  reject: (error: unknown) => void;
  resolve: (value: T) => void;
};

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
}

const harness = vi.hoisted(() => ({
  attemptIds: [] as string[],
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
  uuid: 0,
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
  randomUUID: vi.fn(() => {
    harness.uuid += 1;
    return `00000000-0000-4000-8000-${String(harness.uuid).padStart(12, "0")}`;
  }),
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

const APP_USER_ID = "3f2b8c1e-7d4a-4e5b-9c6d-1a2b3c4d5e6f";

function status(overrides: Record<string, unknown> = {}) {
  return {
    allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
    appUserId: APP_USER_ID,
    enabled: true,
    enrollment: { enrollmentOpen: true, maxMembers: 100 },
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

let syncResponse: () => Promise<unknown>;

function routePosts() {
  harness.post.mockImplementation(async (path: string, body?: { attemptId?: string }) => {
    if (path === "/customer-billing/gogopass/permit") {
      harness.attemptIds.push(body?.attemptId ?? "");
      return {
        permit: {
          attemptId: body?.attemptId,
          expiresAt: "2026-10-12T00:00:00.000Z",
          status: "reserved",
        },
      };
    }
    if (path === "/customer-billing/gogopass/permit/start") {
      return { permit: { attemptId: body?.attemptId, status: "purchase_started" } };
    }
    if (path === "/customer-billing/gogopass/permit/release") return { released: true };
    if (path === "/customer-billing/gogopass/sync") return syncResponse();
    throw new Error(`unexpected post ${path}`);
  });
}

function eventsNamed(name: string): unknown[] {
  return harness.trackClientEvent.mock.calls
    .filter(([event]) => event === name)
    .map(([, props]) => props);
}

function postsTo(path: string): number {
  return harness.post.mock.calls.filter(([called]) => called === path).length;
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
  harness.attemptIds = [];
  harness.uuid = 0;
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
  syncResponse = async () => activeStatus();
  routePosts();
});

afterEach(() => {
  setPlatform(originalOS);
  vi.unstubAllEnvs();
});

describe("rapid repeated taps", () => {
  it("a double tap on Manage subscription opens the Customer Center once and both taps see it succeed", async () => {
    // Account settings disables its row only after a re-render, so two taps
    // in one frame both reach the hook.
    harness.get.mockResolvedValue(activeStatus({ store: "app_store" }));
    syncResponse = async () => activeStatus({ store: "app_store" });
    const center = deferred();
    harness.presentCustomerCenter.mockImplementation(() => center.promise);
    const hook = await renderReadyHook();

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    await act(async () => {
      first = hook.result.current.manageSubscription();
      second = hook.result.current.manageSubscription();
    });
    await waitFor(() => expect(harness.presentCustomerCenter).toHaveBeenCalledTimes(1));
    // The Customer Center is still open: nothing may report a failure yet.
    expect(hook.result.current.phase).toBe("managing");
    expect(hook.result.current.errorCode).toBeNull();

    await act(async () => {
      center.resolve();
      await Promise.all([first, second]);
    });

    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(harness.presentCustomerCenter).toHaveBeenCalledTimes(1);
    expect(hook.result.current.phase).toBe("ready");
    expect(hook.result.current.errorCode).toBeNull();
    expect(eventsNamed("gogopass_manage_opened")).toEqual([{ store: "app_store" }]);
  });

  it("a double tap on Subscribe opens one store sheet, keeps the first result, and reports it once", async () => {
    const sheet = deferred();
    harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) => {
      await beginPurchase();
      await sheet.promise;
    });
    const hook = await renderReadyHook();

    let first!: Promise<string>;
    let second!: Promise<string>;
    await act(async () => {
      first = hook.result.current.purchaseWithOutcome("monthly");
      second = hook.result.current.purchaseWithOutcome("monthly");
    });
    await waitFor(() => expect(harness.purchase).toHaveBeenCalledTimes(1));
    expect(hook.result.current.phase).toBe("purchasing");
    expect(hook.result.current.errorCode).toBeNull();

    await act(async () => {
      sheet.resolve();
      await Promise.all([first, second]);
    });

    await expect(first).resolves.toBe("active");
    await expect(second).resolves.toBe("active");
    expect(harness.purchase).toHaveBeenCalledTimes(1);
    expect(postsTo("/customer-billing/gogopass/permit")).toBe(1);
    expect(hook.result.current.phase).toBe("ready");
    expect(hook.result.current.status?.isActive).toBe(true);
    expect(eventsNamed("gogopass_purchase_result")).toEqual([{ outcome: "active" }]);
  });

  it("a Restore tapped while checkout runs does not start, fail or report anything", async () => {
    const sheet = deferred();
    harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) => {
      await beginPurchase();
      await sheet.promise;
    });
    const hook = await renderReadyHook();

    let purchase!: Promise<string>;
    let restore!: Promise<boolean>;
    await act(async () => {
      purchase = hook.result.current.purchaseWithOutcome("annual");
      restore = hook.result.current.restore();
    });
    await expect(restore).resolves.toBe(false);
    expect(harness.restore).not.toHaveBeenCalled();
    expect(hook.result.current.phase).toBe("purchasing");
    expect(hook.result.current.errorCode).toBeNull();

    await act(async () => {
      sheet.resolve();
      await purchase;
    });
    await expect(purchase).resolves.toBe("active");
    expect(eventsNamed("gogopass_restore_result")).toEqual([]);
    expect(eventsNamed("gogopass_purchase_result")).toEqual([{ outcome: "active" }]);
  });

  it("a double tap on a plan change confirm runs one store sheet and reports it once", async () => {
    setPlatform("android");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE", "1");
    harness.get.mockResolvedValue(activeStatus());
    syncResponse = async () => activeStatus({ productId: "gogopass_annual" });
    const sheet = deferred();
    harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) => {
      await beginPurchase();
      await sheet.promise;
    });
    const hook = await renderReadyHook();

    let first!: Promise<string>;
    let second!: Promise<string>;
    await act(async () => {
      first = hook.result.current.changePlanWithOutcome("annual");
      second = hook.result.current.changePlanWithOutcome("annual");
    });
    await waitFor(() => expect(harness.purchase).toHaveBeenCalledTimes(1));
    expect(hook.result.current.errorCode).toBeNull();

    await act(async () => {
      sheet.resolve();
      await Promise.all([first, second]);
    });
    await expect(first).resolves.toBe("changed");
    await expect(second).resolves.toBe("changed");
    expect(harness.purchase).toHaveBeenCalledTimes(1);
    expect(eventsNamed("gogopass_plan_change_result")).toEqual([
      { from: "monthly", outcome: "changed", to: "annual" },
    ]);
  });
});

describe("a status refresh racing an operation", () => {
  it("a pull-to-refresh while the purchase is confirming never drops the purchase result", async () => {
    const confirming = deferred<unknown>();
    syncResponse = () => confirming.promise;
    const hook = await renderReadyHook();

    let purchase!: Promise<string>;
    await act(async () => {
      purchase = hook.result.current.purchaseWithOutcome("monthly");
    });
    await waitFor(() => expect(postsTo("/customer-billing/gogopass/sync")).toBe(1));

    // The member pulls to refresh while the store has charged and the server
    // is still confirming. The pre-purchase status must not win.
    await act(async () => {
      await hook.result.current.refresh();
    });
    expect(hook.result.current.phase).toBe("purchasing");
    expect(hook.result.current.canPurchase).toBe(false);

    await act(async () => {
      confirming.resolve(activeStatus());
      await purchase;
    });
    await expect(purchase).resolves.toBe("active");
    expect(hook.result.current.phase).toBe("ready");
    expect(hook.result.current.status?.isActive).toBe(true);
    expect(eventsNamed("gogopass_purchase_result")).toEqual([{ outcome: "active" }]);
  });

  it("an account switch still takes over from an operation of the previous account", async () => {
    const sheet = deferred();
    harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) => {
      await beginPurchase();
      await sheet.promise;
    });
    const hook = await renderReadyHook();
    let purchase!: Promise<string>;
    await act(async () => {
      purchase = hook.result.current.purchaseWithOutcome("monthly");
    });
    await waitFor(() => expect(harness.purchase).toHaveBeenCalledTimes(1));

    harness.session = { _id: "account-b", access_token: "account-b-token" };
    harness.get.mockResolvedValue(status({ appUserId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" }));
    hook.rerender();
    await waitFor(() =>
      expect(hook.result.current.status?.appUserId).toBe("9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"),
    );
    expect(hook.result.current.phase).toBe("ready");

    await act(async () => {
      sheet.resolve();
      await purchase;
    });
    // Account A's late answer never lands on account B.
    expect(hook.result.current.status?.appUserId).toBe("9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d");
    harness.session = { _id: "account-a", access_token: "account-a-token" };
  });
});

describe("network loss", () => {
  it("before the store sheet: nothing is charged, no permit is taken, and the error says so", async () => {
    const hook = await renderReadyHook();
    harness.get.mockRejectedValueOnce(new TypeError("Network request failed"));
    let outcome!: string;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(outcome).toBe("error");
    expect(harness.purchase).not.toHaveBeenCalled();
    expect(postsTo("/customer-billing/gogopass/permit")).toBe(0);
    expect(hook.result.current.errorCode).toBe("purchase_failed");
    expect(hook.result.current.canPurchase).toBe(false);
  });

  it("while taking the permit: the retry reuses the same attempt id (idempotent), never a second one", async () => {
    const hook = await renderReadyHook();
    const routed = harness.post.getMockImplementation();
    harness.post.mockImplementationOnce(async (path: string, body?: { attemptId?: string }) => {
      harness.attemptIds.push(body?.attemptId ?? "");
      throw new TypeError(`Network request failed for ${path}`);
    });
    await act(async () => {
      await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(harness.purchase).not.toHaveBeenCalled();
    harness.post.mockImplementation(routed!);

    await act(async () => {
      await hook.result.current.reconcile();
    });
    let outcome!: string;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(outcome).toBe("active");
    expect(harness.attemptIds).toHaveLength(2);
    expect(harness.attemptIds[1]).toBe(harness.attemptIds[0]);
  });

  it("after the charge: the member is told it may have gone through, the started permit is kept, and a status check activates", async () => {
    syncResponse = async () => {
      throw new TypeError("Network request failed");
    };
    const hook = await renderReadyHook();
    let outcome!: string;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(outcome).toBe("error");
    expect(hook.result.current.errorCode).toBe("entitlement_pending");
    expect(postsTo("/customer-billing/gogopass/permit/release")).toBe(0);
    expect(eventsNamed("gogopass_purchase_result")).toEqual([
      { error_code: "entitlement_pending", outcome: "pending" },
    ]);

    syncResponse = async () => activeStatus();
    await act(async () => {
      await hook.result.current.reconcile();
    });
    expect(hook.result.current.status?.isActive).toBe(true);
    expect(hook.result.current.canPurchase).toBe(false);
  });
});

describe("cancelled, failed and pending store answers", () => {
  it("a cancelled sheet releases nothing it already started and leaves one owned retry", async () => {
    harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) => {
      await beginPurchase();
      throw new RevenueCatPurchaseCancelledError();
    });
    const hook = await renderReadyHook();
    let outcome!: string;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(outcome).toBe("cancelled");
    expect(hook.result.current.errorCode).toBe("purchase_cancelled");
    expect(hook.result.current.canPurchase).toBe(true);
    expect(postsTo("/customer-billing/gogopass/permit/release")).toBe(0);
  });

  it("an Ask to Buy / Play pending payment keeps the permit, blocks a second sheet, and reports pending", async () => {
    harness.purchase.mockImplementation(async (_period, _guard, beginPurchase) => {
      await beginPurchase();
      throw new RevenueCatPaymentPendingError();
    });
    const hook = await renderReadyHook();
    let outcome!: string;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(outcome).toBe("error");
    expect(hook.result.current.errorCode).toBe("payment_pending");
    expect(hook.result.current.canPurchase).toBe(false);
    expect(postsTo("/customer-billing/gogopass/permit/release")).toBe(0);
    expect(eventsNamed("gogopass_purchase_result")).toEqual([
      { error_code: "payment_pending", outcome: "pending" },
    ]);

    // The server now holds the started permit; the status check must not
    // reopen checkout on the device that is waiting for the parent / bank.
    harness.get.mockResolvedValue(
      status({
        admissionReason: "purchase_reconciliation_pending",
        purchaseBlockedReason: "purchase_reconciliation_pending",
      }),
    );
    syncResponse = async () =>
      status({
        admissionReason: "purchase_reconciliation_pending",
        purchaseBlockedReason: "purchase_reconciliation_pending",
      });
    await act(async () => {
      await hook.result.current.reconcile();
    });
    expect(hook.result.current.canPurchase).toBe(false);
    expect(hook.result.current.unavailableReason).toBe("operation_in_progress");
  });

  it("a store failure that is not a cancellation releases the unstarted permit", async () => {
    harness.purchase.mockImplementation(async () => {
      throw new Error("BillingClient disconnected");
    });
    const hook = await renderReadyHook();
    await act(async () => {
      await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(hook.result.current.errorCode).toBe("purchase_failed");
    expect(postsTo("/customer-billing/gogopass/permit/release")).toBe(1);
  });
});

describe("a status from a newer server", () => {
  it("an unknown admission code keeps checkout closed and survives parsing", async () => {
    harness.get.mockResolvedValue(
      status({ admissionReason: "kyc_required_2027", purchaseBlockedReason: "tier_unavailable" }),
    );
    const hook = await renderReadyHook();
    expect(hook.result.current.status?.admissionReason).toBe("unavailable");
    expect(hook.result.current.canPurchase).toBe(false);
  });

  it("an admission reason without the legacy field still blocks checkout (fail closed)", async () => {
    // A server that has retired the frozen legacy field still says why the
    // account is not admitted; the app must not open checkout on the gap.
    harness.get.mockResolvedValue(status({ admissionReason: "sales_closed" }));
    const hook = await renderReadyHook();
    expect(hook.result.current.canPurchase).toBe(false);

    let outcome!: string;
    await act(async () => {
      outcome = await hook.result.current.purchaseWithOutcome("monthly");
    });
    expect(outcome).toBe("error");
    expect(postsTo("/customer-billing/gogopass/permit")).toBe(0);
    expect(harness.purchase).not.toHaveBeenCalled();
  });

  it("an unknown future code with no legacy field also stays closed", async () => {
    harness.get.mockResolvedValue(status({ admissionReason: "kyc_required_2027" }));
    const hook = await renderReadyHook();
    expect(hook.result.current.status?.admissionReason).toBe("unavailable");
    expect(hook.result.current.canPurchase).toBe(false);
  });

  it("an unknown period type or a malformed plan change never fails the whole status", async () => {
    harness.get.mockResolvedValue(
      activeStatus({ periodType: "grace_v2", planChange: { allowed: "yes" } }),
    );
    const hook = await renderReadyHook();
    expect(hook.result.current.status?.isActive).toBe(true);
    expect(hook.result.current.status?.periodType).toBeUndefined();
    expect(hook.result.current.status?.planChange).toBeUndefined();
  });

  it("an unsafe management URL still rejects the status (strict fields stay strict)", async () => {
    harness.get.mockResolvedValue(activeStatus({ managementUrl: "javascript:alert(1)" }));
    const hook = renderHook(() => useGoGoPassPurchase());
    await waitFor(() => expect(hook.result.current.phase).toBe("error"));
    expect(hook.result.current.status).toBeNull();
    expect(hook.result.current.canPurchase).toBe(false);
  });
});
