import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE,
  type AdminV2BrandJoinRequest,
} from "@gogocash/contracts";
import {
  checkBrandShopSlug,
  checkSearchRuleClash,
  findCampaign,
  getBrandList,
  joinBrand,
  matchBrands,
  undoBrandJoin,
  getBrandListSummary,
  getCountriesWithRegions,
  getInviteCodeJourneys,
  saveBrandCountries,
  saveCategoryOrder,
  sendBackCampaign,
} from "@/lib/api/adminV2BrandsMarketingApi";
import client from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

const get = vi.mocked(client.get);
const put = vi.mocked(client.put);
const post = vi.mocked(client.post);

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

  it("posts Find campaign with the partner and pasted link", async () => {
    const response = {
      status: "found",
      name: "Shopee TH - CPS",
      campaign_id: "4242",
      rate: "5%",
      countries: ["TH"],
      approved: true,
      tracking_days: 7,
      confirm_days: 45,
      cashback_rule: "allowed",
      cashback_rule_note: null,
    };
    post.mockResolvedValue(reply(response));
    const body = {
      partner: "involve",
      link: "https://invl.me/aff_c?offer_id=4242&aff_sub=user_id:1",
    } as const;
    await expect(findCampaign(body)).resolves.toEqual(response);
    expect(post).toHaveBeenCalledWith("/admin/find-campaign", body);
  });

  it("posts the brand match (#5486 slice B)", async () => {
    const response = {
      status: "matched",
      from: { name: "Shopee", websites: [], countries: [] },
      countries: [],
    };
    post.mockResolvedValue(reply(response));
    const body = {
      partner: "involve",
      campaign_id: "7208",
      name: "Shopee",
    } as const;
    await expect(matchBrands(body)).resolves.toEqual(response);
    expect(post).toHaveBeenCalledWith("/admin/brand-match", body);
  });

  it("posts one join with its request id, and its Undo by the undo id (#5486 slice C)", async () => {
    const response = {
      join: { undo_id: "665f0c0ffee00000000e0001" },
      replayed: false,
    };
    post.mockResolvedValue(reply(response));
    const body: AdminV2BrandJoinRequest = {
      partner: "involve",
      campaign_id: "7208",
      picks: [{ country: "TH", brand_id: "665f0c0ffee00000000b1001" }],
      request_id: "join-12345678",
    };
    await expect(joinBrand(body)).resolves.toEqual(response);
    expect(post).toHaveBeenCalledWith("/admin/brand-join", body);

    await expect(undoBrandJoin("665f0c0ffee00000000e0001")).resolves.toEqual(
      response,
    );
    expect(post).toHaveBeenLastCalledWith(
      "/admin/brand-join/665f0c0ffee00000000e0001/undo",
    );
  });

  it("posts the search clash check", async () => {
    const response = { clashes: [] };
    post.mockResolvedValue(reply(response));
    const body = {
      offer_id: "o1",
      treatment: "boost" as const,
      keywords: ["travel"],
      weight: 2,
    };
    await expect(checkSearchRuleClash(body)).resolves.toEqual(response);
    expect(post).toHaveBeenCalledWith("/admin/search/rules/clash-check", body);
  });

  it("reads countries with regions", async () => {
    const response = { regions: [] };
    get.mockResolvedValue(reply(response));
    await expect(getCountriesWithRegions()).resolves.toEqual(response);
    expect(get).toHaveBeenCalledWith("/admin/countries-with-regions");
  });

  it("puts brand countries", async () => {
    const response = {
      id: "665f0c0ffee00000000b1001",
      countries: ["TH", "VN"],
      worldwide: false,
    };
    put.mockResolvedValue(reply(response));
    await expect(
      saveBrandCountries("665f0c0ffee00000000b1001", {
        countries: ["TH", "VN"],
      }),
    ).resolves.toEqual(response);
    expect(put).toHaveBeenCalledWith(
      "/brand/665f0c0ffee00000000b1001/countries",
      {
        countries: ["TH", "VN"],
      },
    );
  });

  it("checks a brand shop slug", async () => {
    const response = { slug: "acme", available: true, reason: null };
    get.mockResolvedValue(reply(response));
    await expect(checkBrandShopSlug({ slug: "acme" })).resolves.toEqual(
      response,
    );
    expect(get).toHaveBeenCalledWith("/brand/shop-slug-check", {
      params: { slug: "acme" },
    });
  });

  it("posts Send back with a note", async () => {
    const response = {
      campaign: { id: "nc-send-back-1", status: "draft", send_back: {} },
      changed: true,
    };
    post.mockResolvedValue(reply(response));
    const body = { note: "Fix the Thai copy" };
    await expect(sendBackCampaign("nc-send-back-1", body)).resolves.toEqual(
      response,
    );
    expect(post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/nc-send-back-1/send-back",
      body,
    );
  });

  it("searches one invite code's journeys (#4971) with the code as params", async () => {
    const response = {
      code: "GG7N2K",
      window_days: 90,
      since: "2026-08-05T00:00:00.000Z",
      total: 0,
      total_capped: false,
      journeys: [],
    };
    get.mockResolvedValue(reply(response));
    await expect(getInviteCodeJourneys({ code: "gg7-n2k" })).resolves.toEqual(
      response,
    );
    expect(get).toHaveBeenCalledWith("/admin/referral-funnel/journeys", {
      params: { code: "gg7-n2k" },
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
