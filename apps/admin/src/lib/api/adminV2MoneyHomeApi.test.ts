import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  STRANDED_SEARCH_NOT_APPLIED_MESSAGE,
  getDashboardInsights,
  getStrandedMyCashbackAccounts,
  getTransactionList,
  getUnpaidReferralBonuses,
} from "@/lib/api/adminV2MoneyHomeApi";
import client from "@/lib/axios/client";
import { tryMockAdminV2MoneyHomeRequest } from "@/lib/mockAdminV2MoneyHome";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn() },
}));

const get = vi.mocked(client.get);

type Reply = Awaited<ReturnType<typeof client.get>>;
/** An axios reply: only `data` matters to the client. */
const reply = (data: unknown) => ({ data }) as Reply;
const STRANDED_PATH = "/admin/money-operations/mycashback/stranded";
const NO_ROWS = { rows: [], total: 0, truncated: false, total_thb: "0" };

beforeEach(() => vi.clearAllMocks());

describe("admin v2 Money client (#4378)", () => {
  it("reads the stranded accounts without a search", async () => {
    get.mockResolvedValue(reply({ ...NO_ROWS, q: null }));
    await expect(getStrandedMyCashbackAccounts()).resolves.toEqual({
      ...NO_ROWS,
      q: null,
    });
    expect(get).toHaveBeenCalledWith(STRANDED_PATH, { params: {} });
  });

  it("returns a search the API applied, compared after trimming", async () => {
    get.mockResolvedValue(reply({ ...NO_ROWS, q: "0812345678" }));
    await expect(
      getStrandedMyCashbackAccounts({ q: " 0812345678 " }),
    ).resolves.toMatchObject({ q: "0812345678" });
    expect(get).toHaveBeenCalledWith(STRANDED_PATH, {
      params: { q: " 0812345678 " },
    });
  });

  it("refuses rows the API sent without applying the search (an API before #4195)", async () => {
    get.mockResolvedValue(reply(NO_ROWS));
    await expect(
      getStrandedMyCashbackAccounts({ q: "0812345678" }),
    ).rejects.toThrow(STRANDED_SEARCH_NOT_APPLIED_MESSAGE);
  });

  it("refuses an answer whose q is not the trimmed search sent", async () => {
    for (const q of [null, "0899990000", " 0812345678 "]) {
      get.mockResolvedValue(reply({ ...NO_ROWS, q }));
      await expect(
        getStrandedMyCashbackAccounts({ q: " 0812345678 " }),
      ).rejects.toThrow(STRANDED_SEARCH_NOT_APPLIED_MESSAGE);
    }
  });

  it("does not check a blank search", async () => {
    get.mockResolvedValue(reply(NO_ROWS));
    await expect(getStrandedMyCashbackAccounts({ q: "   " })).resolves.toEqual(
      NO_ROWS,
    );
  });

  it("reads the unpaid bonuses with the query as params", async () => {
    const response = {
      data: [],
      meta: {
        total: 0,
        page: 2,
        limit: 50,
        totalPages: 1,
        owedTotal: 0,
        byReason: {},
      },
    };
    get.mockResolvedValue(reply(response));
    await expect(
      getUnpaidReferralBonuses({ reason: "stuck", page: 2, limit: 50 }),
    ).resolves.toEqual(response);
    expect(get).toHaveBeenCalledWith("/admin/referral-unpaid", {
      params: { reason: "stuck", page: 2, limit: 50 },
    });
  });

  it("reads the transactions with the query as params", async () => {
    const response = {
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    };
    get.mockResolvedValue(reply(response));
    await expect(
      getTransactionList({ range: "30d", flagged: "true", type: "conversion" }),
    ).resolves.toEqual(response);
    expect(get).toHaveBeenCalledWith("/admin/transactions", {
      params: { range: "30d", flagged: "true", type: "conversion" },
    });
  });

  it("does not catch an API error, so the page shows the API's message", async () => {
    const failure = {
      response: {
        status: 403,
        data: {
          statusCode: 403,
          message: "This record is outside your assigned markets.",
        },
      },
    };
    get.mockRejectedValue(failure);
    await expect(getUnpaidReferralBonuses()).rejects.toBe(failure);
  });

  it("reads the dashboard insights with the query as params and returns the API's answer as it is", async () => {
    // The answer in the shape the API produces: the mock's, which the parity
    // test pins to the API's keys.
    const served = tryMockAdminV2MoneyHomeRequest({
      method: "GET",
      path: ["admin", "dashboard", "insights"],
      searchParams: new URLSearchParams({ range: "7d", market: "VN" }),
      body: undefined,
      role: "viewer",
    })?.body;
    expect(served).toMatchObject({ range: "7d", currency: "THB" });
    get.mockResolvedValue(reply(served));
    await expect(
      getDashboardInsights({ range: "7d", market: "VN" }),
    ).resolves.toBe(served);
    expect(get).toHaveBeenCalledWith("/admin/dashboard/insights", {
      params: { range: "7d", market: "VN" },
    });
  });

  it("sends include=share only when asked, and the answer then carries GoGoCash's share on its period lines (#4366)", async () => {
    const served = tryMockAdminV2MoneyHomeRequest({
      method: "GET",
      path: ["admin", "dashboard", "insights"],
      searchParams: new URLSearchParams({ range: "30d", include: "share" }),
      body: undefined,
      role: "viewer",
    })?.body as { currencyBreakdown: Record<string, unknown>[] };
    expect(served.currencyBreakdown[0]).toHaveProperty("gogocashShare");
    get.mockResolvedValue(reply(served));
    await expect(
      getDashboardInsights({ range: "30d", include: "share" }),
    ).resolves.toBe(served);
    expect(get).toHaveBeenCalledWith("/admin/dashboard/insights", {
      params: { range: "30d", include: "share" },
    });
  });

  it("does not catch a refused dashboard read, so the page shows the API's words", async () => {
    const failure = {
      response: {
        status: 400,
        data: {
          statusCode: 400,
          message: "market must be a two-letter ISO 3166-1 alpha-2 code",
          timestamp: "2026-10-30T05:00:00.000Z",
          path: "/admin/dashboard/insights?market=[redacted]",
        },
      },
    };
    get.mockRejectedValue(failure);
    await expect(getDashboardInsights({ market: "VNM" })).rejects.toBe(failure);
  });
});
