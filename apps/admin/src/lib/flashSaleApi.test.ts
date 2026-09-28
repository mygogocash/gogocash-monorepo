import { beforeEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { fetchOffersList } from "@/lib/query/offersQueries";
import {
  ADMIN_FLASH_SALES_PATH,
  FLASH_SALE_PICKER_RESULTS_LIMIT,
  createAdminFlashSale,
  deleteAdminFlashSale,
  fetchAdminFlashSales,
  fetchFlashSaleOfferLabel,
  searchFlashSaleBrands,
  searchFlashSaleCoupons,
  updateAdminFlashSale,
} from "@/lib/flashSaleApi";
import type {
  FlashSaleAppearance,
  FlashSaleAdminCampaign,
  FlashSaleCampaignInput,
} from "@gogocash/contracts";
import {
  draftFromCampaign,
  flashSaleDraftToInput,
  flashSaleMarketClock,
} from "@/components/flash-sale/flashSaleEditorModel";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  fetcher: vi.fn(),
}));

vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: vi.fn(),
}));

const getMock = vi.mocked(client.get);
const postMock = vi.mocked(client.post);
const putMock = vi.mocked(client.put);
const deleteMock = vi.mocked(client.delete);
const offersMock = vi.mocked(fetchOffersList);

function campaign(
  patch: Partial<FlashSaleAdminCampaign> = {},
): FlashSaleAdminCampaign {
  return {
    id: "fs-1",
    market: "TH",
    title: "Payday flash",
    subtitle: null,
    startsAt: "2026-09-28T10:00:00+07:00",
    endsAt: "2026-09-28T22:00:00+07:00",
    enabled: true,
    items: [{ kind: "coupon", refId: "c1" }],
    createdAt: "2026-09-27T01:00:00.000Z",
    updatedAt: "2026-09-27T01:00:00.000Z",
    ...patch,
  };
}

function input(
  patch: Partial<FlashSaleCampaignInput> = {},
): FlashSaleCampaignInput {
  return {
    market: "TH",
    title: "Payday flash",
    subtitle: null,
    startsAt: "2026-09-28T10:00:00+07:00",
    endsAt: "2026-09-28T22:00:00+07:00",
    enabled: true,
    items: [{ kind: "coupon", refId: "c1" }],
    ...patch,
  };
}

beforeEach(() => {
  getMock.mockReset();
  postMock.mockReset();
  putMock.mockReset();
  deleteMock.mockReset();
  offersMock.mockReset();
});

describe("fetchAdminFlashSales", () => {
  it("GETs the guarded admin path for the market and returns that market's campaigns", async () => {
    getMock.mockResolvedValue({
      data: {
        campaigns: [
          campaign({ id: "vn-1", market: "VN" }),
          campaign({ id: "th-1", market: "TH" }),
        ],
      },
    });

    const result = await fetchAdminFlashSales("VN");

    expect(ADMIN_FLASH_SALES_PATH).toBe("/admin/flash-sales");
    expect(getMock).toHaveBeenCalledWith("/admin/flash-sales?market=VN");
    expect(result.map((c) => c.id)).toEqual(["vn-1"]);
  });

  it("given a body without a campaigns array > then throws instead of showing an empty list", async () => {
    getMock.mockResolvedValue({ data: {} });

    await expect(fetchAdminFlashSales("TH")).rejects.toThrow(
      /unexpected flash sale list/i,
    );
  });

  it("given a campaign row that breaks the contract > then throws rather than guessing", async () => {
    getMock.mockResolvedValue({
      data: { campaigns: [{ ...campaign(), startsAt: "2026-09-28 10:00" }] },
    });

    await expect(fetchAdminFlashSales("TH")).rejects.toThrow(
      /unexpected flash sale list/i,
    );
  });

  it("given the mock API has no route > then the 404 message reaches the caller verbatim", async () => {
    getMock.mockRejectedValue({
      status: 404,
      data: { message: "Mock endpoint not found: GET /admin/flash-sales" },
    });

    const error = await fetchAdminFlashSales("TH").catch((e: unknown) => e);

    expect(getApiErrorMessage(error)).toBe(
      "Mock endpoint not found: GET /admin/flash-sales",
    );
  });
});

describe("createAdminFlashSale", () => {
  it("refuses an invalid appearance before a request and preserves the shared validation detail", async () => {
    const appearance = {
      preset: "custom",
      light: { background: "transparent", text: "#111111", accent: "#005500" },
      dark: { background: "#111111", text: "#FFFFFF", accent: "#66FF99" },
    } as const;
    await expect(createAdminFlashSale(input({ appearance }))).rejects.toThrow(
      /light colors must be opaque #RRGGBB/,
    );
    expect(postMock).not.toHaveBeenCalled();
  });

  it("POSTs only the allowlisted input fields and returns the server-confirmed campaign", async () => {
    const saved = campaign({ id: "srv-9" });
    postMock.mockResolvedValue({ data: saved });
    const dirty = {
      ...input(),
      id: "client-forged",
      createdBy: "someone",
      items: [{ kind: "coupon", refId: "c1", label: "Coupon label" }],
    } as unknown as FlashSaleCampaignInput;

    const result = await createAdminFlashSale(dirty);

    expect(postMock).toHaveBeenCalledWith("/admin/flash-sales", input());
    expect(result).toEqual(saved);
  });

  it("accepts a `{ campaign }` envelope as confirmation too", async () => {
    postMock.mockResolvedValue({ data: { campaign: campaign({ id: "e-1" }) } });

    await expect(createAdminFlashSale(input())).resolves.toMatchObject({
      id: "e-1",
    });
  });

  it("given a 200 that carries no campaign > then throws, because nothing confirmed the save", async () => {
    postMock.mockResolvedValue({ data: { ok: true } });

    await expect(createAdminFlashSale(input())).rejects.toThrow(
      /did not confirm/i,
    );
  });

  it("given the server rejects the campaign > then the rejection propagates untouched", async () => {
    postMock.mockRejectedValue({
      data: { message: "Overlaps another enabled campaign in TH." },
    });

    const error = await createAdminFlashSale(input()).catch((e: unknown) => e);

    expect(getApiErrorMessage(error)).toBe(
      "Overlaps another enabled campaign in TH.",
    );
  });
});

describe("updateAdminFlashSale", () => {
  it.each<FlashSaleAppearance | null | undefined>([
    { preset: "green" },
    {
      preset: "custom",
      light: { background: "#FFFFFF", text: "#111111", accent: "#005500" },
      dark: { background: "#111111", text: "#FFFFFF", accent: "#66FF99" },
    },
    null,
    undefined,
  ])(
    "retains appearance %j through load, edit, save and reload",
    async (appearance) => {
      let stored = campaign(appearance === undefined ? {} : { appearance });
      getMock.mockImplementation(async () => ({
        data: { campaigns: [stored] },
      }));
      putMock.mockImplementation(async (_url, body) => {
        stored = { ...stored, ...(body as FlashSaleCampaignInput) };
        return { data: stored };
      });
      const clock = flashSaleMarketClock("TH");
      const [loaded] = await fetchAdminFlashSales("TH");
      const draft = draftFromCampaign(loaded, clock);
      const body = flashSaleDraftToInput(
        { ...draft, title: "Updated" },
        "TH",
        clock,
      )!;
      const confirmed = await updateAdminFlashSale(loaded.id, body);
      const [reloaded] = await fetchAdminFlashSales("TH");
      expect(body.appearance).toEqual(appearance);
      expect(confirmed.appearance).toEqual(appearance);
      expect(reloaded.appearance).toEqual(appearance);
      if (appearance === undefined)
        expect(body).not.toHaveProperty("appearance");
      expect(putMock).toHaveBeenCalledWith("/admin/flash-sales/fs-1", body);
    },
  );

  it("PUTs the encoded campaign path with the allowlisted body", async () => {
    putMock.mockResolvedValue({ data: campaign({ id: "a/b" }) });

    await updateAdminFlashSale("a/b", input({ title: "New" }));

    expect(putMock).toHaveBeenCalledWith(
      "/admin/flash-sales/a%2Fb",
      input({ title: "New" }),
    );
  });

  it("given no campaign id > then refuses without sending a request", async () => {
    await expect(updateAdminFlashSale("  ", input())).rejects.toThrow(
      /campaign id/i,
    );
    expect(putMock).not.toHaveBeenCalled();
  });
});

describe("deleteAdminFlashSale", () => {
  it("DELETEs the encoded campaign path", async () => {
    deleteMock.mockResolvedValue({ data: { deleted: true } });

    await deleteAdminFlashSale("fs 1");

    expect(deleteMock).toHaveBeenCalledWith("/admin/flash-sales/fs%201");
  });
});

describe("searchFlashSaleBrands", () => {
  it("searches the admin offer list in the campaign market and keeps live brands only", async () => {
    offersMock.mockResolvedValue({
      data: [
        {
          _id: "o1",
          offer_name: "shopee",
          offer_name_display: "Shopee",
          status: "approved",
          disabled: false,
        },
        { _id: "o2", offer_name: "Hidden", disabled: true },
        { _id: "o3", offer_name: "Pending", status: "pending_review" },
      ],
      page: 1,
      limit: 100,
      total: 3,
      totalPages: 1,
    } as never);

    const options = await searchFlashSaleBrands(" sho ", "VN");

    expect(offersMock).toHaveBeenCalledWith({
      search: "sho",
      page: 1,
      limit: FLASH_SALE_PICKER_RESULTS_LIMIT,
      market: "VN",
    });
    expect(options).toEqual([
      {
        kind: "offer",
        refId: "o1",
        label: "Shopee",
        detail: "Brand",
        unavailableReason: null,
      },
    ]);
  });
});

describe("searchFlashSaleCoupons", () => {
  it("searches the admin coupon list and never carries the coupon code", async () => {
    const now = new Date("2026-09-27T05:00:00.000Z");
    getMock.mockResolvedValue({
      data: {
        page: "1",
        limit: "100",
        total: 3,
        totalPages: 1,
        data: [
          {
            _id: "c1",
            name: "Shopee 10% off",
            code: "SECRET10",
            offer_id: { _id: "o1", offer_name: "Shopee" },
            start_date: "2026-09-01",
            end_date: "2026-12-31",
            disabled: false,
          },
          {
            _id: "c2",
            name: "Old deal",
            code: "OLD",
            offer_id: { _id: "o1", offer_name: "Shopee" },
            start_date: "2026-01-01",
            end_date: "2026-02-01",
            disabled: false,
          },
          {
            _id: "c3",
            name: "Orphan",
            code: "",
            offer_id: null,
            start_date: "2026-09-01",
            end_date: "2026-12-31",
            disabled: false,
          },
        ],
      },
    });

    const options = await searchFlashSaleCoupons("  shopee ", now);

    expect(getMock).toHaveBeenCalledWith("/offer/get-coupon", {
      params: {
        page: 1,
        limit: FLASH_SALE_PICKER_RESULTS_LIMIT,
        search: "shopee",
      },
    });
    expect(options).toEqual([
      {
        kind: "coupon",
        refId: "c1",
        label: "Shopee 10% off",
        detail: "Coupon · Shopee · Active",
        unavailableReason: null,
      },
      {
        kind: "coupon",
        refId: "c2",
        label: "Old deal",
        detail: "Coupon · Shopee · Expired",
        unavailableReason: "Expired coupons cannot be added.",
      },
      {
        kind: "coupon",
        refId: "c3",
        label: "Orphan",
        detail: "Coupon · No brand",
        unavailableReason:
          "This coupon is not linked to a brand, so members could not open it.",
      },
    ]);
    expect(JSON.stringify(options)).not.toMatch(/SECRET10|OLD"/);
  });
});

describe("fetchFlashSaleOfferLabel", () => {
  it("resolves a saved brand ref to its display name", async () => {
    getMock.mockResolvedValue({
      data: { _id: "o1", offer_name: "shopee", offer_name_display: "Shopee" },
    });

    await expect(fetchFlashSaleOfferLabel("o1")).resolves.toBe("Shopee");
    expect(getMock).toHaveBeenCalledWith("/offer/admin/o1");
  });
});
