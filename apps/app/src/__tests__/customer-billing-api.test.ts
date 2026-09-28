import { describe, expect, it, vi } from "vitest";

import { createCustomerBillingApi } from "@mobile/billing/api";
import type { CustomerBillingBaseClient } from "@mobile/billing/api";
import type { MobileSessionIdentity } from "@mobile/auth/session";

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

    expect(baseClient.post).toHaveBeenCalledWith("/customer-billing/checkout", {
      interval: "month",
      locale: "th",
      tier: "starter",
    });
  });

  it("customer billing api > given portal request > posts portal body to backend", async () => {
    const baseClient = createBaseClient();
    const api = createCustomerBillingApi(baseClient);

    await api.createBillingPortalSession({ locale: "en" });

    expect(baseClient.post).toHaveBeenCalledWith("/customer-billing/portal", {
      locale: "en",
    });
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

  it.each(["get", "sync"] as const)(
    "customer billing api > reads a %s status with an admission reason this binary does not know, failing closed to unavailable",
    async (operation) => {
      const baseClient = createBaseClient();
      const newerServerPayload = {
        ...GOGOPASS_STATUS,
        admissionReason: "future_code",
      };
      if (operation === "get") {
        baseClient.get.mockResolvedValueOnce(newerServerPayload);
      } else {
        baseClient.post.mockResolvedValueOnce(newerServerPayload);
      }
      const api = createCustomerBillingApi(baseClient);

      const status =
        operation === "get"
          ? await api.getGoGoPassStatus()
          : await api.syncGoGoPassStatus();
      expect(status.admissionReason).toBe("unavailable");
      expect(status.appUserId).toBe(GOGOPASS_STATUS.appUserId);
    },
  );

  it("customer billing api > reads the value preview bound to the session and parses it", async () => {
    const baseClient = createBaseClient();
    const expectedSessionIdentity: MobileSessionIdentity = {
      accessToken: "account-a-token",
      accountId: "account-a",
    };
    const preview = {
      currency: "THB",
      questAwardCount: 3,
      questBonusPoints: 340,
      windowDays: 90,
      windowEndAt: "2026-09-27T00:00:00.000Z",
      windowStartAt: "2026-06-29T00:00:00.000Z",
      withdrawFeeSavingsSatang: 6_000,
      withdrawFeeWaiverCount: 3,
    };
    baseClient.get.mockResolvedValueOnce({ preview, untrusted: "dropped" });
    const api = createCustomerBillingApi(baseClient, expectedSessionIdentity);

    await expect(api.getGoGoPassValuePreview()).resolves.toEqual(preview);
    expect(baseClient.get).toHaveBeenCalledWith(
      "/customer-billing/gogopass/value-preview",
      { expectedSessionIdentity },
    );
  });

  it.each([
    ["no history", { preview: null }],
    ["a malformed body", { preview: { currency: "USD" } }],
    ["a body without preview", {}],
    ["a zero-value history", {
      preview: {
        currency: "THB",
        questAwardCount: 0,
        questBonusPoints: 0,
        windowDays: 90,
        windowEndAt: "2026-09-27T00:00:00.000Z",
        windowStartAt: "2026-06-29T00:00:00.000Z",
        withdrawFeeSavingsSatang: 0,
        withdrawFeeWaiverCount: 0,
      },
    }],
  ])("customer billing api > reads %s as no value preview", async (_label, body) => {
    const baseClient = createBaseClient();
    baseClient.get.mockResolvedValueOnce(body);
    const api = createCustomerBillingApi(baseClient);

    await expect(api.getGoGoPassValuePreview()).resolves.toBeNull();
  });
});
