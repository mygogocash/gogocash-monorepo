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

import type {
  CustomerSubscriptionStatusResponse,
  GoGoPassEnrollmentPermitRequest,
  GoGoPassEnrollmentPermitReleaseResponse,
  GoGoPassEnrollmentPermitResponse,
  GoGoPassEnrollmentPermitStartResponse,
  GoGoPassSubscriptionStatusResponse,
} from "@mobile/api/billingTypes";
import { isGoGoPassSubscriptionStatus } from "@mobile/api/billingTypes";
import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { secureRandomUUID } from "@mobile/security/secureRandomId";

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

function parseGoGoPassSubscriptionStatus(
  payload: unknown,
): GoGoPassSubscriptionStatus {
  if (!isGoGoPassSubscriptionStatus(payload)) {
    throw new Error(
      "Customer billing API returned an invalid GoGoPass subscription status.",
    );
  }
  return payload;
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
      // One id per call, so one id per tap on the pay button. A repeated
      // request for the same attempt gets the same checkout session. The id is
      // made here and never stored: the shared client's only automatic retry
      // (a 401 token refresh) replays the same headers, and every later tap
      // calls this again and gets a new id. The portal call sends no key.
      return client.post<CustomerBillingRedirectResponse>(
        "/customer-billing/checkout",
        request,
        { "Idempotency-Key": secureRandomUUID() },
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
      return parseGoGoPassSubscriptionStatus(
        await getGoGoPass<unknown>("/customer-billing/gogopass"),
      );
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
      return parseGoGoPassSubscriptionStatus(
        await postGoGoPass<unknown>("/customer-billing/gogopass/sync"),
      );
    },
  };
}
