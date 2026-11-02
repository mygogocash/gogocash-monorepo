import { afterEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";

import {
  TERMS_COUNT_TIMEOUT_MS,
  listCategoryPolicies,
  listTermsBrandCounts,
  listTermsCategories,
  saveCategoryTerms,
} from "./termsApi";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), put: vi.fn() },
}));

const get = vi.mocked(client.get);
const put = vi.mocked(client.put);

afterEach(() => {
  get.mockReset();
  put.mockReset();
});

describe("termsApi (#4226)", () => {
  it("reads the admin category list and keeps active and legacy categories", async () => {
    get.mockResolvedValueOnce({
      data: [
        { _id: "a", name: "Fashion" },
        { _id: "b", name: "Old", lifecycle_status: "retired" },
        { _id: "c", name: "Travel", lifecycle_status: "active" },
      ],
    });
    const rows = await listTermsCategories();
    expect(get).toHaveBeenCalledWith("/offer/admin/category/list");
    expect(rows.map((row) => row._id)).toEqual(["a", "c"]);
  });

  it("treats a list that is not an array as empty", async () => {
    get.mockResolvedValueOnce({ data: { message: "odd" } });
    expect(await listTermsCategories()).toEqual([]);
    get.mockResolvedValueOnce({ data: null });
    expect(await listCategoryPolicies()).toEqual([]);
  });

  it("reads every saved policy from the category-list route", async () => {
    get.mockResolvedValueOnce({
      data: [
        { category_id: "a", terms: { primary_locale: "th", translations: {} } },
      ],
    });
    const rows = await listCategoryPolicies();
    expect(get).toHaveBeenCalledWith("/policy/category-list");
    expect(rows).toHaveLength(1);
  });

  it("reads terms_brands from the category summary with a 5 second limit", async () => {
    get.mockResolvedValueOnce({
      data: {
        summary: {
          counts: {},
          totals: {},
          items: {
            a: { counts: { brands: 9, terms_brands: 7 } },
            b: { counts: { brands: 0, terms_brands: 0 } },
            c: { counts: { brands: 3 } },
          },
          asOf: "2026-11-01T00:00:00.000Z",
        },
      },
    });
    const counts = await listTermsBrandCounts();
    expect(TERMS_COUNT_TIMEOUT_MS).toBe(5_000);
    expect(get).toHaveBeenCalledWith("/offer/admin/category/list/summary", {
      timeout: 5_000,
    });
    expect(counts).toEqual({ a: 7, b: 0 });
  });

  it("lets a failed count fail, so the page never shows 0", async () => {
    get.mockRejectedValueOnce(new Error("timeout of 5000ms exceeded"));
    await expect(listTermsBrandCounts()).rejects.toThrow("timeout");
  });

  it("saves through PUT /policy/aggregate with the category kept as it is", async () => {
    put.mockResolvedValueOnce({ data: { request_key: "k" } });
    const banner = new File(["png"], "banner.png", { type: "image/png" });
    await saveCategoryTerms({
      categoryId: "a",
      categoryName: "  Fashion  ",
      iconKey: "fashion",
      policy: { category_id: "a", terms: { primary_locale: "th" } },
      defaultBanner: banner,
      requestKey: "policy-save-1",
    });
    expect(put).toHaveBeenCalledTimes(1);
    const [path, form, config] = put.mock.calls[0] as [
      string,
      FormData,
      { timeout?: number },
    ];
    expect(path).toBe("/policy/aggregate");
    expect(form.get("request_key")).toBe("policy-save-1");
    expect(form.get("category_id")).toBe("a");
    expect(form.get("category_name")).toBe("Fashion");
    expect(form.get("icon_key")).toBe("fashion");
    expect(JSON.parse(String(form.get("policy")))).toEqual({
      category_id: "a",
      terms: { primary_locale: "th" },
    });
    expect((form.get("default_banner") as File).name).toBe("banner.png");
    expect(config.timeout).toBeGreaterThan(0);
  });
});
