import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  STRANDED_SEARCH_NOT_APPLIED_MESSAGE,
  getStrandedMyCashbackAccounts,
  getTransactionList,
  getUnpaidReferralBonuses,
} from "@/lib/api/adminV2MoneyHomeApi";
import client from "@/lib/axios/client";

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
});
