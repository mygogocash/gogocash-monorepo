import { beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE } from "@gogocash/contracts";
import {
  getBrandList,
  getBrandListSummary,
  saveCategoryOrder,
} from "@/lib/api/adminV2BrandsMarketingApi";
import client from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), put: vi.fn() },
}));

const get = vi.mocked(client.get);
const put = vi.mocked(client.put);

type Reply = Awaited<ReturnType<typeof client.get>>;
/** An axios reply: only `data` matters to the client. */
const reply = (data: unknown) => ({ data }) as Reply;

beforeEach(() => vi.clearAllMocks());

describe("admin v2 Brands and Marketing client (#4377)", () => {
  it("reads the Brands list with the query as params", async () => {
    const response = { data: [], page: 1, limit: 20, total: 0, totalPages: 0 };
    get.mockResolvedValue(reply(response));
    const query = {
      country: "TH",
      state: "pending_review",
      sort: "live_rate",
    } as const;
    await expect(getBrandList(query)).resolves.toEqual(response);
    expect(get).toHaveBeenCalledWith("/admin/brand-pages", { params: query });
  });

  it("reads the Brands list summary for one country", async () => {
    const response = {
      summary: {
        counts: {},
        totals: {},
        items: {},
        asOf: "2026-10-30T00:00:00.000Z",
      },
    };
    get.mockResolvedValue(reply(response));
    await expect(getBrandListSummary({ country: "TH" })).resolves.toEqual(
      response,
    );
    expect(get).toHaveBeenCalledWith("/admin/brand-pages/summary", {
      params: { country: "TH" },
    });
  });

  it("puts the category order and returns the saved order", async () => {
    put.mockResolvedValue(reply({ order: ["cat2", "cat1"] }));
    await expect(
      saveCategoryOrder({ order: ["cat2", "cat1"] }),
    ).resolves.toEqual({
      order: ["cat2", "cat1"],
    });
    expect(put).toHaveBeenCalledWith("/admin/category-order", {
      order: ["cat2", "cat1"],
    });
  });

  it("a refused save rejects with the response the client's interceptor makes, so the page shows the API's words", async () => {
    // client.ts's response interceptor rejects with `error.response` itself.
    const refusal = {
      status: 409,
      statusText: "Conflict",
      headers: {},
      config: {},
      data: {
        statusCode: 409,
        message: ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE,
        timestamp: "2026-10-30T00:00:00.000Z",
        path: "/admin/category-order",
      },
    };
    put.mockRejectedValue(refusal);
    const error = await saveCategoryOrder({ order: ["cat1"] }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBe(refusal);
    expect(getApiErrorMessage(error)).toBe(
      ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE,
    );
  });
});
