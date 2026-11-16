import { describe, expect, it, vi } from "vitest";

import { createCustomerBillingApi } from "@mobile/billing/api";
import type { CustomerBillingBaseClient } from "@mobile/billing/api";
import type { MobileSessionIdentity } from "@mobile/auth/session";

// The API accepts 8 to 128 characters of letters, digits, underscore, hyphen.
const ATTEMPT_ID = /^[A-Za-z0-9_-]{8,128}$/;

const GOGOPASS_STATUS = {
  allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
  appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
  enabled: true,
  entitlementId: "gogopass",
  isActive: false,
  status: "none",
};

function createBaseClient() {
  return {
    get: vi.fn(async (path: string) =>
      path === "/customer-billing/gogopass"
        ? GOGOPASS_STATUS
        : { enabled: true, status: "active" },
    ) as unknown as CustomerBillingBaseClient["get"],
    post: vi.fn(async (path: string) =>
      path === "/customer-billing/gogopass/sync"
        ? GOGOPASS_STATUS
        : { url: "https://billing.example/session" },
    ) as unknown as CustomerBillingBaseClient["post"],
  } as CustomerBillingBaseClient & {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
  };
}

describe("Customer billing mobile API wrapper", () => {
  it("customer billing api > given checkout request > posts checkout body to backend", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.createCheckoutSession({
      interval: "month",
      locale: "th",
      tier: "starter",
    });

    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/checkout",
      {
        interval: "month",
        locale: "th",
        tier: "starter",
      },
      { "Idempotency-Key": expect.stringMatching(ATTEMPT_ID) },
    );
    // Nothing else changes: no session options, one header only.
    const call = baseClient.post.mock.calls[0]!;
    expect(call).toHaveLength(3);
    expect(Object.keys(call[2] as object)).toEqual(["Idempotency-Key"]);
  });

  it("customer billing api > given two checkout taps > sends a different attempt id for each", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);
    const request = { interval: "year", tier: "pro" } as const;

    await api.createCheckoutSession(request);
    await api.createCheckoutSession(request);

    const keys = baseClient.post.mock.calls.map(
      (call) => (call[2] as Record<string, string>)["Idempotency-Key"],
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(ATTEMPT_ID);
    expect(keys[1]).toMatch(ATTEMPT_ID);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("customer billing api > given portal request > posts portal body to backend", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.createBillingPortalSession({ locale: "en" });

    expect(baseClient.post).toHaveBeenCalledWith("/customer-billing/portal", {
      locale: "en",
    });
    // The API gives the portal no key, so the call carries no headers at all.
    expect(baseClient.post.mock.calls[0]).toHaveLength(2);
  });

  it("customer billing api > given subscription status request > gets subscription status", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.getSubscriptionStatus();

    expect(baseClient.get).toHaveBeenCalledWith(
      "/customer-billing/subscription",
    );
  });

  it("customer billing api > given entitlement reconciliation > posts the sync route", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.syncGoGoPassStatus();

    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/sync",
    );
  });

  it("customer billing api > given GoGoPass status request > keeps it separate from legacy Stripe status", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.getGoGoPassStatus();

    expect(baseClient.get).toHaveBeenCalledWith("/customer-billing/gogopass");
  });

  it("customer billing api > given a purchase attempt > reserves an account-scoped pilot permit", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.reserveGoGoPassEnrollment({ attemptId: "attempt-a" });

    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/permit",
      { attemptId: "attempt-a" },
    );
  });

  it("customer billing api > given an explicit cancellation > releases the account-scoped permit", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.releaseGoGoPassEnrollment({ attemptId: "attempt-a" });

    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/permit/release",
      { attemptId: "attempt-a" },
    );
  });

  it("customer billing api > fences a purchase attempt before the store call", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.startGoGoPassEnrollmentPurchase({ attemptId: "attempt-a" });

    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/permit/start",
      { attemptId: "attempt-a" },
    );
  });

  it("customer billing api > binds every GoGoPass request to the initiating session", async () => {
    const baseClient = createBaseClient();
    const expectedSessionIdentity: MobileSessionIdentity = {
      accessToken: "account-a-token",
      accountId: "account-a",
    };
    const api = createCustomerBillingApi(baseClient, expectedSessionIdentity);
    const requestOptions = { expectedSessionIdentity };

    await api.getGoGoPassStatus();
    await api.reserveGoGoPassEnrollment({ attemptId: "attempt-a" });
    await api.startGoGoPassEnrollmentPurchase({ attemptId: "attempt-a" });
    await api.releaseGoGoPassEnrollment({ attemptId: "attempt-a" });
    await api.syncGoGoPassStatus();

    expect(baseClient.get).toHaveBeenCalledWith(
      "/customer-billing/gogopass",
      requestOptions,
    );
    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/permit",
      { attemptId: "attempt-a" },
      undefined,
      requestOptions,
    );
    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/permit/start",
      { attemptId: "attempt-a" },
      undefined,
      requestOptions,
    );
    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/permit/release",
      { attemptId: "attempt-a" },
      undefined,
      requestOptions,
    );
    expect(baseClient.post).toHaveBeenCalledWith(
      "/customer-billing/gogopass/sync",
      undefined,
      undefined,
      requestOptions,
    );
  });

  it.each(["get", "sync"] as const)(
    "customer billing api > rejects an unsafe %s GoGoPass payload at the HTTP boundary",
    async (operation) => {
      const baseClient = createBaseClient();
      const unsafePayload = {
        ...GOGOPASS_STATUS,
        managementUrl: "javascript:alert(1)",
      };
      if (operation === "get") {
        baseClient.get.mockResolvedValueOnce(unsafePayload);
      } else {
        baseClient.post.mockResolvedValueOnce(unsafePayload);
      }
      const api = createCustomerBillingApi(baseClient);

      await expect(
        operation === "get"
          ? api.getGoGoPassStatus()
          : api.syncGoGoPassStatus(),
      ).rejects.toThrow("invalid GoGoPass subscription status");
    },
  );
});
