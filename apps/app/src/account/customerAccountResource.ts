import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  isPublicAdminConfiguredResource,
  type CustomerAccountResourceId,
} from "@mobile/account/customerAccountResourceIds";
import {
  AUTH_SCOPED_CUSTOMER_ACCOUNT_RESOURCE_IDS,
  resolveCustomerAccountResourceQueryKey,
  resolveCustomerAccountResourceSessionScope,
} from "@mobile/account/customerAccountResourceQueryKey";
import {
  resolveCustomerAccountResourceEndpoint,
  resolveCustomerAccountResourceRequest,
  shouldFetchCustomerAccountResourceFromBackend,
} from "@mobile/account/customerAccountResourceEndpoints";
import { resolveCustomerAccountResourceQueryOptions } from "@mobile/account/customerAccountResourceQueryOptions";

export {
  isPublicAdminConfiguredResource,
  PUBLIC_ADMIN_CONFIGURED_RESOURCE_IDS,
  type CustomerAccountResourceId,
  type PublicAdminConfiguredResourceId,
} from "@mobile/account/customerAccountResourceIds";
export {
  AUTH_SCOPED_CUSTOMER_ACCOUNT_RESOURCE_IDS,
  resolveCustomerAccountResourceQueryKey,
  resolveCustomerAccountResourceSessionScope,
};
export {
  BRAND_CATALOG_PAGE_LIMIT,
  resolveCustomerAccountResourceEndpoint,
  resolveCustomerAccountResourceRequest,
  shouldFetchCustomerAccountResourceFromBackend,
  type CustomerAccountResourceRequest,
} from "@mobile/account/customerAccountResourceEndpoints";
import {
  normalizeCheckMyCashbackResponse,
  normalizeCheckWithdrawResponse,
} from "@mobile/api/walletTypes";
import { isReferralPointList } from "@mobile/api/referralTypes";
import { isUserProfileResponse } from "@mobile/api/profileTypes";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import {
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

export const accountDataSourceEnvName = "EXPO_PUBLIC_ACCOUNT_DATA_SOURCE";

export type CustomerAccountResourceStatus =
  "disabled" | "empty" | "error" | "loading" | "offline" | "ready";

export type CustomerAccountResourceResult<TData> = {
  data: TData | null;
  endpoint: string;
  error: Error | null;
  /** Account identity that the backend response was requested for. */
  requestIdentity?: MobileSessionIdentity;
  retry: () => Promise<void> | void;
  source: AccountDataSource;
  status: CustomerAccountResourceStatus;
};

type CustomerAccountResourceOptions<TFixture> = {
  enabled?: boolean;
  fixtureData: TFixture;
  merchantId?: string;
  resourceId: CustomerAccountResourceId;
};

export function useCustomerAccountResource<TFixture, TBackend = unknown>({
  enabled = true,
  fixtureData,
  merchantId,
  resourceId,
}: CustomerAccountResourceOptions<TFixture>): CustomerAccountResourceResult<
  TFixture | TBackend
> {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const sessionHydrated = useMobileSessionHydrated();
  const catalogCountry = useCatalogCountry();
  const endpoint = resolveCustomerAccountResourceEndpoint({
    merchantId,
    regionCode: catalogCountry,
    resourceId,
  });
  const sessionScope = resolveCustomerAccountResourceSessionScope(
    resourceId,
    session,
  );
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const isAuthScoped = (
    AUTH_SCOPED_CUSTOMER_ACCOUNT_RESOURCE_IDS as readonly string[]
  ).includes(resourceId);
  const shouldFetch = shouldFetchCustomerAccountResourceFromBackend({
    accountDataSource: env.accountDataSource,
    apiUrl: env.apiUrl,
    enabled:
      enabled &&
      sessionHydrated &&
      (!isAuthScoped || (Boolean(requestIdentity) && sessionScope !== "anon")),
    resourceId,
  });
  const query = useQuery<TBackend, Error>({
    enabled: shouldFetch,
    queryFn: async () => {
      // Shared singleton: the session store + client are built once per
      // baseUrl, not per fetch (the client re-reads the session each request,
      // so token freshness is unaffected).
      const client = await getSharedMobileApiClient(env.apiUrl);

      if (!client) {
        throw new ApiError(
          "No mobile session store is available.",
          0,
          "SESSION_STORE_UNAVAILABLE",
        );
      }

      const request = resolveCustomerAccountResourceRequest({
        merchantId,
        regionCode: catalogCountry,
        resourceId,
      });
      const requestOptions =
        isAuthScoped && requestIdentity
          ? { expectedSessionIdentity: requestIdentity }
          : undefined;
      return request.method === "POST"
        ? client.post<TBackend>(
            request.path,
            request.body,
            undefined,
            requestOptions,
          )
        : client.get<TBackend>(request.path, requestOptions);
    },
    queryKey: resolveCustomerAccountResourceQueryKey({
      apiUrl: env.apiUrl,
      endpoint,
      regionCode: catalogCountry,
      resourceId,
      sessionScope,
    }),
    ...resolveCustomerAccountResourceQueryOptions(resourceId),
    retry: false,
  });

  const retry = async () => {
    if (shouldFetch) {
      await query.refetch();
    }
  };

  const fixturesHybridFetch =
    env.accountDataSource === "fixtures" &&
    isPublicAdminConfiguredResource(resourceId);

  if (!enabled) {
    return {
      data: fixtureData,
      endpoint,
      error: null,
      retry,
      source: env.accountDataSource,
      status: "ready",
    };
  }

  if (env.accountDataSource === "disabled") {
    return {
      data: null,
      endpoint,
      error: null,
      retry,
      source: env.accountDataSource,
      status: "disabled",
    };
  }

  if (
    isAuthScoped &&
    env.accountDataSource === "backend" &&
    (!requestIdentity || sessionScope === "anon")
  ) {
    return {
      data: null,
      endpoint,
      error: null,
      retry,
      source: env.accountDataSource,
      status: "loading",
    };
  }

  if (!sessionHydrated) {
    return {
      data: null,
      endpoint,
      error: null,
      retry,
      source: env.accountDataSource,
      status: "loading",
    };
  }

  if (!shouldFetch) {
    return {
      data: fixtureData,
      endpoint,
      error: null,
      retry,
      source: env.accountDataSource,
      status: "ready",
    };
  }

  if (query.isPending) {
    if (fixturesHybridFetch) {
      return {
        data: fixtureData,
        endpoint,
        error: null,
        retry,
        source: "fixtures",
        status: "ready",
      };
    }

    return {
      data: null,
      endpoint,
      error: null,
      retry,
      source: env.accountDataSource,
      status: "loading",
    };
  }

  if (query.isError) {
    if (fixturesHybridFetch) {
      return {
        data: fixtureData,
        endpoint,
        error: query.error,
        retry,
        source: "fixtures",
        status: "ready",
      };
    }

    return {
      data: null,
      endpoint,
      error: query.error,
      retry,
      source: env.accountDataSource,
      status: isCustomerAccountResourceOffline(query.error)
        ? "offline"
        : "error",
    };
  }

  if (resourceId === "profile") {
    if (!isUserProfileResponse(query.data)) {
      return {
        data: null,
        endpoint,
        error: new ApiError(
          "Unexpected profile response shape.",
          0,
          "PROFILE_RESPONSE_MALFORMED",
        ),
        retry,
        source: "backend",
        status: "error",
      };
    }

    if (
      requestIdentity?.accountId &&
      query.data._id.trim() !== requestIdentity.accountId
    ) {
      return {
        data: null,
        endpoint,
        error: new ApiError(
          "Profile response did not match the active account.",
          0,
          "PROFILE_IDENTITY_MISMATCH",
        ),
        retry,
        source: "backend",
        status: "error",
      };
    }
  }

  // POST /withdraw/check includes a `data: Conversion[]` field. An empty conversion
  // list is a valid zero-balance wallet — do not treat it as an empty resource.
  if (resourceId === "wallet") {
    const walletPayload = normalizeCheckWithdrawResponse(query.data);
    if (walletPayload) {
      return {
        data: walletPayload as TFixture | TBackend,
        endpoint,
        error: null,
        retry,
        source: "backend",
        status: "ready",
      };
    }
    // Money rule (prod-readiness F6 + withdraw false-insufficient P0):
    // POST /withdraw/check (checkWithdraw) ALWAYS returns netAmountTHB +
    // totalPayoutTHB for a real wallet — even a zero-balance one returns both as
    // 0, which normalizes to "ready" above. So a payload that FAILS to normalize
    // is never a legitimate empty wallet; it is an unusable response (a
    // 200-wrapped error envelope like { message: "..." }, schema drift, or an
    // empty/absent body from an auth-refresh or proxy edge). It must NOT fall
    // through to the generic "empty"/"ready" branches: "empty" was being coerced
    // to a fake ฿0 by the withdraw screen, which then blocked funded members with
    // a bogus "Insufficient available balance." Surface it as a blocking,
    // retryable error so the form shows a wallet-load error + retry instead.
    return {
      data: null,
      endpoint,
      error: new ApiError(
        "Unexpected wallet response shape.",
        0,
        "WALLET_RESPONSE_MALFORMED",
      ),
      retry,
      source: "backend",
      status: "error",
    };
  }

  // POST /withdraw/check-my-cashback. Same money rule as `wallet` above: a
  // recognised payload passes through, and anything non-empty that is NOT this
  // endpoint's shape must NOT reach the generic "ready" branch — the profile card
  // would otherwise add an unvalidated figure into "AVAILABLE TO WITHDRAW". An
  // empty payload is a legitimate "no linked accounts" answer and falls through
  // to "empty", which the resolver reads as no MyCashback row.
  if (resourceId === "walletMyCashback") {
    const myCashbackPayload = normalizeCheckMyCashbackResponse(query.data);
    if (myCashbackPayload) {
      return {
        data: myCashbackPayload as TFixture | TBackend,
        endpoint,
        error: null,
        retry,
        source: "backend",
        status: "ready",
      };
    }
    if (!isCustomerAccountResourcePayloadEmpty(query.data)) {
      return {
        data: null,
        endpoint,
        error: new ApiError(
          "Unexpected MyCashback wallet response shape.",
          0,
          "WALLET_MYCASHBACK_RESPONSE_MALFORMED",
        ),
        retry,
        source: "backend",
        status: "error",
      };
    }
  }

  // GET /point/referral-list. Same anti-fixture-as-money rule as `wallet` /
  // `walletMyCashback` (#2348): the API answers a bare Point array. A 200
  // envelope like `{ message }` or `{ data: [...] }` must NOT fall through to
  // generic "ready" — CustomerReferralScreen treats non-list ready data as
  // `liveRows = null` and substitutes four hardcoded Success demo invites.
  // Empty payload = no invites yet → fall through to "empty".
  if (resourceId === "referral") {
    if (isReferralPointList(query.data)) {
      return {
        data: query.data as TFixture | TBackend,
        endpoint,
        error: null,
        requestIdentity: requestIdentity ?? undefined,
        retry,
        source: "backend",
        status: "ready",
      };
    }
    if (!isCustomerAccountResourcePayloadEmpty(query.data)) {
      return {
        data: null,
        endpoint,
        error: new ApiError(
          "Unexpected referral list response shape.",
          0,
          "REFERRAL_LIST_RESPONSE_MALFORMED",
        ),
        retry,
        source: "backend",
        status: "error",
      };
    }
  }

  if (isCustomerAccountResourcePayloadEmpty(query.data)) {
    return {
      data: null,
      endpoint,
      error: null,
      retry,
      source: "backend",
      status: "empty",
    };
  }

  return {
    data: query.data ?? null,
    endpoint,
    error: null,
    requestIdentity: requestIdentity ?? undefined,
    retry,
    source: "backend",
    status: "ready",
  };
}

// Money rule (prod-readiness F6): true when a wallet response came back
// non-empty but is NOT a valid check-withdraw payload — a malformed 200 the
// wallet screen must treat as an error rather than silently rendering the demo
// fixture balances. An empty payload is a legitimate zero-balance wallet.
export function isMalformedWalletPayload(payload: unknown): boolean {
  return (
    normalizeCheckWithdrawResponse(payload) === null &&
    !isCustomerAccountResourcePayloadEmpty(payload)
  );
}

// #2348 — true when a referral-list response came back non-empty but is NOT a
// bare Point array. Same anti-demo-as-money rule as `isMalformedWalletPayload`.
export function isMalformedReferralPayload(payload: unknown): boolean {
  return (
    !isReferralPointList(payload) &&
    !isCustomerAccountResourcePayloadEmpty(payload)
  );
}

export function isCustomerAccountResourcePayloadEmpty(
  payload: unknown,
): boolean {
  if (payload == null) {
    return true;
  }

  if (Array.isArray(payload)) {
    return payload.length === 0;
  }

  if (typeof payload !== "object") {
    return false;
  }

  const record = payload as Record<string, unknown>;

  for (const key of ["data", "items", "results", "rows"]) {
    if (key in record) {
      return isCustomerAccountResourcePayloadEmpty(record[key]);
    }
  }

  return Object.keys(record).length === 0;
}

function isCustomerAccountResourceOffline(error: Error): boolean {
  if (isWebRuntimeOffline()) {
    return true;
  }

  // Status 0 also represents local fail-closed guards such as SESSION_CHANGED
  // and SESSION_STORE_UNAVAILABLE. Those are actionable account errors, not
  // connectivity failures, so only the explicit network code is "offline".
  return error instanceof ApiError && error.code === "NETWORK_ERROR";
}

function isWebRuntimeOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}
