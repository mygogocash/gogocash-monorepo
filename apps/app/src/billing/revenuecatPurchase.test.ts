import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID as createNativeUuid } from "expo-crypto";

vi.mock("expo-crypto", () => ({
  randomUUID: vi.fn(() => "11111111-1111-4111-8111-111111111111"),
}));

import { ApiError } from "@mobile/api/client";
import type { GoGoPassEnrollmentPermitResponse } from "@mobile/api/billingTypes";
import type { GoGoPassSubscriptionStatus } from "./api";
import {
  createGoGoPassPurchaseController,
  createGoGoPassPurchaseAttemptId,
  GoGoPassPurchaseError,
} from "./revenuecatPurchase";
import {
  RevenueCatClientError,
  RevenueCatPurchaseCancelledError,
  type RevenueCatPlatformClient,
} from "./revenuecatClient.types";

const ATTEMPT_ID = "11111111-1111-4111-8111-111111111111";

function status(
  overrides: Partial<GoGoPassSubscriptionStatus> = {},
): GoGoPassSubscriptionStatus {
  return {
    allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
    appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    enabled: true,
    entitlementId: "gogopass",
    enrollment: {
      enrollmentOpen: true,
      maxMembers: 100,
    },
    isActive: false,
    status: "none",
    ...overrides,
  };
}

function setup(
  initial = status(),
  synced = status({ isActive: true, status: "active" }),
  assertOperationOwner = vi.fn(),
  createAttemptId: () => string = () => ATTEMPT_ID,
) {
  const api = {
    getGoGoPassStatus: vi.fn(async () => initial),
    releaseGoGoPassEnrollment: vi.fn(async () => ({ released: true })),
    reserveGoGoPassEnrollment: vi.fn(
      async ({
        attemptId,
      }: {
        attemptId: string;
      }): Promise<GoGoPassEnrollmentPermitResponse> => ({
        permit: {
          attemptId,
          expiresAt: "2026-08-11T00:00:00.000Z",
          status: "reserved",
        },
      }),
    ),
    startGoGoPassEnrollmentPurchase: vi.fn(
      async ({ attemptId }: { attemptId: string }) => ({
        permit: { attemptId, status: "purchase_started" as const },
      }),
    ),
    syncGoGoPassStatus: vi.fn(async () => synced),
  };
  const client: RevenueCatPlatformClient = {
    configure: vi.fn(async () => undefined),
    purchase: vi.fn(
      async (_period, _guard, beginPurchase: () => Promise<void>) =>
        beginPurchase(),
    ),
    restore: vi.fn(async () => undefined),
    supportsRestore: true,
  };
  return {
    api,
    client,
    controller: createGoGoPassPurchaseController({
      api,
      apiKey: "test_public_key",
      assertOperationOwner,
      client,
      createAttemptId,
    }),
  };
}

describe("createGoGoPassPurchaseController", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates a strong UUID purchase attempt identity without Web Crypto", () => {
    vi.stubGlobal("crypto", undefined);

    expect(createGoGoPassPurchaseAttemptId()).toBe(ATTEMPT_ID);
    expect(createNativeUuid).toHaveBeenCalledOnce();
  });

  it("fails closed when native attempt identity generation is unavailable", () => {
    vi.mocked(createNativeUuid).mockImplementationOnce(() => {
      throw new Error("native crypto unavailable");
    });

    expect(() => createGoGoPassPurchaseAttemptId()).toThrow(
      expect.objectContaining({ code: "billing_unavailable" }),
    );
  });

  it("loads the backend-owned RevenueCat identity", async () => {
    const { api, controller } = setup();

    await expect(controller.getStatus()).resolves.toMatchObject({
      appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
      status: "none",
    });
    expect(api.getGoGoPassStatus).toHaveBeenCalledOnce();
  });

  it("purchases the selected package, then requires backend reconciliation", async () => {
    const { api, client, controller } = setup();

    await expect(controller.purchase("annual")).resolves.toMatchObject({
      outcome: "active",
      status: { isActive: true },
    });

    expect(client.configure).toHaveBeenCalledWith({
      apiKey: "test_public_key",
      appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    });
    expect(api.reserveGoGoPassEnrollment).toHaveBeenCalledOnce();
    expect(api.reserveGoGoPassEnrollment).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
    });
    expect(
      api.reserveGoGoPassEnrollment.mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(client.configure).mock.invocationCallOrder[0]!);
    expect(client.purchase).toHaveBeenCalledWith(
      "annual",
      {
        allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
        expectedAppUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
        expectedCurrencyCode: "THB",
        expectedPrice: 490,
      },
      expect.any(Function),
    );
    expect(api.syncGoGoPassStatus).toHaveBeenCalledOnce();
  });

  it("does not re-sell an already active entitlement", async () => {
    const active = status({ isActive: true, status: "active" });
    const { api, client, controller } = setup(active, active);

    await expect(controller.purchase("monthly")).resolves.toMatchObject({
      outcome: "already_active",
    });
    expect(client.configure).not.toHaveBeenCalled();
    expect(client.purchase).not.toHaveBeenCalled();
    expect(api.reserveGoGoPassEnrollment).not.toHaveBeenCalled();
  });

  it("blocks new enrollment when the pilot guardrail is closed", async () => {
    const { client, controller } = setup(
      status({
        enrollment: {
          enrollmentOpen: false,
          maxMembers: 100,
          reason: "pilot_capacity_reached",
        },
      }),
    );

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "pilot_closed",
    });
    expect(client.configure).not.toHaveBeenCalled();
  });

  it.each([
    ["disabled backend", status({ enabled: false }), "billing_unavailable"],
    [
      "missing app user id",
      status({ appUserId: undefined }),
      "identity_unavailable",
    ],
  ] as const)("fails closed for %s", async (_label, current, code) => {
    const { client, controller } = setup(current);

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code,
    });
    expect(client.configure).not.toHaveBeenCalled();
  });

  it.each([
    "manual_membership_conflict",
    "quest_incompatible",
    "tier_unavailable",
  ] as const)(
    "blocks %s readiness failures before reserving or configuring",
    async (purchaseBlockedReason) => {
      const { api, client, controller } = setup(
        status({ purchaseBlockedReason }),
      );

      await expect(controller.purchase("monthly")).rejects.toMatchObject({
        code: "billing_unavailable",
      });
      expect(api.reserveGoGoPassEnrollment).not.toHaveBeenCalled();
      expect(client.configure).not.toHaveBeenCalled();
    },
  );

  it("fails closed before SDK configuration when the permit response is invalid", async () => {
    const { api, client, controller } = setup();
    api.reserveGoGoPassEnrollment.mockResolvedValueOnce({} as never);

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "billing_unavailable",
    });
    expect(client.configure).not.toHaveBeenCalled();
    expect(client.purchase).not.toHaveBeenCalled();
  });

  it("fails closed when the server echoes a different permit attempt", async () => {
    const { api, client, controller } = setup();
    api.reserveGoGoPassEnrollment.mockResolvedValueOnce({
      permit: {
        attemptId: "22222222-2222-4222-8222-222222222222",
        expiresAt: "2026-08-11T00:00:00.000Z",
        status: "reserved",
      },
    });

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "billing_unavailable",
    });
    expect(client.configure).not.toHaveBeenCalled();
    expect(client.purchase).not.toHaveBeenCalled();
  });

  it("does not repurchase when an activated permit reconciles active", async () => {
    const { api, client, controller } = setup();
    api.reserveGoGoPassEnrollment.mockResolvedValueOnce({
      permit: { status: "activated" },
    } as never);

    await expect(controller.purchase("monthly")).resolves.toMatchObject({
      outcome: "already_active",
      status: { isActive: true },
    });

    expect(api.syncGoGoPassStatus).toHaveBeenCalledOnce();
    expect(client.configure).not.toHaveBeenCalled();
    expect(client.purchase).not.toHaveBeenCalled();
  });

  it("only resumes an expired member purchase after reconciling an activated permit", async () => {
    const inactive = status();
    const active = status({ isActive: true, status: "active" });
    const { api, client, controller } = setup(inactive, active);
    api.reserveGoGoPassEnrollment.mockResolvedValueOnce({
      permit: { status: "activated" },
    } as never);
    api.syncGoGoPassStatus
      .mockResolvedValueOnce(inactive)
      .mockResolvedValueOnce(active);

    await expect(controller.purchase("monthly")).resolves.toMatchObject({
      outcome: "active",
      status: { isActive: true },
    });

    expect(api.syncGoGoPassStatus).toHaveBeenCalledTimes(2);
    expect(client.purchase).toHaveBeenCalledOnce();
  });

  it("maps an attempt lease conflict to operation in progress", async () => {
    const { api, client, controller } = setup();
    api.reserveGoGoPassEnrollment.mockRejectedValueOnce(
      new ApiError("permit conflict", 409, "GOGOPASS_PERMIT_CONFLICT"),
    );

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "operation_in_progress",
    });
    expect(client.configure).not.toHaveBeenCalled();
    expect(client.purchase).not.toHaveBeenCalled();
  });

  it("maps a raced pilot capacity conflict to pilot closed", async () => {
    const { api, client, controller } = setup();
    api.reserveGoGoPassEnrollment.mockRejectedValueOnce(
      new ApiError("pilot full", 409, "GOGOPASS_PILOT_FULL"),
    );

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "pilot_closed",
    });
    expect(client.configure).not.toHaveBeenCalled();
    expect(client.purchase).not.toHaveBeenCalled();
  });

  it("does not guess the meaning of an unknown permit conflict", async () => {
    const { api, client, controller } = setup();
    const conflict = new ApiError("unknown conflict", 409);
    api.reserveGoGoPassEnrollment.mockRejectedValueOnce(conflict);

    await expect(controller.purchase("monthly")).rejects.toBe(conflict);
    expect(client.configure).not.toHaveBeenCalled();
    expect(client.purchase).not.toHaveBeenCalled();
  });

  it("fails closed when the platform public SDK key is missing", async () => {
    const { api, client } = setup();
    const controller = createGoGoPassPurchaseController({
      api,
      apiKey: null,
      assertOperationOwner: vi.fn(),
      client,
    });

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "sdk_unconfigured",
    });
    expect(client.configure).not.toHaveBeenCalled();
  });

  it("retains a purchase-started permit when the customer cancels the store sheet", async () => {
    const { api, client, controller } = setup();
    vi.mocked(client.purchase).mockImplementationOnce(
      async (_period, _guard, beginPurchase) => {
        await beginPurchase();
        throw new RevenueCatPurchaseCancelledError();
      },
    );

    await expect(controller.purchase("monthly")).resolves.toMatchObject({
      outcome: "cancelled",
    });
    expect(api.releaseGoGoPassEnrollment).not.toHaveBeenCalled();
  });

  it("reuses the owned purchase-started attempt after cancellation instead of conflicting or consuming another seat", async () => {
    const createAttemptId = vi
      .fn<() => string>()
      .mockReturnValueOnce(ATTEMPT_ID)
      .mockReturnValueOnce("22222222-2222-4222-8222-222222222222");
    const { api, client, controller } = setup(
      status(),
      status({ isActive: true, status: "active" }),
      vi.fn(),
      createAttemptId,
    );
    vi.mocked(client.purchase)
      .mockImplementationOnce(async (_period, _guard, beginPurchase) => {
        await beginPurchase();
        throw new RevenueCatPurchaseCancelledError();
      })
      .mockImplementationOnce(async (_period, _guard, beginPurchase) => {
        await beginPurchase();
      });

    await expect(controller.purchase("monthly")).resolves.toMatchObject({
      outcome: "cancelled",
    });
    api.reserveGoGoPassEnrollment.mockImplementationOnce(
      async ({ attemptId }: { attemptId: string }) => ({
        permit: { attemptId, status: "purchase_started" as const },
      }),
    );
    await expect(controller.purchase("monthly")).resolves.toMatchObject({
      outcome: "active",
    });

    expect(createAttemptId).toHaveBeenCalledOnce();
    expect(api.reserveGoGoPassEnrollment).toHaveBeenLastCalledWith({
      attemptId: ATTEMPT_ID,
    });
    expect(api.startGoGoPassEnrollmentPurchase).toHaveBeenCalledOnce();
  });

  it("recovers an explicitly cancelled attempt after the controller is recreated", async () => {
    const pending = status({
      purchaseBlockedReason: "purchase_reconciliation_pending",
    });
    const synced = status({ isActive: true, status: "active" });
    const createAttemptId = vi.fn(() => "22222222-2222-4222-8222-222222222222");
    const { api, client } = setup(pending, synced);
    api.reserveGoGoPassEnrollment.mockImplementationOnce(
      async ({ attemptId }: { attemptId: string }) => ({
        permit: { attemptId, status: "purchase_started" as const },
      }),
    );
    const retryAttemptPersistence = {
      clear: vi.fn(async () => undefined),
      save: vi.fn(async (_attemptId: string) => undefined),
    };
    const controller = createGoGoPassPurchaseController({
      api,
      apiKey: "test_public_key",
      assertOperationOwner: vi.fn(),
      client,
      createAttemptId,
      initialRetryableAttemptId: ATTEMPT_ID,
      retryAttemptPersistence,
    });

    expect(controller.hasRetryablePurchase).toBe(true);
    await expect(controller.purchase("monthly")).resolves.toMatchObject({
      outcome: "active",
    });

    expect(createAttemptId).not.toHaveBeenCalled();
    expect(api.reserveGoGoPassEnrollment).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
    });
    expect(api.startGoGoPassEnrollmentPurchase).not.toHaveBeenCalled();
    expect(retryAttemptPersistence.clear).toHaveBeenCalledOnce();
  });

  it("recovers the same reserved attempt after an ambiguous permit response", async () => {
    let persistedAttemptId: string | null = null;
    const retryAttemptPersistence = {
      clear: vi.fn(async () => {
        persistedAttemptId = null;
      }),
      save: vi.fn(async (attemptId: string) => {
        persistedAttemptId = attemptId;
      }),
    };
    const first = setup();
    first.api.reserveGoGoPassEnrollment.mockRejectedValueOnce(
      new Error("permit response lost"),
    );
    const firstController = createGoGoPassPurchaseController({
      api: first.api,
      apiKey: "test_public_key",
      assertOperationOwner: vi.fn(),
      client: first.client,
      retryAttemptPersistence,
    });

    await expect(firstController.purchase("monthly")).rejects.toThrow(
      "permit response lost",
    );
    expect(persistedAttemptId).toBe(ATTEMPT_ID);
    expect(first.client.purchase).not.toHaveBeenCalled();

    const createAttemptId = vi.fn(() => "22222222-2222-4222-8222-222222222222");
    const second = setup();
    const recoveredController = createGoGoPassPurchaseController({
      api: second.api,
      apiKey: "test_public_key",
      assertOperationOwner: vi.fn(),
      client: second.client,
      createAttemptId,
      initialRetryableAttemptId: persistedAttemptId,
      retryAttemptPersistence,
    });

    await expect(
      recoveredController.purchase("monthly"),
    ).resolves.toMatchObject({ outcome: "active" });
    expect(createAttemptId).not.toHaveBeenCalled();
    expect(second.api.reserveGoGoPassEnrollment).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
    });
  });

  it("recovers the same purchase-started attempt when the fence response is lost", async () => {
    let persistedAttemptId: string | null = null;
    const retryAttemptPersistence = {
      clear: vi.fn(async () => {
        persistedAttemptId = null;
      }),
      save: vi.fn(async (attemptId: string) => {
        persistedAttemptId = attemptId;
      }),
    };
    const first = setup();
    first.api.startGoGoPassEnrollmentPurchase.mockRejectedValueOnce(
      new Error("purchase-start response lost"),
    );
    first.api.releaseGoGoPassEnrollment.mockResolvedValueOnce({
      released: false,
    });
    const firstController = createGoGoPassPurchaseController({
      api: first.api,
      apiKey: "test_public_key",
      assertOperationOwner: vi.fn(),
      client: first.client,
      retryAttemptPersistence,
    });

    await expect(firstController.purchase("monthly")).rejects.toThrow(
      "purchase-start response lost",
    );
    expect(persistedAttemptId).toBe(ATTEMPT_ID);

    const second = setup();
    second.api.reserveGoGoPassEnrollment.mockImplementationOnce(
      async ({ attemptId }: { attemptId: string }) => ({
        permit: { attemptId, status: "purchase_started" as const },
      }),
    );
    const recoveredController = createGoGoPassPurchaseController({
      api: second.api,
      apiKey: "test_public_key",
      assertOperationOwner: vi.fn(),
      client: second.client,
      createAttemptId: vi.fn(() => "22222222-2222-4222-8222-222222222222"),
      initialRetryableAttemptId: persistedAttemptId,
      retryAttemptPersistence,
    });

    await expect(
      recoveredController.purchase("monthly"),
    ).resolves.toMatchObject({ outcome: "active" });
    expect(second.api.startGoGoPassEnrollmentPurchase).not.toHaveBeenCalled();
  });

  it("rechecks account ownership after clearing a recovered retry marker", async () => {
    let ownerCurrent = true;
    let resolveClear!: () => void;
    const clearStarted = new Promise<void>((resolve) => {
      resolveClear = resolve;
    });
    let finishClear!: () => void;
    const clearBlocked = new Promise<void>((resolve) => {
      finishClear = resolve;
    });
    const retryAttemptPersistence = {
      clear: vi.fn(async () => {
        resolveClear();
        await clearBlocked;
      }),
      save: vi.fn(async (_attemptId: string) => undefined),
    };
    const assertOperationOwner = vi.fn(() => {
      if (!ownerCurrent) {
        throw new GoGoPassPurchaseError(
          "identity_unavailable",
          "The billing account changed during checkout.",
        );
      }
    });
    const providerPurchase = vi.fn();
    const pending = status({
      purchaseBlockedReason: "purchase_reconciliation_pending",
    });
    const setupResult = setup(pending, status({ isActive: true }));
    setupResult.api.reserveGoGoPassEnrollment.mockImplementationOnce(
      async ({ attemptId }: { attemptId: string }) => ({
        permit: { attemptId, status: "purchase_started" as const },
      }),
    );
    vi.mocked(setupResult.client.purchase).mockImplementationOnce(
      async (_period, _guard, beginPurchase) => {
        await beginPurchase();
        providerPurchase();
      },
    );
    const controller = createGoGoPassPurchaseController({
      api: setupResult.api,
      apiKey: "test_public_key",
      assertOperationOwner,
      client: setupResult.client,
      initialRetryableAttemptId: ATTEMPT_ID,
      retryAttemptPersistence,
    });

    const purchase = controller.purchase("monthly");
    await clearStarted;
    ownerCurrent = false;
    finishClear();

    await expect(purchase).rejects.toMatchObject({
      code: "identity_unavailable",
    });
    expect(providerPurchase).not.toHaveBeenCalled();
  });

  it("crosses the server purchase-start fence before invoking the provider purchase", async () => {
    const { api, client, controller } = setup();
    const providerPurchase = vi.fn();
    vi.mocked(client.purchase).mockImplementationOnce(
      async (_period, _guard, beginPurchase) => {
        await beginPurchase();
        providerPurchase();
      },
    );

    await controller.purchase("monthly");

    expect(api.startGoGoPassEnrollmentPurchase).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
    });
    expect(
      api.startGoGoPassEnrollmentPurchase.mock.invocationCallOrder[0],
    ).toBeLessThan(providerPurchase.mock.invocationCallOrder[0]!);
  });

  it("stops before the server fence and provider purchase when the rendered account changes during offering preparation", async () => {
    let ownerCurrent = true;
    const assertOperationOwner = vi.fn(() => {
      if (!ownerCurrent) {
        throw new GoGoPassPurchaseError(
          "identity_unavailable",
          "The billing account changed during checkout.",
        );
      }
    });
    const { api, client, controller } = setup(
      status(),
      status({ isActive: true, status: "active" }),
      assertOperationOwner,
    );
    const providerPurchase = vi.fn();
    vi.mocked(client.purchase).mockImplementationOnce(
      async (_period, _guard, beginPurchase) => {
        ownerCurrent = false;
        await beginPurchase();
        providerPurchase();
      },
    );

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "identity_unavailable",
    });
    expect(api.startGoGoPassEnrollmentPurchase).not.toHaveBeenCalled();
    expect(providerPurchase).not.toHaveBeenCalled();
    expect(api.releaseGoGoPassEnrollment).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
    });
  });

  it("retains the permit for an ambiguous SDK failure after the purchase fence", async () => {
    const { api, client, controller } = setup();
    vi.mocked(client.purchase).mockImplementationOnce(
      async (_period, _guard, beginPurchase) => {
        await beginPurchase();
        throw new Error("store timeout");
      },
    );

    await expect(controller.purchase("monthly")).rejects.toThrow(
      "store timeout",
    );
    expect(api.reserveGoGoPassEnrollment).toHaveBeenCalledOnce();
    expect(api.releaseGoGoPassEnrollment).not.toHaveBeenCalled();
  });

  it("releases the permit when SDK configuration fails before purchase", async () => {
    const { api, client, controller } = setup();
    vi.mocked(client.configure).mockRejectedValueOnce(
      new Error("configure timeout"),
    );

    await expect(controller.purchase("monthly")).rejects.toThrow(
      "configure timeout",
    );
    expect(api.reserveGoGoPassEnrollment).toHaveBeenCalledOnce();
    expect(api.releaseGoGoPassEnrollment).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
    });
    expect(client.purchase).not.toHaveBeenCalled();
  });

  it("releases the still-reserved permit when package validation fails before the purchase fence", async () => {
    const { api, client, controller } = setup();
    vi.mocked(client.purchase).mockRejectedValueOnce(
      new RevenueCatClientError(
        "package_unavailable",
        "RevenueCat package is unavailable.",
      ),
    );

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "package_unavailable",
    });
    expect(api.releaseGoGoPassEnrollment).toHaveBeenCalledWith({
      attemptId: ATTEMPT_ID,
    });
    expect(api.startGoGoPassEnrollmentPurchase).not.toHaveBeenCalled();
  });

  it("does not claim active when backend reconciliation remains inactive", async () => {
    const { api, controller } = setup(
      status(),
      status({ isActive: false, status: "none" }),
    );

    await expect(controller.purchase("monthly")).rejects.toEqual(
      expect.objectContaining<Partial<GoGoPassPurchaseError>>({
        code: "entitlement_pending",
      }),
    );
    expect(api.releaseGoGoPassEnrollment).not.toHaveBeenCalled();
  });

  it("prevents purchase and restore from overlapping", async () => {
    let finishPurchase!: () => void;
    const purchasePending = new Promise<void>((resolve) => {
      finishPurchase = resolve;
    });
    const { client, controller } = setup();
    vi.mocked(client.purchase).mockReturnValueOnce(purchasePending);

    const purchase = controller.purchase("monthly");
    await vi.waitFor(() => expect(client.purchase).toHaveBeenCalledOnce());
    await expect(controller.restore()).rejects.toMatchObject({
      code: "operation_in_progress",
    });
    expect(client.restore).not.toHaveBeenCalled();

    finishPurchase();
    await expect(purchase).resolves.toMatchObject({ outcome: "active" });
  });

  it("restores an existing native purchase even when pilot enrollment is closed", async () => {
    const closed = status({
      enrollment: {
        enrollmentOpen: false,
        maxMembers: 100,
        reason: "pilot_capacity_reached",
      },
      purchaseBlockedReason: "pilot_capacity_reached",
    });
    const { client, controller } = setup(closed);

    await expect(controller.restore()).resolves.toMatchObject({
      outcome: "active",
    });
    expect(client.restore).toHaveBeenCalledOnce();
  });

  it("retains the retry marker when restore completes without an active entitlement", async () => {
    const pending = status({
      purchaseBlockedReason: "purchase_reconciliation_pending",
    });
    const { api, client } = setup(
      pending,
      status({ isActive: false, status: "none" }),
    );
    const retryAttemptPersistence = {
      clear: vi.fn(async () => undefined),
      save: vi.fn(async (_attemptId: string) => undefined),
    };
    const controller = createGoGoPassPurchaseController({
      api,
      apiKey: "test_public_key",
      assertOperationOwner: vi.fn(),
      client,
      initialRetryableAttemptId: ATTEMPT_ID,
      retryAttemptPersistence,
    });

    await expect(controller.restore()).rejects.toMatchObject({
      code: "entitlement_pending",
    });

    expect(retryAttemptPersistence.clear).not.toHaveBeenCalled();
    expect(controller.hasRetryablePurchase).toBe(true);
  });

  it("fails closed when restore is unavailable on the platform", async () => {
    const { api, client } = setup();
    const controller = createGoGoPassPurchaseController({
      api,
      apiKey: "rcb_web_public",
      assertOperationOwner: vi.fn(),
      client: { ...client, restore: undefined, supportsRestore: false },
    });

    await expect(controller.restore()).rejects.toMatchObject({
      code: "restore_unavailable",
    });
  });
});

describe("createGoGoPassPurchaseController > configureForDisplay", () => {
  it("given a ready billing status > then configures the client and returns the status", async () => {
    const { api, client, controller } = setup();

    const result = await controller.configureForDisplay();

    expect(api.getGoGoPassStatus).toHaveBeenCalledTimes(1);
    expect(client.configure).toHaveBeenCalledWith({
      apiKey: "test_public_key",
      appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    });
    expect(result).toEqual(status());
  });

  it("given billing disabled > then rejects billing_unavailable without configuring", async () => {
    const { client, controller } = setup(status({ enabled: false }));

    await expect(controller.configureForDisplay()).rejects.toMatchObject({
      code: "billing_unavailable",
    });
    expect(client.configure).not.toHaveBeenCalled();
  });

  it("given a missing public key > then rejects sdk_unconfigured", async () => {
    const { api, client } = setup();
    const controller = createGoGoPassPurchaseController({
      api,
      apiKey: null,
      assertOperationOwner: vi.fn(),
      client,
    });

    await expect(controller.configureForDisplay()).rejects.toMatchObject({
      code: "sdk_unconfigured",
    });
    expect(client.configure).not.toHaveBeenCalled();
  });
});

describe("createGoGoPassPurchaseController > manage", () => {
  it("given a presented Customer Center > then reconciles and returns the synced status even when inactive", async () => {
    const cancelled = status({ isActive: false, status: "cancelled" });
    const { api, client, controller } = setup(
      status({ isActive: true, status: "active" }),
      cancelled,
    );
    const present = vi.fn(async () => undefined);

    const result = await controller.manage({ present });

    expect(client.configure).toHaveBeenCalledWith({
      apiKey: "test_public_key",
      appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
    });
    expect(present).toHaveBeenCalledTimes(1);
    expect(api.syncGoGoPassStatus).toHaveBeenCalledTimes(1);
    expect(result).toEqual(cancelled);
  });

  it("given manage in flight > then a purchase rejects operation_in_progress", async () => {
    const { controller } = setup();
    let releasePresent: () => void = () => undefined;
    const present = vi.fn(
      () =>
        new Promise<void>((resolvePresent) => {
          releasePresent = resolvePresent;
        }),
    );

    const managing = controller.manage({ present });
    await vi.waitFor(() => {
      expect(present).toHaveBeenCalledTimes(1);
    });

    await expect(controller.purchase("monthly")).rejects.toMatchObject({
      code: "operation_in_progress",
    });

    releasePresent();
    await managing;
  });

  it("given presentation fails > then the error propagates and no reconcile runs", async () => {
    const failure = new Error("customer center unavailable");
    const { api, controller } = setup();

    await expect(
      controller.manage({
        present: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(api.syncGoGoPassStatus).not.toHaveBeenCalled();
  });

  it("given the account changes before presentation > then rejects identity_unavailable and never presents", async () => {
    const assertOperationOwner = vi.fn(() => {
      throw new GoGoPassPurchaseError(
        "identity_unavailable",
        "The authenticated account changed during the billing operation.",
      );
    });
    const { controller } = setup(status(), undefined, assertOperationOwner);
    const present = vi.fn(async () => undefined);

    await expect(controller.manage({ present })).rejects.toMatchObject({
      code: "identity_unavailable",
    });
    expect(present).not.toHaveBeenCalled();
  });

  it("given configure fails > then the error propagates and never presents", async () => {
    const failure = new Error("configure exploded");
    const { api, client } = setup();
    client.configure = vi.fn(async () => {
      throw failure;
    });
    const controller = createGoGoPassPurchaseController({
      api,
      apiKey: "test_public_key",
      assertOperationOwner: vi.fn(),
      client,
    });
    const present = vi.fn(async () => undefined);

    await expect(controller.manage({ present })).rejects.toBe(failure);
    expect(present).not.toHaveBeenCalled();
  });
});
