import type {
  GoGoPassEnrollmentPermitRequest,
  GoGoPassEnrollmentPermitReleaseResponse,
  GoGoPassEnrollmentPermitResponse,
  GoGoPassEnrollmentPermitStartResponse,
} from "@mobile/api/billingTypes";
import { ApiError } from "@mobile/api/client";
import { randomUUID as createNativeUuid } from "expo-crypto";
import type { GoGoPassSubscriptionStatus } from "./api";
import {
  RevenueCatPurchaseCancelledError,
  type GoGoPassBillingPeriod,
  type RevenueCatPlatformClient,
} from "./revenuecatClient.types";

export type GoGoPassPurchaseErrorCode =
  | "billing_unavailable"
  | "entitlement_pending"
  | "identity_unavailable"
  | "operation_in_progress"
  | "pilot_closed"
  | "restore_unavailable"
  | "sdk_unconfigured";

export class GoGoPassPurchaseError extends Error {
  constructor(
    public readonly code: GoGoPassPurchaseErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "GoGoPassPurchaseError";
  }
}

type CustomerEntitlementApi = {
  getGoGoPassStatus(): Promise<GoGoPassSubscriptionStatus>;
  releaseGoGoPassEnrollment(
    request: GoGoPassEnrollmentPermitRequest,
  ): Promise<GoGoPassEnrollmentPermitReleaseResponse>;
  reserveGoGoPassEnrollment(
    request: GoGoPassEnrollmentPermitRequest,
  ): Promise<GoGoPassEnrollmentPermitResponse>;
  startGoGoPassEnrollmentPurchase(
    request: GoGoPassEnrollmentPermitRequest,
  ): Promise<GoGoPassEnrollmentPermitStartResponse>;
  syncGoGoPassStatus(): Promise<GoGoPassSubscriptionStatus>;
};

type PurchaseResult = {
  outcome: "active" | "already_active" | "cancelled";
  status: GoGoPassSubscriptionStatus;
};

export type GoGoPassRetryAttemptPersistence = {
  clear(): Promise<void>;
  save(attemptId: string): Promise<void>;
};

const GOGOPASS_PURCHASE_TERMS = {
  annual: { expectedCurrencyCode: "THB", expectedPrice: 490 },
  monthly: { expectedCurrencyCode: "THB", expectedPrice: 49 },
} as const;

export function createGoGoPassPurchaseAttemptId(): string {
  try {
    return createNativeUuid();
  } catch (error) {
    throw new GoGoPassPurchaseError(
      "billing_unavailable",
      "Secure purchase attempt identity is unavailable on this device.",
      { cause: error },
    );
  }
}

export function createGoGoPassPurchaseController({
  api,
  apiKey,
  assertOperationOwner,
  client,
  createAttemptId = createGoGoPassPurchaseAttemptId,
  initialRetryableAttemptId = null,
  retryAttemptPersistence,
}: {
  api: CustomerEntitlementApi;
  apiKey: string | null;
  assertOperationOwner: () => void;
  client: RevenueCatPlatformClient;
  createAttemptId?: () => string;
  initialRetryableAttemptId?: string | null;
  retryAttemptPersistence?: GoGoPassRetryAttemptPersistence;
}) {
  let operation: Promise<unknown> | null = null;
  let retryableAttemptId: string | null = initialRetryableAttemptId;
  let retryAttemptPersisted = Boolean(
    initialRetryableAttemptId && retryAttemptPersistence,
  );

  const clearRetryableAttempt = async (strict: boolean): Promise<void> => {
    if (!retryableAttemptId) return;
    if (retryAttemptPersistence && retryAttemptPersisted) {
      try {
        await retryAttemptPersistence.clear();
        retryAttemptPersisted = false;
      } catch (error) {
        if (strict) {
          throw new GoGoPassPurchaseError(
            "billing_unavailable",
            "The cancelled GoGoPass retry marker could not be cleared safely.",
            { cause: error },
          );
        }
      }
    }
    retryableAttemptId = null;
  };

  const rememberRetryableAttempt = async (attemptId: string): Promise<void> => {
    retryableAttemptId = attemptId;
    retryAttemptPersisted = false;
    if (!retryAttemptPersistence) return;
    try {
      await retryAttemptPersistence.save(attemptId);
      retryAttemptPersisted = true;
    } catch {
      // Persistence is a recovery aid only. The current account-bound
      // controller can still retry safely for the remainder of this mount.
    }
  };

  const runOperation = <T,>(work: () => Promise<T>): Promise<T> => {
    if (operation) {
      return Promise.reject(
        new GoGoPassPurchaseError(
          "operation_in_progress",
          "Another GoGoPass billing operation is already in progress.",
        ),
      );
    }
    const pending = work().finally(() => {
      if (operation === pending) operation = null;
    });
    operation = pending;
    return pending;
  };

  const requireBillingConfigurationFor = (
    current: GoGoPassSubscriptionStatus,
  ) => {
    if (!current.enabled) {
      throw new GoGoPassPurchaseError(
        "billing_unavailable",
        "GoGoPass billing is unavailable in this environment.",
      );
    }
    if (!current.appUserId?.trim()) {
      throw new GoGoPassPurchaseError(
        "identity_unavailable",
        "GoGoPass billing identity is unavailable.",
      );
    }
    const configuredApiKey = apiKey;
    if (!configuredApiKey) {
      throw new GoGoPassPurchaseError(
        "sdk_unconfigured",
        "RevenueCat public SDK key is unavailable for this platform.",
      );
    }
    return { apiKey: configuredApiKey, appUserId: current.appUserId, current };
  };

  const requireBillingConfiguration = async () =>
    requireBillingConfigurationFor(await api.getGoGoPassStatus());

  const requirePurchaseReadiness = (
    current: GoGoPassSubscriptionStatus,
    hasOwnedRetry = false,
  ): void => {
    if (current.purchaseBlockedReason) {
      if (
        hasOwnedRetry &&
        current.purchaseBlockedReason === "purchase_reconciliation_pending"
      ) {
        return;
      }
      throw new GoGoPassPurchaseError(
        current.purchaseBlockedReason === "pilot_capacity_reached"
          ? "pilot_closed"
          : current.purchaseBlockedReason === "purchase_reconciliation_pending"
            ? "operation_in_progress"
            : "billing_unavailable",
        "GoGoPass purchase is blocked by the server readiness check.",
      );
    }
    if (current.enrollment?.enrollmentOpen === false) {
      throw new GoGoPassPurchaseError(
        "pilot_closed",
        "GoGoPass pilot enrollment is currently full.",
      );
    }
  };

  const requireActiveReconciliation =
    async (): Promise<GoGoPassSubscriptionStatus> => {
      try {
        const synced = await api.syncGoGoPassStatus();
        if (synced.enabled && synced.isActive) return synced;
        throw new GoGoPassPurchaseError(
          "entitlement_pending",
          "Purchase completed, but GoGoPass entitlement confirmation is still pending.",
        );
      } catch (error) {
        if (error instanceof GoGoPassPurchaseError) throw error;
        throw new GoGoPassPurchaseError(
          "entitlement_pending",
          "Purchase completed, but GoGoPass entitlement confirmation is still pending.",
          { cause: error },
        );
      }
    };

  return {
    get hasRetryablePurchase() {
      return retryableAttemptId !== null;
    },

    get supportsRestore() {
      return client.supportsRestore;
    },

    getStatus() {
      return api.getGoGoPassStatus();
    },

    reconcileStatus() {
      return api.syncGoGoPassStatus();
    },

    /**
     * Readies the store SDK for display-only surfaces (the embedded paywall
     * reads the current offering from the configured SDK singleton). Purchases
     * still only happen through purchase(), never through this path.
     */
    async configureForDisplay(): Promise<GoGoPassSubscriptionStatus> {
      const configuration = await requireBillingConfiguration();
      await client.configure({
        apiKey: configuration.apiKey,
        appUserId: configuration.appUserId,
      });
      return configuration.current;
    },

    /**
     * Presents a subscription-management surface (the Customer Center) and
     * reconciles afterwards. The synced status is returned as-is: management
     * may legitimately end with an inactive membership (cancellation).
     */
    manage({
      present,
    }: {
      present: () => Promise<void>;
    }): Promise<GoGoPassSubscriptionStatus> {
      return runOperation(async () => {
        const { apiKey: configuredApiKey, appUserId } =
          await requireBillingConfiguration();
        assertOperationOwner();
        await client.configure({ apiKey: configuredApiKey, appUserId });
        assertOperationOwner();
        await present();
        return api.syncGoGoPassStatus();
      });
    },

    purchase(period: GoGoPassBillingPeriod): Promise<PurchaseResult> {
      return runOperation(async () => {
        let configuration = await requireBillingConfiguration();
        let { current } = configuration;
        if (current.isActive) {
          await clearRetryableAttempt(false);
          return { outcome: "already_active", status: current };
        }
        requirePurchaseReadiness(current, retryableAttemptId !== null);
        const attemptId = retryableAttemptId ?? createAttemptId();
        await rememberRetryableAttempt(attemptId);
        const releaseReservedPermit = async (): Promise<boolean> => {
          try {
            const result = await api.releaseGoGoPassEnrollment({ attemptId });
            if (result.released) await clearRetryableAttempt(false);
            return result.released;
          } catch {
            // Release is best-effort UX cleanup. A reserved permit is still
            // bounded by the server TTL, and preserving the original billing
            // error is more useful than replacing it with a cleanup failure.
            return false;
          }
        };
        let permit: GoGoPassEnrollmentPermitResponse;
        try {
          permit = await api.reserveGoGoPassEnrollment({ attemptId });
        } catch (error) {
          if (
            error instanceof ApiError &&
            error.status === 409 &&
            error.code === "GOGOPASS_PERMIT_CONFLICT"
          ) {
            await clearRetryableAttempt(false);
            throw new GoGoPassPurchaseError(
              "operation_in_progress",
              "Another GoGoPass purchase attempt already owns this enrollment permit.",
              { cause: error },
            );
          }
          if (
            error instanceof ApiError &&
            error.status === 409 &&
            error.code === "GOGOPASS_PILOT_FULL"
          ) {
            await clearRetryableAttempt(false);
            throw new GoGoPassPurchaseError(
              "pilot_closed",
              "GoGoPass pilot enrollment is currently full.",
              { cause: error },
            );
          }
          throw error;
        }
        if (
          (permit?.permit?.status !== "reserved" &&
            permit?.permit?.status !== "purchase_started" &&
            permit?.permit?.status !== "activated") ||
          ((permit.permit.status === "reserved" ||
            permit.permit.status === "purchase_started") &&
            permit.permit.attemptId !== attemptId)
        ) {
          throw new GoGoPassPurchaseError(
            "billing_unavailable",
            "GoGoPass enrollment permit could not be verified.",
          );
        }
        if (permit.permit.status === "activated") {
          const reconciled = await api.syncGoGoPassStatus();
          if (reconciled.enabled && reconciled.isActive) {
            await clearRetryableAttempt(false);
            return { outcome: "already_active", status: reconciled };
          }
          configuration = requireBillingConfigurationFor(reconciled);
          current = configuration.current;
          requirePurchaseReadiness(current);
        }
        try {
          await client.configure({
            apiKey: configuration.apiKey,
            appUserId: configuration.appUserId,
          });
        } catch (error) {
          // Configuration precedes every store call, so this attempt is known
          // to be uncharged and its capacity lease is safe to release.
          await releaseReservedPermit();
          throw error;
        }
        let purchaseStarted = permit.permit.status !== "reserved";
        try {
          await client.purchase(
            period,
            {
              allowedProductIds: current.allowedProductIds ?? [],
              expectedAppUserId: configuration.appUserId,
              ...GOGOPASS_PURCHASE_TERMS[period],
            },
            async () => {
              assertOperationOwner();
              if (permit.permit.status === "reserved") {
                const started = await api.startGoGoPassEnrollmentPurchase({
                  attemptId,
                });
                if (
                  started.permit.status !== "purchase_started" ||
                  started.permit.attemptId !== attemptId
                ) {
                  throw new GoGoPassPurchaseError(
                    "billing_unavailable",
                    "GoGoPass purchase-start permit could not be verified.",
                  );
                }
                purchaseStarted = true;
              }
              await clearRetryableAttempt(true);
              assertOperationOwner();
            },
          );
        } catch (error) {
          if (!purchaseStarted) {
            await releaseReservedPermit();
          }
          if (error instanceof RevenueCatPurchaseCancelledError) {
            await rememberRetryableAttempt(attemptId);
            return {
              outcome: "cancelled",
              status: {
                ...current,
                purchaseBlockedReason: "purchase_reconciliation_pending",
              },
            };
          }
          throw error;
        }
        const activeStatus = await requireActiveReconciliation();
        await clearRetryableAttempt(false);
        return { outcome: "active", status: activeStatus };
      });
    },

    restore(): Promise<PurchaseResult> {
      return runOperation(async () => {
        if (!client.supportsRestore || !client.restore) {
          throw new GoGoPassPurchaseError(
            "restore_unavailable",
            "Purchase restore is unavailable on this platform.",
          );
        }
        const { apiKey: configuredApiKey, appUserId } =
          await requireBillingConfiguration();
        await client.configure({ apiKey: configuredApiKey, appUserId });
        assertOperationOwner();
        await client.restore();
        const activeStatus = await requireActiveReconciliation();
        await clearRetryableAttempt(false);
        return {
          outcome: "active",
          status: activeStatus,
        };
      });
    },
  };
}
