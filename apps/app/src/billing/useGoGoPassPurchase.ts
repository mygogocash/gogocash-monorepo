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
  trackGoGoPassManageOpened,
  trackGoGoPassPlanChangeResult,
  trackGoGoPassPurchaseResult,
  trackGoGoPassRestoreResult,
} from "./gogopassTelemetry";
import { isGoGoPassPlanChangeEnabled } from "./gogopassPlanChangeFlag";
import {
  createGoGoPassPurchaseController,
  GoGoPassPurchaseError,
  resolveGoGoPassClientPlatform,
  resolveGoGoPassPurchaseBlock,
  type GoGoPassPurchaseErrorCode,
} from "./revenuecatPurchase";

export type GoGoPassPurchasePhase =
  | "changing_plan"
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

/** `error` means `errorCode` says why; the others are the store's answer. */
export type GoGoPassPlanChangeOutcome =
  | "cancelled"
  | "changed"
  | "confirming"
  | "error"
  | "scheduled";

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

function isOperationPhase(phase: GoGoPassPurchasePhase): boolean {
  return (
    phase === "changing_plan" ||
    phase === "managing" ||
    phase === "purchasing" ||
    phase === "restoring"
  );
}

function resolveUnavailableReason(
  status: GoGoPassSubscriptionStatus | null,
  phase: GoGoPassPurchasePhase,
  apiKey: string | null,
): GoGoPassUnavailableReason | null {
  if (phase === "loading") return "status_loading";
  if (isOperationPhase(phase)) return "operation_in_progress";
  if (phase === "error" || !status) return "status_error";
  if (!status.enabled) return "billing_unavailable";
  if (!status.appUserId?.trim()) return "identity_unavailable";
  if (status.isActive) return "already_active";
  const blocked = resolveGoGoPassPurchaseBlock(status);
  if (blocked) {
    return blocked === "pilot_capacity_reached"
      ? "pilot_closed"
      : blocked === "purchase_reconciliation_pending"
        ? "operation_in_progress"
        : blocked === "purchase_not_open"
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
  /**
   * The billing operation (purchase, restore, plan change, manage) this
   * account has in flight. The controller already refuses a second one; this
   * keeps the refusal from reaching state. Without it a duplicate call (a
   * double tap that lands before the re-render disables the control) bumps
   * the generation, commits "operation_in_progress" over the running
   * operation and makes its real answer, and its analytics, get discarded.
   */
  const inFlightOperation = useRef<{
    readonly identity: MobileSessionIdentity | null;
    readonly key: string;
    readonly promise: Promise<unknown>;
  } | null>(null);
  const operationInFlightForRenderedAccount = useCallback(() => {
    const current = inFlightOperation.current;
    return Boolean(
      current && sameSessionIdentity(current.identity, renderedIdentity.current),
    );
  }, []);
  /**
   * Runs one billing operation per account. The same request again (same
   * operation, same target) joins the one in flight and gets its answer; a
   * different request resolves `busyResult` without touching state. An
   * operation of a previous account never blocks the account now rendered.
   */
  const runExclusive = useCallback(
    <T,>(key: string, busyResult: T, work: () => Promise<T>): Promise<T> => {
      const current = inFlightOperation.current;
      if (
        current &&
        sameSessionIdentity(current.identity, renderedIdentity.current)
      ) {
        return current.key === key
          ? (current.promise as Promise<T>)
          : Promise.resolve(busyResult);
      }
      const promise = work();
      const entry = { identity: renderedIdentity.current, key, promise };
      inFlightOperation.current = entry;
      const release = () => {
        if (inFlightOperation.current === entry) inFlightOperation.current = null;
      };
      promise.then(release, release);
      return promise;
    },
    [],
  );
  const apiKey = useMemo(
    () => getRevenueCatPublicApiKey(Platform.OS, env),
    [env],
  );
  // Build-time values; read once per mount like the API key.
  const planChangeEnabled = useMemo(() => isGoGoPassPlanChangeEnabled(), []);
  const clientPlatform = useMemo(
    () => resolveGoGoPassClientPlatform(Platform.OS),
    [],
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
            planChange: {
              enabled: planChangeEnabled,
              platform: clientPlatform,
            },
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
  }, [apiKey, clientPlatform, env.apiUrl, planChangeEnabled, requestOwnerKey]);

  const status =
    ownedStatus && sameSessionIdentity(ownedStatus.identity, requestIdentity)
      ? ownedStatus.status
      : null;

  const loadStatus = useCallback(
    async (reconcileProvider: boolean) => {
      // A pull-to-refresh or status check while a store operation runs must
      // not pre-empt it: the operation re-reads the status itself, and its
      // answer (an activation the member just paid for) must not be dropped
      // for an older snapshot that would reopen checkout.
      if (operationInFlightForRenderedAccount()) return;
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
          resolveGoGoPassPurchaseBlock(nextStatus) ===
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
    [getController, operationInFlightForRenderedAccount],
  );

  const refresh = useCallback(() => loadStatus(false), [loadStatus]);
  const reconcile = useCallback(() => loadStatus(true), [loadStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const purchaseWithOutcome = useCallback(
    (period: "annual" | "monthly"): Promise<GoGoPassPurchaseOutcome> =>
      runExclusive<GoGoPassPurchaseOutcome>(`purchase:${period}`, "error", async () => {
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
          trackGoGoPassPurchaseResult(result.outcome, null);
          return result.outcome;
        } catch (error) {
          if (!canCommit()) return "error";
          const code = readUiErrorCode(error);
          setErrorCode(code);
          setPhase("error");
          trackGoGoPassPurchaseResult("error", code);
          return "error";
        }
      }),
    [getController, runExclusive],
  );

  const purchase = useCallback(
    async (period: "annual" | "monthly"): Promise<boolean> => {
      const outcome = await purchaseWithOutcome(period);
      return outcome === "active" || outcome === "already_active";
    },
    [purchaseWithOutcome],
  );

  /**
   * Monthly <-> yearly for an active member (slice B3). The controller
   * re-reads the server status first and refuses anything the server, the
   * flag or the store does not allow; a cancelled store sheet is an answer,
   * not an error.
   */
  const changePlanWithOutcome = useCallback(
    (period: "annual" | "monthly"): Promise<GoGoPassPlanChangeOutcome> =>
      runExclusive<GoGoPassPlanChangeOutcome>(`plan_change:${period}`, "error", async () => {
        const operationIdentity = renderedIdentity.current;
        const generation = ++stateOperationGeneration.current;
        const canCommit = () =>
          stateOperationGeneration.current === generation &&
          sameSessionIdentity(renderedIdentity.current, operationIdentity);
        setPhase("changing_plan");
        setErrorCode(null);
        try {
          const controller = await getController();
          const result = await controller.changePlan(period);
          if (!canCommit() || !operationIdentity) return "error";
          setOwnedStatus({ identity: operationIdentity, status: result.status });
          setPhase("ready");
          trackGoGoPassPlanChangeResult({ code: null, outcome: result.outcome, to: period });
          return result.outcome;
        } catch (error) {
          if (!canCommit()) return "error";
          const code = readUiErrorCode(error);
          setErrorCode(code);
          setPhase("error");
          trackGoGoPassPlanChangeResult({ code, outcome: "error", to: period });
          return "error";
        }
      }),
    [getController, runExclusive],
  );

  const restore = useCallback(
    (): Promise<boolean> =>
      runExclusive("restore", false, async () => {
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
          trackGoGoPassRestoreResult(true, null);
          return true;
        } catch (error) {
          if (!canCommit()) return false;
          const code = readUiErrorCode(error);
          setErrorCode(code);
          setPhase("error");
          trackGoGoPassRestoreResult(false, code);
          return false;
        }
      }),
    [getController, runExclusive],
  );

  const manageSubscription = useCallback(
    (): Promise<boolean> =>
      runExclusive("manage", false, async () => {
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
          // The web manage page is opened by the screen, which reports it there.
          trackGoGoPassManageOpened(nextStatus.store);
          return true;
        } catch (error) {
          if (!canCommit()) return false;
          setErrorCode(readUiErrorCode(error));
          setPhase("error");
          return false;
        }
      }),
    [getController, runExclusive],
  );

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
    status &&
    resolveGoGoPassPurchaseBlock(status) === "purchase_reconciliation_pending",
  );
  const operationBusy = isOperationPhase(phase);
  // Capability only (store client, key, server identity). Not cleared while
  // busy, so a Restore control stays mounted, disabled, through its own
  // restore and any other operation; `supportsRestore` is "can restore now".
  const restoreCapable = Boolean(
    revenueCatPlatformClient.supportsRestore &&
    apiKey &&
    status?.enabled &&
    status.appUserId?.trim(),
  );
  const supportsRestore = restoreCapable && !operationBusy;
  const supportsManageSubscription = Boolean(
    revenueCatCustomerCenterClient.supportsCustomerCenter &&
    !operationBusy &&
    apiKey &&
    status?.enabled &&
    status.appUserId?.trim(),
  );
  // Capability only: whether this build and store client can switch periods
  // in-app. Whether THIS member may is the server's `planChange` (see
  // resolveGoGoPassPlanChangeRequest). Not cleared while busy, so the manage
  // view does not reshuffle under an open store sheet; callers disable on
  // `phase` instead.
  const supportsPlanChange = Boolean(
    planChangeEnabled &&
    revenueCatPlatformClient.supportsPlanChange === true &&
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
    changePlanWithOutcome,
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
    restoreCapable,
    status,
    supportsManageSubscription,
    supportsPlanChange,
    supportsRestore,
    unavailableReason,
  };
}
