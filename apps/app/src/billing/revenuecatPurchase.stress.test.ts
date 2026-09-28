import { describe, expect, it, vi } from "vitest";

vi.mock("expo-crypto", () => ({
  randomUUID: vi.fn(() => "22222222-2222-4222-8222-222222222222"),
}));

import { ApiError } from "@mobile/api/client";
import type { GoGoPassEnrollmentPermitResponse } from "@mobile/api/billingTypes";
import { parseGoGoPassSubscriptionStatus } from "@mobile/api/billingTypes";
import type { GoGoPassSubscriptionStatus } from "./api";
import {
  createGoGoPassPurchaseController,
  resolveGoGoPassPurchaseBlock,
} from "./revenuecatPurchase";
import type { RevenueCatPlatformClient } from "./revenuecatClient.types";

/*
 * The controller is the last gate before a store sheet opens. It must refuse
 * any account the server did not admit, whichever of the two admission fields
 * says so, including a code this binary has never seen (the tolerant parser
 * turns it into `unavailable`). Nothing may be reserved or charged.
 */

function status(overrides: Record<string, unknown> = {}): GoGoPassSubscriptionStatus {
  const parsed = parseGoGoPassSubscriptionStatus({
    allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
    appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    enabled: true,
    enrollment: { enrollmentOpen: true, maxMembers: 100 },
    entitlementId: "gogopass",
    isActive: false,
    status: "none",
    ...overrides,
  });
  if (!parsed) throw new Error("fixture status did not parse");
  return parsed;
}

function setup(initial: GoGoPassSubscriptionStatus, hasOwnedRetry = false) {
  const api = {
    getGoGoPassStatus: vi.fn(async () => initial),
    releaseGoGoPassEnrollment: vi.fn(async () => ({ released: true })),
    reserveGoGoPassEnrollment: vi.fn(
      async ({ attemptId }: { attemptId: string }): Promise<GoGoPassEnrollmentPermitResponse> => ({
        // The owned retry's permit was already started before the cancel.
        permit: { attemptId, status: "purchase_started" },
      }),
    ),
    startGoGoPassEnrollmentPurchase: vi.fn(async ({ attemptId }: { attemptId: string }) => ({
      permit: { attemptId, status: "purchase_started" as const },
    })),
    syncGoGoPassStatus: vi.fn(async () => status({ isActive: true, status: "active" })),
  };
  const client: RevenueCatPlatformClient = {
    configure: vi.fn(async () => undefined),
    purchase: vi.fn(async (_period, _guard, beginPurchase: () => Promise<void>) =>
      beginPurchase(),
    ),
    restore: vi.fn(async () => undefined),
    supportsPlanChange: true,
    supportsRestore: true,
  };
  const controller = createGoGoPassPurchaseController({
    api,
    apiKey: "test_public_key",
    assertOperationOwner: vi.fn(),
    client,
    initialRetryableAttemptId: hasOwnedRetry ? "22222222-2222-4222-8222-222222222222" : null,
  });
  return { api, client, controller };
}

describe("purchase admission gate (controller)", () => {
  it.each([
    ["sales_closed", "billing_unavailable"],
    ["not_in_region", "billing_unavailable"],
    ["terms_required", "billing_unavailable"],
    ["already_active_other_store", "billing_unavailable"],
    ["pilot_capacity_reached", "pilot_closed"],
    ["purchase_reconciliation_pending", "operation_in_progress"],
  ])(
    "refuses admissionReason %s sent without the legacy field, before any permit or store call",
    async (admissionReason, code) => {
      const { api, client, controller } = setup(status({ admissionReason }));
      await expect(controller.purchase("monthly")).rejects.toMatchObject({ code });
      expect(api.reserveGoGoPassEnrollment).not.toHaveBeenCalled();
      expect(client.configure).not.toHaveBeenCalled();
      expect(client.purchase).not.toHaveBeenCalled();
    },
  );

  it("refuses a code from a newer server, which the tolerant parser turned into unavailable", async () => {
    const future = status({ admissionReason: "kyc_required_2027" });
    expect(future.admissionReason).toBe("unavailable");
    const { api, client, controller } = setup(future);
    await expect(controller.purchase("annual")).rejects.toMatchObject({
      code: "billing_unavailable",
    });
    expect(api.reserveGoGoPassEnrollment).not.toHaveBeenCalled();
    expect(client.purchase).not.toHaveBeenCalled();
  });

  it("still lets the owner of a cancelled attempt retry through reconciliation_pending", async () => {
    const { client, controller } = setup(
      status({ admissionReason: "purchase_reconciliation_pending" }),
      true,
    );
    await expect(controller.purchase("monthly")).resolves.toMatchObject({ outcome: "active" });
    expect(client.purchase).toHaveBeenCalledTimes(1);
  });

  it("keeps refusing the legacy-only field an older server sends", async () => {
    const { client, controller } = setup(status({ purchaseBlockedReason: "tier_unavailable" }));
    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "billing_unavailable",
    });
    expect(client.purchase).not.toHaveBeenCalled();
  });
});

describe("the two-device fence at purchase start", () => {
  function reservedSetup(syncStatus: GoGoPassSubscriptionStatus) {
    const fixture = setup(status());
    fixture.api.reserveGoGoPassEnrollment.mockImplementation(async ({ attemptId }) => ({
      permit: { attemptId, expiresAt: "2026-10-11T00:00:00.000Z", status: "reserved" },
    }));
    fixture.api.startGoGoPassEnrollmentPurchase.mockRejectedValue(
      new ApiError("already active", 409, "GOGOPASS_ALREADY_ACTIVE"),
    );
    fixture.api.syncGoGoPassStatus.mockResolvedValue(syncStatus);
    return fixture;
  }

  it("another device (or the web) activated first: already active, never a failed checkout", async () => {
    const { api, controller } = reservedSetup(status({ isActive: true, status: "active" }));
    await expect(controller.purchase("monthly")).resolves.toMatchObject({
      outcome: "already_active",
      status: { isActive: true },
    });
    expect(api.syncGoGoPassStatus).toHaveBeenCalledTimes(1);
    expect(controller.hasRetryablePurchase).toBe(false);
  });

  it("the server says active but the sync cannot confirm it yet: a pending confirmation, not a store failure", async () => {
    const { controller } = reservedSetup(status());
    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "entitlement_pending",
    });
  });
});

describe("resolveGoGoPassPurchaseBlock", () => {
  it("prefers the real admission reason, falls back to the legacy field, and is null only when both are absent", () => {
    expect(
      resolveGoGoPassPurchaseBlock({
        admissionReason: "sales_closed",
        purchaseBlockedReason: "tier_unavailable",
      }),
    ).toBe("sales_closed");
    expect(resolveGoGoPassPurchaseBlock({ purchaseBlockedReason: "pilot_capacity_reached" })).toBe(
      "pilot_capacity_reached",
    );
    expect(resolveGoGoPassPurchaseBlock({})).toBeNull();
  });
});
