export type CustomerBillingTier = "starter" | "plus" | "pro";
export type CustomerBillingInterval = "month" | "year";
export type CustomerBillingLocale = "en" | "th";

export type CustomerBillingCheckoutRequest = {
  tier: CustomerBillingTier;
  interval: CustomerBillingInterval;
  locale?: CustomerBillingLocale;
};

export type CustomerBillingPortalRequest = {
  locale?: CustomerBillingLocale;
};

export type CustomerBillingRedirectResponse = {
  url: string;
};

import {
  parseGoGoPassValuePreviewResponse,
  type GoGoPassValuePreview,
} from "@gogocash/contracts";

import type {
  CustomerSubscriptionStatusResponse,
  GoGoPassEnrollmentPermitRequest,
  GoGoPassEnrollmentPermitReleaseResponse,
  GoGoPassEnrollmentPermitResponse,
  GoGoPassEnrollmentPermitStartResponse,
  GoGoPassSubscriptionStatusResponse,
} from "@mobile/api/billingTypes";
import { parseGoGoPassSubscriptionStatus } from "@mobile/api/billingTypes";
import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";

export type CustomerSubscriptionStatus = CustomerSubscriptionStatusResponse;
export type GoGoPassSubscriptionStatus = GoGoPassSubscriptionStatusResponse;

export type CustomerBillingBaseClient = {
  get<TResponse = unknown>(
    path: string,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
  post<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

/**
 * Reads a live status with the contract's forward-compatible parser: an
 * admission reason, period type or plan change a newer server adds degrades
 * (fails closed) instead of rejecting the whole status. Identity, allowlist,
 * management URL and dates stay strict, so an unsafe payload still throws.
 */
function readGoGoPassSubscriptionStatus(
  payload: unknown,
): GoGoPassSubscriptionStatus {
  const status = parseGoGoPassSubscriptionStatus(payload);
  if (!status) {
    throw new Error(
      "Customer billing API returned an invalid GoGoPass subscription status.",
    );
  }
  return status;
}

export function createCustomerBillingApi(
  client: CustomerBillingBaseClient,
  expectedSessionIdentity?: MobileSessionIdentity,
) {
  const requestOptions = expectedSessionIdentity
    ? { expectedSessionIdentity }
    : undefined;

  function getGoGoPass<TResponse>(path: string): Promise<TResponse> {
    return requestOptions
      ? client.get<TResponse>(path, requestOptions)
      : client.get<TResponse>(path);
  }

  function postGoGoPass<TResponse>(
    path: string,
    body?: unknown,
  ): Promise<TResponse> {
    return requestOptions
      ? client.post<TResponse>(path, body, undefined, requestOptions)
      : body === undefined
        ? client.post<TResponse>(path)
        : client.post<TResponse>(path, body);
  }

  return {
    createCheckoutSession(request: CustomerBillingCheckoutRequest) {
      return client.post<CustomerBillingRedirectResponse>(
        "/customer-billing/checkout",
        request,
      );
    },
    createBillingPortalSession(request: CustomerBillingPortalRequest = {}) {
      return client.post<CustomerBillingRedirectResponse>(
        "/customer-billing/portal",
        request,
      );
    },
    getSubscriptionStatus() {
      return client.get<CustomerSubscriptionStatus>(
        "/customer-billing/subscription",
      );
    },
    async getGoGoPassStatus() {
      return readGoGoPassSubscriptionStatus(
        await getGoGoPass<unknown>("/customer-billing/gogopass"),
      );
    },
    /**
     * The member's own trailing history for the paywall's value card (slice
     * A5). `null` means no card: no real history, or a body that does not
     * pass the shared contract's checks.
     */
    async getGoGoPassValuePreview(): Promise<GoGoPassValuePreview | null> {
      const response = parseGoGoPassValuePreviewResponse(
        await getGoGoPass<unknown>("/customer-billing/gogopass/value-preview"),
      );
      return response?.preview ?? null;
    },
    reserveGoGoPassEnrollment(request: GoGoPassEnrollmentPermitRequest) {
      return postGoGoPass<GoGoPassEnrollmentPermitResponse>(
        "/customer-billing/gogopass/permit",
        request,
      );
    },
    releaseGoGoPassEnrollment(request: GoGoPassEnrollmentPermitRequest) {
      return postGoGoPass<GoGoPassEnrollmentPermitReleaseResponse>(
        "/customer-billing/gogopass/permit/release",
        request,
      );
    },
    startGoGoPassEnrollmentPurchase(request: GoGoPassEnrollmentPermitRequest) {
      return postGoGoPass<GoGoPassEnrollmentPermitStartResponse>(
        "/customer-billing/gogopass/permit/start",
        request,
      );
    },
    async syncGoGoPassStatus() {
      return readGoGoPassSubscriptionStatus(
        await postGoGoPass<unknown>("/customer-billing/gogopass/sync"),
      );
    },
  };
}
