import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import {
  createCustomerBillingApi,
  type GoGoPassSubscriptionStatus,
} from "./api";
import { getRevenueCatPublicApiKey } from "./revenuecatConfig";
import { revenueCatPlatformClient } from "./revenuecatClient";
import { RevenueCatClientError } from "./revenuecatClient.types";
import { revenueCatCustomerCenterClient } from "./revenuecatCustomerCenter";
import { RevenueCatCustomerCenterError } from "./revenuecatCustomerCenter.types";
import { createGoGoPassPurchaseRetryStore } from "./gogopassPurchaseRetryStorage";
import {
  createGoGoPassPurchaseController,
  GoGoPassPurchaseError,
  type GoGoPassPurchaseErrorCode,
} from "./revenuecatPurchase";

export type GoGoPassPurchasePhase =
  | "error"
  | "loading"
  | "managing"
  | "purchasing"
  | "ready"
  | "restoring";

export type GoGoPassPurchaseOutcome =
  | "active"
  | "already_active"
  | "cancelled"
  | "error";

export type GoGoPassUnavailableReason =
  | "already_active"
  | "billing_unavailable"
  | "identity_unavailable"
  | "launch_scheduled"
  | "operation_in_progress"
  | "pilot_closed"
  | "sdk_unconfigured"
  | "status_error"
  | "status_loading";

export type GoGoPassUiErrorCode =
  | GoGoPassPurchaseErrorCode
  | "management_unavailable"
  | "package_mismatch"
  | "package_unavailable"
  | "purchase_cancelled"
  | "purchase_failed"
  | "status_error";

type GoGoPassController = ReturnType<typeof createGoGoPassPurchaseController>;

function sameSessionIdentity(
  left: MobileSessionIdentity | null,
  right: MobileSessionIdentity | null,
): boolean {
  if (!left || !right) return left === right;
  if (left.accountId || right.accountId) {
    return Boolean(
      left.accountId && right.accountId && left.accountId === right.accountId,
    );
  }
  return left.accessToken === right.accessToken;
}

function readUiErrorCode(error: unknown): GoGoPassUiErrorCode {
  if (error instanceof GoGoPassPurchaseError) return error.code;
  if (error instanceof RevenueCatCustomerCenterError) {
    return "management_unavailable";
  }
  if (
    error instanceof RevenueCatClientError &&
    (error.code === "package_mismatch" || error.code === "package_unavailable")
  ) {
    return error.code;
  }
  return "purchase_failed";
}

function resolveUnavailableReason(
  status: GoGoPassSubscriptionStatus | null,
  phase: GoGoPassPurchasePhase,
  apiKey: string | null,
): GoGoPassUnavailableReason | null {
  if (phase === "loading") return "status_loading";
  if (phase === "managing" || phase === "purchasing" || phase === "restoring") {
    return "operation_in_progress";
  }
  if (phase === "error" || !status) return "status_error";
  if (!status.enabled) return "billing_unavailable";
  if (!status.appUserId?.trim()) return "identity_unavailable";
  if (status.isActive) return "already_active";
  if (status.purchaseBlockedReason) {
    return status.purchaseBlockedReason === "pilot_capacity_reached"
      ? "pilot_closed"
      : status.purchaseBlockedReason === "purchase_reconciliation_pending"
        ? "operation_in_progress"
        : status.purchaseBlockedReason === "purchase_not_open"
          ? "launch_scheduled"
          : "billing_unavailable";
  }
  if (status.enrollment?.enrollmentOpen === false) return "pilot_closed";
  if (!apiKey) return "sdk_unconfigured";
  return null;
}

export function useGoGoPassPurchase() {
  const session = useMobileSessionSnapshot();
  const env = useMemo(() => getMobileEnv(), []);
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const requestOwnerKey = requestIdentity?.accountId
    ? `account:${requestIdentity.accountId}`
    : requestIdentity
      ? `token:${requestIdentity.accessToken}`
      : "anonymous";
  const renderedIdentity = useRef<MobileSessionIdentity | null>(
    requestIdentity,
  );
  renderedIdentity.current = requestIdentity;
  const stateOperationGeneration = useRef(0);
  const apiKey = useMemo(
    () => getRevenueCatPublicApiKey(Platform.OS, env),
    [env],
  );
  const controllerPromise = useRef<{
    identity: MobileSessionIdentity;
    promise: Promise<GoGoPassController>;
  } | null>(null);
  const [ownedStatus, setOwnedStatus] = useState<{
    identity: MobileSessionIdentity;
    status: GoGoPassSubscriptionStatus;
  } | null>(null);
  const [phase, setPhase] = useState<GoGoPassPurchasePhase>("loading");
  const [errorCode, setErrorCode] = useState<GoGoPassUiErrorCode | null>(null);
  const [cancelledRetryOwner, setCancelledRetryOwner] =
    useState<MobileSessionIdentity | null>(null);
  const [paywallReadyOwner, setPaywallReadyOwner] =
    useState<MobileSessionIdentity | null>(null);

  const getController = useCallback(() => {
    const currentIdentity = renderedIdentity.current;
    if (!currentIdentity) {
      throw new GoGoPassPurchaseError(
        "identity_unavailable",
        "Authenticated billing identity is unavailable.",
      );
    }
    if (
      !controllerPromise.current ||
      !sameSessionIdentity(controllerPromise.current.identity, currentIdentity)
    ) {
      controllerPromise.current = {
        identity: currentIdentity,
        promise: (async () => {
          const client = await getSharedMobileApiClient(env.apiUrl);
          if (!client) {
            throw new GoGoPassPurchaseError(
              "billing_unavailable",
              "Authenticated billing client is unavailable.",
            );
          }
          const retryStore = createGoGoPassPurchaseRetryStore(
            currentIdentity.accountId,
          );
          const initialRetryableAttemptId = (await retryStore?.read()) ?? null;
          return createGoGoPassPurchaseController({
            api: createCustomerBillingApi(client, currentIdentity),
            apiKey,
            assertOperationOwner: () => {
              if (
                !sameSessionIdentity(renderedIdentity.current, currentIdentity)
              ) {
                throw new GoGoPassPurchaseError(
                  "identity_unavailable",
                  "The authenticated account changed during the billing operation.",
                );
              }
            },
            client: revenueCatPlatformClient,
            initialRetryableAttemptId,
            ...(retryStore
              ? {
                  retryAttemptPersistence: {
                    clear: retryStore.clear,
                    save: retryStore.save,
                  },
                }
              : {}),
          });
        })(),
      };
    }
    return controllerPromise.current.promise;
  }, [apiKey, env.apiUrl, requestOwnerKey]);

  const status =
    ownedStatus && sameSessionIdentity(ownedStatus.identity, requestIdentity)
      ? ownedStatus.status
      : null;

  const loadStatus = useCallback(
    async (reconcileProvider: boolean) => {
      const operationIdentity = renderedIdentity.current;
      const generation = ++stateOperationGeneration.current;
      const canCommit = () =>
        stateOperationGeneration.current === generation &&
        sameSessionIdentity(renderedIdentity.current, operationIdentity);
      setPhase("loading");
      setErrorCode(null);
      try {
        const controller = await getController();
        const nextStatus = reconcileProvider
          ? await controller.reconcileStatus()
          : await controller.getStatus();
        if (!canCommit() || !operationIdentity) return;
        setOwnedStatus({ identity: operationIdentity, status: nextStatus });
        setCancelledRetryOwner(
          nextStatus.purchaseBlockedReason ===
            "purchase_reconciliation_pending" && controller.hasRetryablePurchase
            ? operationIdentity
            : null,
        );
        setPhase("ready");
      } catch (error) {
        if (!canCommit()) return;
        setErrorCode(
          error instanceof GoGoPassPurchaseError ? error.code : "status_error",
        );
        setPhase("error");
      }
    },
    [getController],
  );

  const refresh = useCallback(() => loadStatus(false), [loadStatus]);
  const reconcile = useCallback(() => loadStatus(true), [loadStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const purchaseWithOutcome = useCallback(
    async (period: "annual" | "monthly"): Promise<GoGoPassPurchaseOutcome> => {
      const operationIdentity = renderedIdentity.current;
      const generation = ++stateOperationGeneration.current;
      const canCommit = () =>
        stateOperationGeneration.current === generation &&
        sameSessionIdentity(renderedIdentity.current, operationIdentity);
      setPhase("purchasing");
      setErrorCode(null);
      setCancelledRetryOwner(null);
      try {
        const controller = await getController();
        const result = await controller.purchase(period);
        if (!canCommit() || !operationIdentity) return "error";
        setOwnedStatus({ identity: operationIdentity, status: result.status });
        if (result.outcome === "cancelled") {
          setCancelledRetryOwner(operationIdentity);
          setErrorCode("purchase_cancelled");
        } else {
          setCancelledRetryOwner(null);
        }
        setPhase("ready");
        return result.outcome;
      } catch (error) {
        if (!canCommit()) return "error";
        setErrorCode(readUiErrorCode(error));
        setPhase("error");
        return "error";
      }
    },
    [getController],
  );

  const purchase = useCallback(
    async (period: "annual" | "monthly"): Promise<boolean> => {
      const outcome = await purchaseWithOutcome(period);
      return outcome === "active" || outcome === "already_active";
    },
    [purchaseWithOutcome],
  );

  const restore = useCallback(async (): Promise<boolean> => {
    const operationIdentity = renderedIdentity.current;
    const generation = ++stateOperationGeneration.current;
    const canCommit = () =>
      stateOperationGeneration.current === generation &&
      sameSessionIdentity(renderedIdentity.current, operationIdentity);
    setPhase("restoring");
    setErrorCode(null);
    try {
      const controller = await getController();
      const result = await controller.restore();
      if (!canCommit() || !operationIdentity) return false;
      setOwnedStatus({ identity: operationIdentity, status: result.status });
      setCancelledRetryOwner(null);
      setPhase("ready");
      return true;
    } catch (error) {
      if (!canCommit()) return false;
      setErrorCode(readUiErrorCode(error));
      setPhase("error");
      return false;
    }
  }, [getController]);

  const manageSubscription = useCallback(async (): Promise<boolean> => {
    const operationIdentity = renderedIdentity.current;
    const generation = ++stateOperationGeneration.current;
    const canCommit = () =>
      stateOperationGeneration.current === generation &&
      sameSessionIdentity(renderedIdentity.current, operationIdentity);
    setPhase("managing");
    setErrorCode(null);
    try {
      const controller = await getController();
      const nextStatus = await controller.manage({
        present: () => revenueCatCustomerCenterClient.presentCustomerCenter(),
      });
      if (!canCommit() || !operationIdentity) return false;
      setOwnedStatus({ identity: operationIdentity, status: nextStatus });
      setPhase("ready");
      return true;
    } catch (error) {
      if (!canCommit()) return false;
      setErrorCode(readUiErrorCode(error));
      setPhase("error");
      return false;
    }
  }, [getController]);

  const preparePaywall = useCallback(async (): Promise<boolean> => {
    const operationIdentity = renderedIdentity.current;
    if (!operationIdentity) return false;
    try {
      const controller = await getController();
      await controller.configureForDisplay();
      if (!sameSessionIdentity(renderedIdentity.current, operationIdentity)) {
        return false;
      }
      setPaywallReadyOwner(operationIdentity);
      return true;
    } catch {
      // Display preparation is best-effort: callers fall back to the custom
      // checkout, and the underlying reason already surfaces through status.
      setPaywallReadyOwner(null);
      return false;
    }
  }, [getController]);

  const unavailableReason = resolveUnavailableReason(status, phase, apiKey);
  const cancelledRetryAvailable = Boolean(
    cancelledRetryOwner &&
    requestIdentity &&
    sameSessionIdentity(cancelledRetryOwner, requestIdentity) &&
    status?.purchaseBlockedReason === "purchase_reconciliation_pending",
  );
  const operationBusy =
    phase === "managing" || phase === "purchasing" || phase === "restoring";
  const supportsRestore = Boolean(
    revenueCatPlatformClient.supportsRestore &&
    !operationBusy &&
    apiKey &&
    status?.enabled &&
    status.appUserId?.trim(),
  );
  const supportsManageSubscription = Boolean(
    revenueCatCustomerCenterClient.supportsCustomerCenter &&
    !operationBusy &&
    apiKey &&
    status?.enabled &&
    status.appUserId?.trim(),
  );
  const paywallReady = Boolean(
    paywallReadyOwner &&
    requestIdentity &&
    sameSessionIdentity(paywallReadyOwner, requestIdentity),
  );

  return {
    canPurchase: unavailableReason === null || cancelledRetryAvailable,
    errorCode,
    manageSubscription,
    paywallReady,
    phase,
    preparePaywall,
    purchase,
    purchaseWithOutcome,
    reconcile,
    refresh,
    restore,
    status,
    supportsManageSubscription,
    supportsRestore,
    unavailableReason,
  };
}
