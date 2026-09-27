import type {
  GoGoPassAdmissionReason,
  GoGoPassEnrollmentPermitRequest,
  GoGoPassEnrollmentPermitReleaseResponse,
  GoGoPassEnrollmentPermitResponse,
  GoGoPassEnrollmentPermitStartResponse,
} from "@mobile/api/billingTypes";
import { ApiError } from "@mobile/api/client";
import { randomUUID as createNativeUuid } from "expo-crypto";
import type { GoGoPassSubscriptionStatus } from "./api";
import {
  resolveGoGoPassPlanChangeScope,
  type GoGoPassClientPlatform,
} from "@gogocash/contracts";
import {
  GOGOPASS_PURCHASE_CURRENCY,
  isSameGoGoPassProduct,
  RevenueCatClientError,
  RevenueCatPaymentPendingError,
  RevenueCatPurchaseCancelledError,
  type GoGoPassBillingPeriod,
  type RevenueCatPlatformClient,
  type RevenueCatReplacementMode,
} from "./revenuecatClient.types";

export type GoGoPassPurchaseErrorCode =
  | "billing_unavailable"
  | "entitlement_pending"
  | "identity_unavailable"
  | "operation_in_progress"
  | "payment_pending"
  | "pilot_closed"
  | "plan_change_elsewhere"
  | "plan_change_unavailable"
  | "plan_unchanged"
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

export type GoGoPassPlanChangeDirection = "downgrade" | "upgrade";

export type GoGoPassPlanChangeResult = {
  readonly direction: GoGoPassPlanChangeDirection;
  readonly outcome: "cancelled" | "changed" | "confirming" | "scheduled";
  readonly status: GoGoPassSubscriptionStatus;
};

export type GoGoPassPlanChangeRequest = {
  readonly direction: GoGoPassPlanChangeDirection;
  readonly fromProductId: string;
  readonly replacementMode: RevenueCatReplacementMode;
};

export function resolveGoGoPassClientPlatform(
  os: string,
): GoGoPassClientPlatform {
  return os === "ios" || os === "android" ? os : "web";
}

/**
 * Why the server does not admit a purchase right now, or null when it does.
 * `admissionReason` is the real reason (the tolerant parser turns an unknown
 * future code into `unavailable`); the frozen `purchaseBlockedReason` is its
 * legacy projection, which an older server sends alone. Either one blocks:
 * a server that stops sending the legacy field must not open checkout.
 */
export function resolveGoGoPassPurchaseBlock(
  status: Pick<
    GoGoPassSubscriptionStatus,
    "admissionReason" | "purchaseBlockedReason"
  >,
): GoGoPassAdmissionReason | null {
  return status.admissionReason ?? status.purchaseBlockedReason ?? null;
}

/**
 * Owner decision 6: annual ranks above monthly. Moving up takes effect now
 * with the unused time credited; moving down waits for the renewal. The App
 * Store derives the same from the group ranking; Google Play needs the mode.
 */
const PLAN_CHANGE_REPLACEMENT_MODE: Record<
  GoGoPassPlanChangeDirection,
  RevenueCatReplacementMode
> = {
  downgrade: "DEFERRED",
  upgrade: "WITH_TIME_PRORATION",
};

/**
 * Whether this client may switch the member's period in its own store sheet,
 * decided from the server status only (brief section 5.6). The server's
 * `planChange.allowed` already folds in billing issues and a change that is
 * already pending; the store that sold the subscription decides where the
 * change happens. Anything unknown refuses.
 */
export function resolveGoGoPassPlanChangeRequest({
  platform,
  status,
  target,
}: {
  platform: GoGoPassClientPlatform;
  status: GoGoPassSubscriptionStatus;
  target: GoGoPassBillingPeriod;
}): GoGoPassPlanChangeRequest {
  if (status.isActive !== true) {
    throw new GoGoPassPurchaseError(
      "plan_change_unavailable",
      "Only an active GoGoPass subscription can change plan.",
    );
  }
  const scope = resolveGoGoPassPlanChangeScope(status.store, platform);
  if (scope === "other_store" || scope === "web") {
    throw new GoGoPassPurchaseError(
      "plan_change_elsewhere",
      "This GoGoPass subscription changes plan where it was bought.",
    );
  }
  const fromProductId = status.productId?.trim() ?? "";
  if (
    scope !== "this_store" ||
    status.planChange?.allowed !== true ||
    !fromProductId
  ) {
    throw new GoGoPassPurchaseError(
      "plan_change_unavailable",
      "The server does not allow a GoGoPass plan change right now.",
    );
  }
  const direction: GoGoPassPlanChangeDirection =
    target === "annual" ? "upgrade" : "downgrade";
  return {
    direction,
    fromProductId,
    replacementMode: PLAN_CHANGE_REPLACEMENT_MODE[direction],
  };
}

function resolvePlanChangeOutcome(
  request: GoGoPassPlanChangeRequest,
  synced: GoGoPassSubscriptionStatus,
): GoGoPassPlanChangeResult["outcome"] {
  if (!synced.enabled || synced.isActive !== true) return "confirming";
  // A downgrade is deferred by the store: the current plan runs to renewal.
  if (request.direction === "downgrade") return "scheduled";
  return synced.productId &&
    !isSameGoGoPassProduct(synced.productId, request.fromProductId)
    ? "changed"
    : "confirming";
}

export type GoGoPassRetryAttemptPersistence = {
  clear(): Promise<void>;
  save(attemptId: string): Promise<void>;
};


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
  planChange,
  retryAttemptPersistence,
}: {
  api: CustomerEntitlementApi;
  apiKey: string | null;
  assertOperationOwner: () => void;
  client: RevenueCatPlatformClient;
  createAttemptId?: () => string;
  initialRetryableAttemptId?: string | null;
  /**
   * In-app plan change (slice B3). Absent means off: `changePlan` refuses.
   * `enabled` is the fail-closed EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE flag.
   */
  planChange?: { enabled: boolean; platform: GoGoPassClientPlatform };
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
    const blocked = resolveGoGoPassPurchaseBlock(current);
    if (blocked) {
      if (hasOwnedRetry && blocked === "purchase_reconciliation_pending") {
        return;
      }
      throw new GoGoPassPurchaseError(
        blocked === "pilot_capacity_reached"
          ? "pilot_closed"
          : blocked === "purchase_reconciliation_pending"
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
              expectedCurrencyCode: GOGOPASS_PURCHASE_CURRENCY,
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
          if (error instanceof RevenueCatPaymentPendingError) {
            // Play took the order and waits for the money. The started permit
            // stays with the server; the webhook activates when it clears.
            throw new GoGoPassPurchaseError(
              "payment_pending",
              "The GoGoPass purchase is waiting for the payment to clear.",
              { cause: error },
            );
          }
          if (
            error instanceof ApiError &&
            error.status === 409 &&
            error.code === "GOGOPASS_ALREADY_ACTIVE"
          ) {
            // The server's last fence before the sheet: an entitlement was
            // recorded since the reservation (another device, another store,
            // the web). No sheet opened, so nothing was charged here; the
            // member is simply already subscribed.
            const activeStatus = await requireActiveReconciliation();
            await clearRetryableAttempt(false);
            return { outcome: "already_active", status: activeStatus };
          }
          throw error;
        }
        const activeStatus = await requireActiveReconciliation();
        await clearRetryableAttempt(false);
        return { outcome: "active", status: activeStatus };
      });
    },

    /**
     * Switches an active member between monthly and yearly in the store that
     * sold the subscription (brief section 6). Not an enrollment: no pilot
     * permit is taken, and the store sheet runs with the product-change fence
     * so it can never become a second, parallel subscription. The server
     * re-projects the new product from RevenueCat (PRODUCT_CHANGE).
     */
    changePlan(
      target: GoGoPassBillingPeriod,
    ): Promise<GoGoPassPlanChangeResult> {
      return runOperation(async () => {
        if (!planChange?.enabled || !client.supportsPlanChange) {
          throw new GoGoPassPurchaseError(
            "plan_change_unavailable",
            "In-app GoGoPass plan change is off on this build or platform.",
          );
        }
        const configuration = await requireBillingConfiguration();
        const { current } = configuration;
        const request = resolveGoGoPassPlanChangeRequest({
          platform: planChange.platform,
          status: current,
          target,
        });
        assertOperationOwner();
        await client.configure({
          apiKey: configuration.apiKey,
          appUserId: configuration.appUserId,
        });
        assertOperationOwner();
        try {
          await client.purchase(
            target,
            {
              allowedProductIds: current.allowedProductIds ?? [],
              expectedAppUserId: configuration.appUserId,
              expectedCurrencyCode: GOGOPASS_PURCHASE_CURRENCY,
            },
            async () => {
              assertOperationOwner();
            },
            {
              fromProductId: request.fromProductId,
              replacementMode: request.replacementMode,
            },
          );
        } catch (error) {
          if (error instanceof RevenueCatPurchaseCancelledError) {
            return {
              direction: request.direction,
              outcome: "cancelled",
              status: current,
            };
          }
          if (error instanceof RevenueCatPaymentPendingError) {
            throw new GoGoPassPurchaseError(
              "payment_pending",
              "The GoGoPass plan change is waiting for the payment to clear.",
              { cause: error },
            );
          }
          if (
            error instanceof RevenueCatClientError &&
            error.code === "plan_unchanged"
          ) {
            throw new GoGoPassPurchaseError(
              "plan_unchanged",
              "The GoGoPass subscription is already on the selected plan.",
              { cause: error },
            );
          }
          throw error;
        }
        let synced: GoGoPassSubscriptionStatus;
        try {
          synced = await api.syncGoGoPassStatus();
        } catch {
          // The store accepted the change; the server has not confirmed it
          // yet. The hourly refresh and the webhook finish the projection.
          return {
            direction: request.direction,
            outcome: "confirming",
            status: current,
          };
        }
        return {
          direction: request.direction,
          outcome: resolvePlanChangeOutcome(request, synced),
          status: synced,
        };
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
