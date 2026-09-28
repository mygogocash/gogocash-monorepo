import { beforeEach, describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: mockClient,
}));

import {
  getGoGoPassInboxFailures,
  getGoGoPassLedger,
  getGoGoPassMembers,
  getGoGoPassRedemptions,
  getGoGoPassStaleVerification,
  getGoGoPassSummary,
} from "./gogopassConsoleApi";

const USER = "0123456789abcdef01234567";

describe("gogopassConsoleApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("only ever reads: every call is a GET under /admin/gogopass", async () => {
    mockClient.get.mockResolvedValue({ data: {} });
    await getGoGoPassSummary();
    await getGoGoPassMembers({});
    await getGoGoPassStaleVerification({});
    await getGoGoPassLedger({});
    await getGoGoPassInboxFailures({});
    await getGoGoPassRedemptions({});

    expect(mockClient.get.mock.calls.map(([url]) => url)).toEqual([
      "/admin/gogopass/summary",
      "/admin/gogopass/members",
      "/admin/gogopass/stale-verification",
      "/admin/gogopass/ledger",
      "/admin/gogopass/inbox-failures",
      "/admin/gogopass/redemptions",
    ]);
    for (const method of ["put", "post", "patch", "delete"] as const) {
      expect(mockClient[method]).not.toHaveBeenCalled();
    }
  });

  it("drops empty filters so the API's strict query validation never sees them", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });

    await getGoGoPassMembers({
      page: 2,
      limit: 20,
      search: "",
      status: "active",
      store: undefined,
    });

    const params = mockClient.get.mock.calls[0][1].params as URLSearchParams;
    expect(Object.fromEntries(params.entries())).toEqual({
      page: "2",
      limit: "20",
      status: "active",
    });
  });

  it("given a missing or malformed body > then returns an empty first page", async () => {
    mockClient.get.mockResolvedValueOnce({ data: null });

    await expect(getGoGoPassLedger({})).resolves.toEqual({
      data: [],
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 0,
    });
  });

  it("keeps integer satang and refuses a float amount", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: "l1",
            eventType: "refund",
            providerEventType: "CANCELLATION",
            store: "app_store",
            storeTransactionId: "2000000123",
            priceMinor: -4900,
            currency: "THB",
            userId: USER,
          },
          {
            id: "l2",
            eventType: "renewal",
            providerEventType: "RENEWAL",
            store: "play_store",
            storeTransactionId: "GPA.1",
            priceMinor: 49.5,
            currency: "THB",
            userId: null,
          },
        ],
        page: 1,
        limit: 20,
        total: 2,
        totalPages: 1,
      },
    });

    const page = await getGoGoPassLedger({ eventType: "refund" });

    expect(page.total).toBe(2);
    expect(page.data[0]).toMatchObject({
      id: "l1",
      priceMinor: -4900,
      userId: USER,
    });
    expect(page.data[1]).toMatchObject({ id: "l2", priceMinor: null });
  });

  it("normalizes the summary counts", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        members: { active: 7, cancelled: 2, expired: "x" },
        staleVerification: 1,
        inboxFailures: { failed: 4, unmatched: 5, stuck: 6 },
        generatedAt: "2026-09-27T05:00:00.000Z",
      },
    });

    await expect(getGoGoPassSummary()).resolves.toEqual({
      members: { active: 7, cancelled: 2, expired: 0 },
      staleVerification: 1,
      inboxFailures: { failed: 4, unmatched: 5, stuck: 6 },
      generatedAt: "2026-09-27T05:00:00.000Z",
    });
  });

  it("marks redemption money unavailable unless all three amounts are integers", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: "r1",
            benefitKey: "withdraw_fee_waiver_v1",
            baseFeeMinor: 3000,
            discountMinor: 2000,
            finalFeeMinor: 1000,
            satangSource: "stored",
          },
          {
            id: "r2",
            benefitKey: "withdraw_fee_waiver_v1",
            baseFeeMinor: 3000,
            discountMinor: 2000.5,
            finalFeeMinor: 1000,
            satangSource: "stored",
          },
        ],
        total: 2,
      },
    });

    const page = await getGoGoPassRedemptions({ userId: USER });

    expect(page.data[0]).toMatchObject({
      baseFeeMinor: 3000,
      satangSource: "stored",
    });
    expect(page.data[1]).toMatchObject({
      baseFeeMinor: null,
      discountMinor: null,
      finalFeeMinor: null,
      satangSource: "unavailable",
    });
  });
});
