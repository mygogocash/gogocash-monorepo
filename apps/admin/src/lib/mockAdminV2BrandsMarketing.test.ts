import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE,
  ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
  ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
  ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE,
  ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
  adminV2BrandJoinBrandSwitchedOffMessage,
  adminV2BrandJoinCountryLeftOutMessage,
  adminV2BrandJoinCountryNotInCampaignMessage,
} from "@gogocash/contracts";
import { mockCreatedCategories } from "@/app/api/mock/data";
import { handleMockApiRequest, type MockApiResult } from "@/lib/mockApiCore";
import {
  __resetMockAdminV2BrandsMarketingForTest,
  tryMockAdminV2BrandsMarketingRequest,
} from "@/lib/mockAdminV2BrandsMarketing";
import { __resetRolesForTest, createRole } from "@/lib/rbac/roleStore";

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const OUT_OF_MARKETS = "This record is outside your assigned markets.";
const COUNTRY_TEAM = "Country teams cannot change worldwide brand settings.";
const INTERNAL_MESSAGE = "Internal server error";
const EMOJI = String.fromCodePoint(0x1f600);
const LIST = "admin/brand-pages";
const SUMMARY = "admin/brand-pages/summary";
const CATEGORIES = "offer/admin/category/list";
const ORDER = "admin/category-order";
const FIXTURE_CATEGORIES = ["cat1", "cat2", "cat3", "cat4", "cat5"];
const TH_A_TO_Z = [
  "Adidas",
  "Agoda",
  "Banana IT",
  "Central",
  "Lazada",
  "Shopee",
  "Zalora",
];
const MISSING_COUNTRY =
  "country must be shorter than or equal to 40 characters, country should not be empty, country must be a string";
const OUTSIDE_THE_LISTS = [
  "multi must be one of the following values: true, false",
  "state must be one of the following values: live, inactive, hidden_by_partner, pending_review, rejected, cashback_not_allowed",
  "partner must be one of the following values: involve, accesstrade, optimise, impact, manual",
  "sort must be one of the following values: name, live_rate",
].join(", ");
const ZERO_COUNTS = {
  brands_live: 0,
  brands_inactive: 0,
  programs_live: 0,
  programs_inactive: 0,
  programs_hidden_by_partner: 0,
  programs_pending_review: 0,
  programs_rejected: 0,
  programs_cashback_not_allowed: 0,
};

type Row = Record<string, unknown> & { name: string };
type ListBody = {
  data: Row[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};
type SummaryBlock = {
  counts: Record<string, number>;
  totals: unknown;
  items: Record<string, { counts: { brands: number } }>;
  asOf: string;
};

/** A fixture id: offers are 0001 to 0017, brands 1001 to 1006. */
function id(n: string): string {
  return `665f0c0ffee00000000b${n}`;
}

/** The API's error envelope (`SanitisedExceptionFilter`); there is no `error` key. */
function apiError(statusCode: number, message: string, path: string) {
  return { statusCode, message, timestamp: expect.any(String), path };
}

/** Calls the hook the way `handleMockApiRequest` does; `path` has slashes. */
function call(
  method: string,
  path: string,
  query: Record<string, string> = {},
  body?: unknown,
  role = "super_admin",
): MockApiResult | null {
  return tryMockAdminV2BrandsMarketingRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });
}

function answer(result: MockApiResult | null): MockApiResult {
  expect(result, "the mock owns this route").not.toBeNull();
  return result!;
}

function list(query: Record<string, string>): ListBody {
  const result = answer(call("GET", LIST, query));
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as ListBody;
}

function names(query: Record<string, string>): string[] {
  return list(query).data.map((row) => row.name);
}

function rowNamed(country: string, name: string): Row | undefined {
  return list({ country }).data.find((row) => row.name === name);
}

function summary(country: string): SummaryBlock {
  const result = answer(call("GET", SUMMARY, { country }));
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return (result.body as { summary: SummaryBlock }).summary;
}

function categoryIds(query: Record<string, string> = {}): string[] {
  const rows = answer(call("GET", CATEGORIES, query)).body as Array<{
    _id: string;
  }>;
  return rows.map((category) => category._id);
}

function saveOrder(order: unknown, role = "super_admin"): MockApiResult {
  return answer(call("PUT", ORDER, {}, { order }, role));
}

beforeEach(() => __resetMockAdminV2BrandsMarketingForTest());
afterEach(() => {
  vi.unstubAllEnvs();
  // Categories created through mockApiCore live in the shared data.ts array.
  mockCreatedCategories.length = 0;
  // Custom roles live in the shared role store.
  __resetRolesForTest();
});

describe("Brands list (#3971)", () => {
  it("lists one country's rows A to Z with today's keys and the new Top brand flag", () => {
    const body = list({ country: "TH" });
    expect(body.data.map((row) => row.name)).toEqual(TH_A_TO_Z);
    expect(body).toMatchObject({ page: 1, limit: 20, total: 7, totalPages: 1 });
    expect(body.data.find((row) => row.name === "Shopee")).toEqual({
      kind: "brand",
      brand_id: id("1001"),
      offer_id: null,
      name: "Shopee",
      category: "Marketplace",
      logo: "",
      programmes: [
        {
          offer_id: id("0001"),
          name: "Shopee TH - CPS",
          partner: "Involve Asia",
          state: "live",
        },
        {
          offer_id: id("0002"),
          name: "Shopee TH - App",
          partner: "Involve Asia",
          state: "live",
        },
        {
          offer_id: id("0004"),
          name: "Shopee TH - KOL",
          partner: "Involve Asia",
          state: "inactive",
        },
        {
          offer_id: id("0006"),
          name: "Shopee TH - Coupons",
          partner: "Optimise",
          state: "cashback_not_allowed",
        },
        {
          offer_id: id("0003"),
          name: "Shopee TH - Mall",
          partner: "AccessTrade",
          state: "pending_review",
        },
        {
          offer_id: id("0005"),
          name: "Shopee TH - New",
          partner: "Involve Asia",
          state: "hidden_by_partner",
        },
      ],
      main_link: { offer_id: id("0001"), name: "Shopee TH - CPS" },
      customer_rate: 15,
      status: "live",
      worldwide: false,
      top_brand: true,
    });
  });

  it("a link with no brand, or the only link of its brand, is a programme row", () => {
    expect(rowNamed("TH", "Banana IT")).toEqual({
      kind: "programme",
      brand_id: null,
      offer_id: id("0011"),
      name: "Banana IT",
      category: "Electronics",
      logo: "",
      programmes: [
        {
          offer_id: id("0011"),
          name: "Banana IT TH - CPS",
          partner: "Involve Asia",
          state: "inactive",
        },
      ],
      main_link: null,
      customer_rate: null,
      status: "inactive",
      worldwide: false,
      top_brand: false,
    });
    expect(rowNamed("TH", "Adidas")).toEqual({
      kind: "programme",
      brand_id: id("1004"),
      offer_id: id("0012"),
      name: "Adidas",
      category: "Fashion",
      logo: "",
      programmes: [
        {
          offer_id: id("0012"),
          name: "Adidas TH - CPS",
          partner: "Manual link",
          state: "live",
        },
      ],
      main_link: { offer_id: id("0012"), name: "Adidas TH - CPS" },
      customer_rate: 7,
      status: "live",
      worldwide: false,
      top_brand: true,
    });
  });

  it("a live brand with two live programmes and no pick has no main link and no rate", () => {
    expect(rowNamed("TH", "Zalora")).toMatchObject({
      kind: "brand",
      status: "live",
      main_link: null,
      customer_rate: null,
      top_brand: false,
      programmes: [
        {
          offer_id: id("0017"),
          name: "Zalora TH - App",
          partner: "AccessTrade",
          state: "live",
        },
        {
          offer_id: id("0016"),
          name: "Zalora TH - CPS",
          partner: "Involve Asia",
          state: "live",
        },
      ],
    });
  });

  it("a worldwide brand shows in every country with its picked link first", () => {
    const agoda = {
      kind: "brand",
      brand_id: id("1003"),
      offer_id: null,
      name: "Agoda",
      category: "Travel",
      logo: "",
      programmes: [
        {
          offer_id: id("0010"),
          name: "Agoda - Hotels",
          partner: "Impact",
          state: "live",
        },
        {
          offer_id: id("0009"),
          name: "Agoda - CPS",
          partner: "Optimise",
          state: "live",
        },
      ],
      main_link: { offer_id: id("0010"), name: "Agoda - Hotels" },
      customer_rate: 6,
      status: "live",
      worldwide: true,
      top_brand: false,
    };
    expect(rowNamed("TH", "Agoda")).toEqual(agoda);
    expect(rowNamed("SG", "Agoda")).toEqual(agoda);
    expect(names({ country: "GLOBAL" })).toEqual(["Agoda"]);
    expect(names({ country: "international" })).toEqual(["Agoda"]);
  });

  it("the Top brand flag comes from any link of the brand, in any country", () => {
    expect(names({ country: "SG" })).toEqual(["Agoda", "Shopee"]);
    expect(rowNamed("SG", "Shopee")).toMatchObject({
      programmes: [
        {
          offer_id: id("0015"),
          name: "Shopee SG - CPS",
          partner: "Involve Asia",
          state: "live",
        },
      ],
      main_link: { offer_id: id("0015"), name: "Shopee SG - CPS" },
      customer_rate: 3.2,
      top_brand: true,
    });
  });

  it("reads a country in any case and refuses one it cannot read with the API's words", () => {
    expect(names({ country: "th" })).toEqual(TH_A_TO_Z);
    expect(names({ country: " TH " })).toEqual(TH_A_TO_Z);
    expect(answer(call("GET", LIST, { country: "XYZ" })).body).toEqual(
      apiError(
        400,
        ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE,
        "/admin/brand-pages?country=[redacted]",
      ),
    );
    expect(answer(call("GET", LIST, { country: "1x" })).status).toBe(400);
    expect(answer(call("GET", LIST, { country: "x".repeat(40) })).body).toEqual(
      apiError(
        400,
        ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE,
        "/admin/brand-pages?country=[redacted]",
      ),
    );
    expect(answer(call("GET", LIST, { country: "x".repeat(41) })).body).toEqual(
      apiError(
        400,
        "country must be shorter than or equal to 40 characters",
        "/admin/brand-pages?country=[redacted]",
      ),
    );
  });

  it("a missing or blank country answers the pipe's words in the order it reports them", () => {
    expect(answer(call("GET", LIST)).body).toEqual(
      apiError(400, MISSING_COUNTRY, "/admin/brand-pages"),
    );
    expect(answer(call("GET", LIST, { country: "" })).body).toEqual(
      apiError(
        400,
        "country should not be empty",
        "/admin/brand-pages?country=[redacted]",
      ),
    );
  });

  it("the Waiting for review and Paused frames keep rows with a programme in that state", () => {
    expect(names({ country: "TH", state: "pending_review" })).toEqual([
      "Central",
      "Shopee",
    ]);
    expect(names({ country: "TH", state: "hidden_by_partner" })).toEqual([
      "Central",
      "Shopee",
    ]);
    expect(names({ country: "TH", state: "rejected" })).toEqual(["Lazada"]);
    expect(names({ country: "TH", state: "cashback_not_allowed" })).toEqual([
      "Shopee",
    ]);
  });

  it("the partner filter keeps rows with a programme from that partner", () => {
    expect(names({ country: "TH", partner: "optimise" })).toEqual([
      "Agoda",
      "Central",
      "Shopee",
    ]);
    expect(names({ country: "TH", partner: "accesstrade" })).toEqual([
      "Lazada",
      "Shopee",
      "Zalora",
    ]);
    expect(names({ country: "TH", partner: "manual" })).toEqual(["Adidas"]);
    expect(names({ country: "TH", partner: "impact" })).toEqual(["Agoda"]);
  });

  it("each filter narrows on its own, beside today's filters", () => {
    expect(
      names({ country: "TH", status: "inactive", state: "pending_review" }),
    ).toEqual(["Central"]);
    expect(names({ country: "TH", multi: "true" })).toEqual([
      "Agoda",
      "Central",
      "Lazada",
      "Shopee",
      "Zalora",
    ]);
    expect(names({ country: "TH", status: "inactive" })).toEqual([
      "Banana IT",
      "Central",
    ]);
    expect(names({ country: "TH", search: " AccessTrade " })).toEqual([
      "Lazada",
      "Shopee",
      "Zalora",
    ]);
    expect(names({ country: "TH", search: "hotels" })).toEqual(["Agoda"]);
  });

  it("sort=live_rate puts live rows by the higher rate first, a live row with no rate next, then the rest A to Z", () => {
    expect(names({ country: "TH", sort: "live_rate" })).toEqual([
      "Shopee",
      "Lazada",
      "Adidas",
      "Agoda",
      "Zalora",
      "Banana IT",
      "Central",
    ]);
    expect(names({ country: "TH", sort: "name" })).toEqual(TH_A_TO_Z);
  });

  it("pages after the filters and the sort", () => {
    const body = list({ country: "TH", limit: "2", page: "2" });
    expect(body.data.map((row) => row.name)).toEqual(["Banana IT", "Central"]);
    expect(body).toMatchObject({ page: 2, limit: 2, total: 7, totalPages: 4 });
  });

  it("refuses values outside the lists in the DTO's order, the new keys after today's", () => {
    const query = {
      country: "TH",
      sort: "rate",
      partner: "lazada",
      state: "paused",
      multi: "yes",
    };
    expect(answer(call("GET", LIST, query)).body).toEqual(
      apiError(
        400,
        OUTSIDE_THE_LISTS,
        "/admin/brand-pages?country=[redacted]&sort=[redacted]&partner=[redacted]&state=[redacted]&multi=[redacted]",
      ),
    );
    expect(
      answer(call("GET", LIST, { country: "TH", status: "paused" })).body,
    ).toEqual(
      apiError(
        400,
        "status must be one of the following values: live, inactive",
        "/admin/brand-pages?country=[redacted]&status=[redacted]",
      ),
    );
  });

  it("page and limit follow the DTO's bounds, as the pipe reports them", () => {
    const message = (query: Record<string, string>) =>
      (
        answer(call("GET", LIST, { country: "TH", ...query })).body as {
          message: string;
        }
      ).message;
    expect(list({ country: "TH", limit: "100" })).toMatchObject({
      limit: 100,
      total: 7,
    });
    expect(list({ country: "TH", page: "100000" })).toMatchObject({
      page: 100000,
      total: 7,
      data: [],
    });
    expect(message({ limit: "101" })).toBe(
      "limit must not be greater than 100",
    );
    expect(message({ page: "100001" })).toBe(
      "page must not be greater than 100000",
    );
    expect(message({ page: "0" })).toBe("page must not be less than 1");
    expect(message({ limit: "2.5" })).toBe("limit must be an integer number");
    expect(message({ page: "abc" })).toBe(
      "page must not be greater than 100000, page must not be less than 1, page must be an integer number",
    );
  });

  it("a search over 100 characters is refused, and 100 emoji are 100 characters", () => {
    expect(
      answer(call("GET", LIST, { country: "TH", search: "a".repeat(101) }))
        .body,
    ).toEqual(
      apiError(
        400,
        "search must be shorter than or equal to 100 characters",
        "/admin/brand-pages?country=[redacted]&search=[redacted]",
      ),
    );
    expect(list({ country: "TH", search: EMOJI.repeat(100) }).total).toBe(0);
  });

  it("joins several keys' words in the DTO's order: country, search, multi, status, page, limit", () => {
    expect(
      answer(call("GET", LIST, { search: "a".repeat(101), limit: "0" })).body,
    ).toEqual(
      apiError(
        400,
        `${MISSING_COUNTRY}, search must be shorter than or equal to 100 characters, limit must not be less than 1`,
        "/admin/brand-pages?search=[redacted]&limit=[redacted]",
      ),
    );
    expect(
      answer(call("GET", LIST, { country: "TH", status: "x", page: "0" })).body,
    ).toEqual(
      apiError(
        400,
        "status must be one of the following values: live, inactive, page must not be less than 1",
        "/admin/brand-pages?country=[redacted]&status=[redacted]&page=[redacted]",
      ),
    );
    expect(
      answer(call("GET", LIST, { country: "TH", multi: "yes", status: "x" }))
        .body,
    ).toEqual(
      apiError(
        400,
        "multi must be one of the following values: true, false, status must be one of the following values: live, inactive",
        "/admin/brand-pages?country=[redacted]&multi=[redacted]&status=[redacted]",
      ),
    );
    expect(
      answer(call("GET", LIST, { country: "TH", page: "0", limit: "0" })).body,
    ).toEqual(
      apiError(
        400,
        "page must not be less than 1, limit must not be less than 1",
        "/admin/brand-pages?country=[redacted]&page=[redacted]&limit=[redacted]",
      ),
    );
  });

  it("a variation selector counts as nothing only right after a character, as validator's isLength", () => {
    const heart = String.fromCharCode(0x2764, 0xfe0f);
    const tooLong = apiError(
      400,
      "search must be shorter than or equal to 100 characters",
      "/admin/brand-pages?country=[redacted]&search=[redacted]",
    );
    expect(list({ country: "TH", search: heart.repeat(100) }).total).toBe(0);
    expect(
      answer(call("GET", LIST, { country: "TH", search: heart.repeat(101) }))
        .body,
    ).toEqual(tooLong);
    // Only the first selector follows a character; the other 100 count.
    const trailing = `a${String.fromCharCode(0xfe0f).repeat(101)}`;
    expect(
      answer(call("GET", LIST, { country: "TH", search: trailing })).body,
    ).toEqual(tooLong);
  });
});

describe("Brands list summary (#3971)", () => {
  it("counts every row and programme of one country, with a count per country tab", () => {
    const result = answer(call("GET", SUMMARY, { country: "TH" }));
    expect(result.status).toBe(200);
    expect(Object.keys(result.body as object)).toEqual(["summary"]);
    const block = summary("TH");
    expect(block.counts).toEqual({
      brands_live: 5,
      brands_inactive: 2,
      programs_live: 8,
      programs_inactive: 2,
      programs_hidden_by_partner: 2,
      programs_pending_review: 2,
      programs_rejected: 1,
      programs_cashback_not_allowed: 1,
    });
    expect(block.totals).toEqual({});
    expect(block.items).toEqual({
      GLOBAL: { counts: { brands: 1 } },
      SG: { counts: { brands: 2 } },
      TH: { counts: { brands: 7 } },
    });
    expect(new Date(block.asOf).toISOString()).toBe(block.asOf);
  });

  it("Singapore and the worldwide tab count their own rows", () => {
    expect(summary("SG").counts).toEqual({
      ...ZERO_COUNTS,
      brands_live: 2,
      programs_live: 3,
    });
    expect(summary("GLOBAL").counts).toEqual({
      ...ZERO_COUNTS,
      brands_live: 1,
      programs_live: 2,
    });
  });

  it("each country's count is the list's total for that country", () => {
    for (const [country, item] of Object.entries(summary("TH").items)) {
      expect(list({ country }).total, country).toBe(item.counts.brands);
    }
  });

  it("reads the country as the list does", () => {
    expect(answer(call("GET", SUMMARY, { country: "XYZ" })).body).toEqual(
      apiError(
        400,
        ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE,
        "/admin/brand-pages/summary?country=[redacted]",
      ),
    );
    expect(answer(call("GET", SUMMARY)).body).toEqual(
      apiError(400, MISSING_COUNTRY, "/admin/brand-pages/summary"),
    );
  });
});

describe("category order (BE-16, #4216)", () => {
  it("lists the categories oldest first until an order is saved", () => {
    expect(categoryIds()).toEqual(FIXTURE_CATEGORIES);
  });

  it("saves an order, and the admin list and its search follow it", () => {
    const order = ["cat3", "cat1", "cat5", "cat2", "cat4"];
    const saved = saveOrder(order);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ order });
    expect(categoryIds()).toEqual(order);
    expect(categoryIds({ search: "A" })).toEqual(["cat5", "cat2", "cat4"]);
  });

  it("a category created after the save follows the saved ones, and the next save must name it", async () => {
    const order = ["cat5", "cat4", "cat3", "cat2", "cat1"];
    expect(saveOrder(order).status).toBe(200);
    const created = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "create-category"],
      searchParams: new URLSearchParams(),
      body: { name: "Pets" },
      role: "super_admin",
    });
    expect(created.status).toBe(200);
    const pets = (created.body as { _id: string })._id;
    expect(categoryIds()).toEqual([...order, pets]);
    expect(saveOrder(order).body).toEqual(
      apiError(
        409,
        ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE,
        "/admin/category-order",
      ),
    );
    expect(saveOrder([pets, ...order]).status).toBe(200);
    expect(categoryIds()).toEqual([pets, ...order]);
  });

  it("refuses an order that is not exactly the categories shown, and saves nothing", () => {
    const wrong = [
      ["cat1", "cat1", "cat2", "cat3", "cat4"],
      ["cat1", "cat2", "cat3", "cat4", "cat9"],
      ["cat1", "cat2", "cat3", "cat4"],
    ];
    for (const order of wrong) {
      expect(saveOrder(order).body, order.join(",")).toEqual(
        apiError(
          409,
          ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE,
          "/admin/category-order",
        ),
      );
    }
    expect(categoryIds()).toEqual(FIXTURE_CATEGORIES);
  });

  it("a body without a list answers the pipe's words in the order it reports them", () => {
    const refusal = (body: unknown) =>
      answer(call("PUT", ORDER, {}, body)).body;
    expect(refusal({})).toEqual(
      apiError(
        400,
        "each value in order must be a string, order should not be empty, order must be an array",
        "/admin/category-order",
      ),
    );
    expect(refusal({ order: [] })).toEqual(
      apiError(400, "order should not be empty", "/admin/category-order"),
    );
    expect(refusal({ order: "cat1" })).toEqual(
      apiError(
        400,
        "order should not be empty, order must be an array",
        "/admin/category-order",
      ),
    );
    expect(refusal({ order: ["cat1", 2] })).toEqual(
      apiError(
        400,
        "each value in order must be a string",
        "/admin/category-order",
      ),
    );
  });

  it("only support and up save the order, as the API's @Roles", () => {
    expect(saveOrder(FIXTURE_CATEGORIES, "viewer").body).toEqual(
      apiError(403, FORBIDDEN, "/admin/category-order"),
    );
    expect(saveOrder(FIXTURE_CATEGORIES, "accountant").status).toBe(403);
    expect(saveOrder(FIXTURE_CATEGORIES, "editor").status).toBe(200);
  });

  it("the category search ignores case on the name, as the API's $options: 'i'", () => {
    expect(categoryIds({ search: "f" })).toEqual(["cat3", "cat4"]);
  });

  it("a custom role saves the order only with brands:manage, as @RequirePermission", () => {
    const manager = createRole({
      label: "Brand Manager",
      permissions: ["brands:view", "brands:manage"],
    });
    const reader = createRole({
      label: "Brand Reader",
      permissions: ["brands:view"],
    });
    expect(saveOrder(FIXTURE_CATEGORIES, manager.id).status).toBe(200);
    expect(saveOrder(FIXTURE_CATEGORIES, reader.id).body).toEqual(
      apiError(403, FORBIDDEN, "/admin/category-order"),
    );
  });

  it("leaves the public category list to mockApiCore", () => {
    expect(call("GET", "offer/get-category/list")).toBeNull();
  });
});

describe("fixture switch (NEXT_PUBLIC_ADMIN_V2_MOCK)", () => {
  it("empty: no rows, zero counts, no categories, and the order write ignores it", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:empty");
    expect(list({ country: "TH" })).toEqual({
      data: [],
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 0,
    });
    const block = summary("TH");
    expect(block.counts).toEqual(ZERO_COUNTS);
    expect(block.items).toEqual({});
    expect(categoryIds()).toEqual([]);
    expect(saveOrder(FIXTURE_CATEGORIES).status).toBe(200);
  });

  it("error: 500 in the API's envelope on every route", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path] of [
      ["GET", LIST],
      ["GET", SUMMARY],
      ["GET", CATEGORIES],
      ["PUT", ORDER],
    ]) {
      expect(answer(call(method, path)).body, path).toEqual(
        apiError(500, INTERNAL_MESSAGE, `/${path}`),
      );
    }
  });

  it("refused: each route answers its own words", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    expect(answer(call("GET", LIST)).body).toEqual(
      apiError(403, OUT_OF_MARKETS, "/admin/brand-pages"),
    );
    expect(answer(call("GET", SUMMARY)).body).toEqual(
      apiError(403, OUT_OF_MARKETS, "/admin/brand-pages/summary"),
    );
    expect(answer(call("GET", CATEGORIES)).body).toEqual(
      apiError(403, FORBIDDEN, "/offer/admin/category/list"),
    );
    expect(
      answer(call("PUT", ORDER, {}, { order: FIXTURE_CATEGORIES })).body,
    ).toEqual(apiError(403, COUNTRY_TEAM, "/admin/category-order"));
  });

  it("an exact key wins over *, and an error path keeps only the query names", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error,brand-list:empty");
    expect(list({ country: "TH", search: "x" }).total).toBe(0);
    expect(answer(call("GET", SUMMARY, { country: "TH" })).body).toEqual(
      apiError(
        500,
        INTERNAL_MESSAGE,
        "/admin/brand-pages/summary?country=[redacted]",
      ),
    );
  });

  it("routes it does not own fall through", () => {
    expect(call("GET", "admin/brand-pages/b1/TH")).toBeNull();
    expect(call("PATCH", "admin/brand-pages/b1/TH", {}, {})).toBeNull();
    expect(call("POST", ORDER, {}, { order: [] })).toBeNull();
    expect(call("GET", "offer/admin/category/list/summary")).toBeNull();
  });
});

describe("brand switch (#3981)", () => {
  const SHOPEE = id("1001");
  const SWITCH = `brand/${SHOPEE}/switch`;
  const REASON_REQUIRED = "Say why the brand is switched off.";
  const flip = (body: unknown, role = "super_admin") =>
    answer(call("PATCH", SWITCH, {}, body, role));

  it("switches a brand off with the trimmed reason, then on again with the same programs", () => {
    const off = flip({ on: false, reason: "  Partner contract paused  " });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body).toEqual({
      id: SHOPEE,
      on: false,
      programs: expect.any(Number),
      switched_off: {
        reason: "Partner contract paused",
        by: expect.any(String),
        at: expect.any(String),
        program_count: (off.body as { programs: number }).programs,
      },
    });
    expect((off.body as { programs: number }).programs).toBeGreaterThan(0);

    const on = flip({ on: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body).toEqual({
      id: SHOPEE,
      on: true,
      programs: (off.body as { programs: number }).programs,
      switched_off: null,
    });
  });

  it("asks why before it switches off, in the API's words", () => {
    // A missing reason answers every check the pipe runs on it, in its order.
    expect(flip({ on: false })).toEqual({
      status: 400,
      body: apiError(
        400,
        `reason must be shorter than or equal to 500 characters, ${REASON_REQUIRED}, reason must be a string`,
        `/${SWITCH}`,
      ),
    });
    for (const body of [
      { on: false, reason: "" },
      { on: false, reason: "   " },
    ]) {
      expect(flip(body), JSON.stringify(body)).toEqual({
        status: 400,
        body: apiError(400, REASON_REQUIRED, `/${SWITCH}`),
      });
    }
    expect(flip({ on: false, reason: "x".repeat(501) })).toEqual({
      status: 400,
      body: apiError(
        400,
        "reason must be shorter than or equal to 500 characters",
        `/${SWITCH}`,
      ),
    });
    expect(flip({ on: "false", reason: "Paused" }).status).toBe(400);
  });

  it("refuses a second switch-off, and a switch-on of a brand that is on, as the API", () => {
    expect(flip({ on: true })).toEqual({
      status: 409,
      body: apiError(409, "Shopee is already on.", `/${SWITCH}`),
    });
    expect(flip({ on: false, reason: "Paused" }).status).toBe(200);
    expect(flip({ on: false, reason: "Again" })).toEqual({
      status: 409,
      body: apiError(409, "Shopee is already switched off.", `/${SWITCH}`),
    });
  });

  it("an unknown brand is 404", () => {
    const path = `brand/${id("9999")}/switch`;
    expect(
      answer(call("PATCH", path, {}, { on: false, reason: "Paused" })),
    ).toEqual({
      status: 404,
      body: apiError(404, "Brand not found.", `/${path}`),
    });
  });

  it("only support and up with brands:manage switch, as the API's @Roles and @RequirePermission", () => {
    for (const role of ["viewer", "accountant"]) {
      expect(flip({ on: false, reason: "Paused" }, role), role).toEqual({
        status: 403,
        body: apiError(403, FORBIDDEN, `/${SWITCH}`),
      });
    }
    const reader = createRole({
      label: "Brand Reader",
      permissions: ["brands:view"],
    });
    expect(flip({ on: false, reason: "Paused" }, reader.id).status).toBe(403);
    expect(flip({ on: false, reason: "Paused" }, "editor").status).toBe(200);
  });

  it("forgets every switch on reset", () => {
    expect(flip({ on: false, reason: "Paused" }).status).toBe(200);
    __resetMockAdminV2BrandsMarketingForTest();
    expect(flip({ on: false, reason: "Paused" }).status).toBe(200);
  });

  it("draws the error and refused states", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "brand-switch:refused");
    expect(flip({ on: false, reason: "Paused" })).toEqual({
      status: 403,
      body: apiError(403, OUT_OF_MARKETS, `/${SWITCH}`),
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "brand-switch:error");
    expect(flip({ on: false, reason: "Paused" })).toEqual({
      status: 500,
      body: apiError(500, INTERNAL_MESSAGE, `/${SWITCH}`),
    });
  });

  it("answers the brand read (#5705) and leaves the brand's other writes to mockApiCore", () => {
    expect(call("GET", `brand/${SHOPEE}`)?.status).toBe(200);
    expect(call("DELETE", `brand/${SHOPEE}`)).toBeNull();
    expect(
      call("PATCH", `brand/${SHOPEE}`, {}, { brand_name: "x" }),
    ).toBeNull();
  });
});

describe("Find campaign (#3890)", () => {
  const FIND = "admin/find-campaign";
  const involveLink = "https://invl.me/aff_c?offer_id=4242";

  function find(body: unknown, role = "super_admin"): MockApiResult {
    return answer(call("POST", FIND, {}, body, role));
  }

  it("matches a stored Involve link when the paste carries extra tracking params", () => {
    expect(
      find({
        partner: "involve",
        link: `${involveLink}&aff_sub=user_id:99`,
      }).body,
    ).toMatchObject({
      status: "found",
      campaign_id: "4242",
      name: "Shopee TH - CPS",
      cashback_rule: "allowed",
    });
  });

  it("does not match another campaign's link", () => {
    expect(
      find({
        partner: "involve",
        link: "https://invl.me/aff_c?offer_id=9999",
      }).body,
    ).toEqual({
      status: "not_found",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
    });
  });

  it("leaves AccessTrade countries, days and cashback empty", () => {
    expect(
      find({
        partner: "accesstrade",
        link: "https://atth.me/x?mcn=9001&uid=1",
      }).body,
    ).toMatchObject({
      status: "found",
      campaign_id: "9001",
      countries: [],
      tracking_days: null,
      confirm_days: null,
      cashback_rule: null,
      cashback_rule_note: null,
    });
  });

  it("answers not_supported for Impact", () => {
    expect(
      find({
        partner: "impact",
        link: "https://sjv.io/c/1",
      }).body,
    ).toEqual({
      status: "not_supported",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
    });
  });

  it("says so when Optimise cashback is unavailable", () => {
    expect(
      find({
        partner: "optimise",
        link: "https://omgt1.com/c/1001?cashback_unavailable=1",
      }).body,
    ).toMatchObject({
      status: "found",
      campaign_id: "1001",
      cashback_rule: null,
      cashback_rule_note: ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
    });
  });

  it("refuses a viewer without brands:manage", () => {
    expect(find({ partner: "involve", link: involveLink }, "viewer")).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, `/${FIND}`),
    });
  });

  it("draws empty as not_found", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "find-campaign:empty");
    expect(find({ partner: "involve", link: involveLink }).body).toEqual({
      status: "not_found",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
    });
  });

  it("names the program, brand and country that already hold a link (#5486, board 4D), as the brand list fixtures do", () => {
    const answer = find({
      partner: "involve",
      link: "https://invl.me/aff_c?offer_id=5031&aff_sub=1",
    }).body as Record<string, unknown>;
    expect(answer).toMatchObject({
      status: "found",
      name: "Shopee TH - CPS",
      campaign_id: "5031",
      tracking_model: "CPS",
      currency: "THB",
      category: "Marketplace",
    });
    expect(answer).not.toHaveProperty("max_cap");
    expect(answer.owner).toEqual({
      in_your_markets: true,
      program_id: id("0001"),
      program_name: "Shopee TH - CPS",
      brand: { id: id("1001"), name: "Shopee" },
      countries: ["TH"],
      is_worldwide: false,
    });
    // View opens the same program the Brands list shows under Shopee.
    const shopee = rowNamed("TH", "Shopee");
    expect(shopee, "Shopee is on the Thailand list").toBeDefined();
    expect(shopee!.brand_id).toBe(id("1001"));
    const programmes = shopee!.programmes as Array<{
      offer_id: string;
      name: string;
    }>;
    expect(
      programmes.find((programme) => programme.offer_id === id("0001"))?.name,
    ).toBe("Shopee TH - CPS");
  });

  it("says a link is taken, naming no program or brand, when its program is outside the admin's markets (#5486)", () => {
    const answer = find({
      partner: "involve",
      link: "https://invl.me/aff_c?offer_id=6060",
    }).body as Record<string, unknown>;
    // Only what the partner gave (#5486 review): no countries, category or
    // cap from our program, and the partner's own name.
    expect(answer).toEqual({
      status: "found",
      name: "Shopee SG - CPS",
      campaign_id: "6060",
      rate: "Up to 9%",
      countries: [],
      approved: true,
      tracking_days: 7,
      confirm_days: 45,
      cashback_rule: "allowed",
      cashback_rule_note: null,
      tracking_model: "CPS",
      currency: "SGD",
      owner: { in_your_markets: false },
    });
  });

  it("gives a free link no owner, and leaves out each partner field the partner did not give (#5486)", () => {
    const involve = find({ partner: "involve", link: involveLink })
      .body as Record<string, unknown>;
    expect(involve).toMatchObject({
      tracking_model: "CPS",
      currency: "THB",
    });
    // A free synced row rarely holds a category or cap: both are stored on
    // our program row, not sent by the partner's feed (#5486 review).
    for (const key of ["owner", "max_cap", "category"]) {
      expect(involve).not.toHaveProperty(key);
    }

    const accesstrade = find({
      partner: "accesstrade",
      link: "https://atth.me/x?mcn=9001",
    }).body as Record<string, unknown>;
    expect(accesstrade).toMatchObject({
      tracking_model: "CPA_SALES",
      currency: "THB",
    });
    for (const key of ["owner", "max_cap", "category"]) {
      expect(accesstrade).not.toHaveProperty(key);
    }

    const optimise = find({
      partner: "optimise",
      link: "https://omgt1.com/c/1001",
    }).body as Record<string, unknown>;
    expect(optimise).toMatchObject({ tracking_model: "percentage" });
    for (const key of ["owner", "max_cap", "currency", "category"]) {
      expect(optimise).not.toHaveProperty(key);
    }
  });
});

describe("Brand match per country (#5486 slice B)", () => {
  const MATCH = "admin/brand-match";
  const SHOPEE_PROGRAM = {
    brand_id: id("1001"),
    name: "Shopee",
    logo: "",
    reason: "same_name_and_website",
    recommended: true,
    switched_off: false,
    joinable: true,
  };

  function match(body: unknown, role = "super_admin"): MockApiResult {
    return answer(call("POST", MATCH, {}, body, role));
  }

  function countries(body: unknown) {
    const result = match(body);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const matched = result.body as {
      status: string;
      countries: Array<{
        country: string;
        in_your_markets: boolean;
        candidates?: Array<Record<string, unknown>>;
      }>;
    };
    expect(matched.status).toBe("matched");
    return matched.countries;
  }

  it("board 4B: the Shopee link in Thailand, Singapore and Malaysia recommends Shopee in each, from the Brands list seed", () => {
    const result = match({ partner: "involve", campaign_id: "7208" });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      status: "matched",
      from: {
        name: "Shopee",
        websites: ["shopee.co.th"],
        countries: ["TH", "SG", "MY"],
      },
      countries: [
        {
          country: "TH",
          in_your_markets: true,
          candidates: [
            {
              ...SHOPEE_PROGRAM,
              country: "TH",
              programs_in_country: 6,
              partners_in_country: ["Involve Asia", "AccessTrade", "Optimise"],
            },
          ],
        },
        {
          country: "SG",
          in_your_markets: true,
          candidates: [
            {
              ...SHOPEE_PROGRAM,
              country: "SG",
              programs_in_country: 1,
              partners_in_country: ["Involve Asia"],
            },
          ],
        },
        {
          // Add to Shopee: a new country for Shopee.
          country: "MY",
          in_your_markets: true,
          candidates: [
            {
              ...SHOPEE_PROGRAM,
              country: "MY",
              programs_in_country: 0,
              partners_in_country: [],
            },
          ],
        },
      ],
    });
    // The programs counted are the ones the Brands list shows under Shopee.
    const shopee = rowNamed("TH", "Shopee");
    expect((shopee!.programmes as unknown[]).length).toBe(6);
  });

  it("Find returns the same campaign: link 7208 is found, free, in the three countries", () => {
    const found = answer(
      call(
        "POST",
        "admin/find-campaign",
        {},
        {
          partner: "involve",
          link: "https://invl.me/cl007208",
        },
      ),
    ).body as Record<string, unknown>;
    expect(found).toMatchObject({
      status: "found",
      campaign_id: "7208",
      name: "Shopee - CPS",
      countries: ["TH", "SG", "MY"],
    });
    expect(found).not.toHaveProperty("owner");
  });

  it("board 4E: a typed name close to Shopee lists it as a similar name, never Recommended", () => {
    const th = countries({
      partner: "involve",
      campaign_id: "7208",
      name: "Shopee Mall",
    })[0];
    expect(th.candidates).toEqual([
      expect.objectContaining({
        brand_id: id("1001"),
        reason: "similar_name",
        recommended: false,
      }),
    ]);
  });

  it("board 4F: the typed name Shopee says, per country, where Shopee already is", () => {
    const all = countries({
      partner: "involve",
      campaign_id: "7208",
      name: "  Shopee ",
    });
    expect(
      all.map((entry) => [
        entry.country,
        entry.candidates?.[0]?.programs_in_country,
      ]),
    ).toEqual([
      ["TH", 6],
      ["SG", 1],
      ["MY", 0],
    ]);
  });

  it("typed websites replace the campaign's; another site makes it a similar name", () => {
    const th = countries({
      partner: "involve",
      campaign_id: "7208",
      name: "Shopee",
      websites: ["shopee-deals.example.com"],
    })[0];
    expect(th.candidates?.[0]).toMatchObject({
      reason: "similar_name",
      recommended: false,
    });
  });

  it("a country outside the admin's markets names no brand", () => {
    const all = countries({ partner: "involve", campaign_id: "7300" });
    expect(all).toEqual([
      {
        country: "TH",
        in_your_markets: true,
        candidates: [
          expect.objectContaining({
            brand_id: id("1006"),
            name: "Zalora",
            recommended: true,
            programs_in_country: 2,
            partners_in_country: ["Involve Asia", "AccessTrade"],
          }),
        ],
      },
      { country: "ID", in_your_markets: false },
    ]);
  });

  it("no match: the Optimise campaign has no brand of ours", () => {
    expect(countries({ partner: "optimise", campaign_id: "1001" })).toEqual([
      { country: "TH", in_your_markets: true, candidates: [] },
    ]);
  });

  it("a switched-off brand is flagged and never Recommended", () => {
    answer(
      call(
        "PATCH",
        `brand/${id("1001")}/switch`,
        {},
        {
          on: false,
          reason: "Paused",
        },
      ),
    );
    const th = countries({ partner: "involve", campaign_id: "4242" })[0];
    expect(th.candidates).toEqual([
      expect.objectContaining({
        brand_id: id("1001"),
        reason: "same_name_and_website",
        switched_off: true,
        recommended: false,
      }),
    ]);
  });

  it("a link already in a brand answers already_added, inside or outside the admin's markets", () => {
    for (const campaign_id of ["5031", "6060"]) {
      expect(match({ partner: "involve", campaign_id }).body).toEqual({
        status: "already_added",
        message: ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
      });
    }
  });

  it("an unknown campaign answers not_found in Find's words", () => {
    expect(match({ partner: "involve", campaign_id: "9999" }).body).toEqual({
      status: "not_found",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
    });
  });

  it("refuses a bad body with the API's messages, in the pipe's order", () => {
    expect(
      match({ partner: "impact", campaign_id: 7208, name: 5, websites: "x" }),
    ).toEqual({
      status: 400,
      body: apiError(
        400,
        [
          "partner must be one of the following values: involve, accesstrade, optimise",
          ADMIN_V2_BRAND_MATCH_BAD_CAMPAIGN_ID_MESSAGE,
          "name must be shorter than or equal to 120 characters",
          "name must be a string",
          "websites must contain no more than 20 elements",
          "websites must be an array",
        ].join(", "),
        `/${MATCH}`,
      ),
    });
    expect(
      match({
        partner: "involve",
        campaign_id: "1",
        name: "  ",
        websites: [7],
        extra: true,
      }),
    ).toEqual({
      status: 400,
      body: apiError(
        400,
        [
          "property extra should not exist",
          "name should not be empty",
          "each value in websites must be shorter than or equal to 253 characters",
          "each value in websites must be a string",
        ].join(", "),
        `/${MATCH}`,
      ),
    });
  });

  it("refuses websites null with the API's words (#5486 slice B review)", () => {
    expect(
      match({ partner: "involve", campaign_id: "7208", websites: null }),
    ).toEqual({
      status: 400,
      body: apiError(
        400,
        [
          "each value in websites must be shorter than or equal to 253 characters",
          "each value in websites must be a string",
          "websites must contain no more than 20 elements",
          "websites must be an array",
        ].join(", "),
        `/${MATCH}`,
      ),
    });
  });

  it("refuses a typed website that is not a shop website", () => {
    expect(
      match({
        partner: "involve",
        campaign_id: "7208",
        name: "Shopee",
        websites: ["invl.me"],
      }),
    ).toEqual({
      status: 400,
      body: apiError(
        400,
        ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE,
        `/${MATCH}`,
      ),
    });
  });

  it("refuses a viewer without brands:manage", () => {
    expect(
      match({ partner: "involve", campaign_id: "7208" }, "viewer"),
    ).toEqual({
      status: 403,
      body: apiError(403, FORBIDDEN, `/${MATCH}`),
    });
  });

  it("draws empty as no brand matching, every country kept", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "brand-match:empty");
    expect(countries({ partner: "involve", campaign_id: "7300" })).toEqual([
      { country: "TH", in_your_markets: true, candidates: [] },
      { country: "ID", in_your_markets: false },
    ]);
  });

  it("goes through mockApiCore with the brands:manage permission", async () => {
    const editor = await handleMockApiRequest({
      method: "POST",
      path: MATCH.split("/"),
      searchParams: new URLSearchParams(),
      body: { partner: "involve", campaign_id: "4242" },
      role: "editor",
    });
    expect(editor.status).toBe(200);
    const viewer = await handleMockApiRequest({
      method: "POST",
      path: MATCH.split("/"),
      searchParams: new URLSearchParams(),
      body: { partner: "involve", campaign_id: "4242" },
      role: "viewer",
    });
    expect(viewer.status).toBe(403);
  });
});

describe("Brand join with Undo (#5486 slice C)", () => {
  const JOIN = "admin/brand-join";
  const SHOPEE = id("1001");
  const LAZADA = id("1002");
  const picks = (brand: string, ...countries: string[]) =>
    countries.map((country) => ({ country, brand_id: brand }));
  const BODY = {
    partner: "involve",
    campaign_id: "7208",
    picks: picks(SHOPEE, "TH", "SG", "MY"),
    request_id: "join-12345678",
  };

  function join(body: unknown, role = "super_admin"): MockApiResult {
    return answer(call("POST", JOIN, {}, body, role));
  }
  function undo(undoId: string, role = "super_admin"): MockApiResult {
    return answer(call("POST", `${JOIN}/${undoId}/undo`, {}, undefined, role));
  }
  function refusedWith(
    result: MockApiResult,
    status: number,
    message: string,
    code?: string,
  ) {
    expect(result.status, JSON.stringify(result.body)).toBe(status);
    expect(result.body).toEqual({
      ...apiError(status, message, expect.any(String) as unknown as string),
      ...(code ? { code } : {}),
    });
  }

  it("joins board 4B's Shopee link to Shopee in every country, and answers the undo id", () => {
    const result = join(BODY);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      join: {
        undo_id: "665f0c0ffee00000000e0001",
        request_id: "join-12345678",
        partner: "involve",
        campaign_id: "7208",
        program_id: "665f0c0ffee00000d0007208",
        brand_id: SHOPEE,
        brand_name: "Shopee",
        countries: ["TH", "SG", "MY"],
        status: "joined",
        joined_at: expect.any(String),
        undone_at: null,
      },
      replayed: false,
    });
    // The brand match now says the link was added before.
    const matched = answer(
      call(
        "POST",
        "admin/brand-match",
        {},
        { partner: "involve", campaign_id: "7208" },
      ),
    );
    expect(matched.body).toEqual({
      status: "already_added",
      message: ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
    });
  });

  it("answers a retry with the same request id again, and refuses the id with other picks", () => {
    const first = join(BODY);
    const again = join({ ...BODY, picks: picks(SHOPEE, "MY", "TH", "SG") });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      join: (first.body as { join: unknown }).join,
      replayed: true,
    });
    refusedWith(
      join({ ...BODY, picks: picks(LAZADA, "TH", "SG", "MY") }),
      409,
      ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE,
      "BRAND_JOIN_REQUEST_REUSED",
    );
  });

  it("refuses a second join of a joined link, and frees it on Undo", () => {
    const first = join(BODY);
    const undoId = (first.body as { join: { undo_id: string } }).join.undo_id;
    refusedWith(
      join({ ...BODY, request_id: "join-second-1" }),
      409,
      ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
      "BRAND_JOIN_LINK_HELD",
    );

    const undone = undo(undoId);
    expect(undone.status).toBe(200);
    expect(undone.body).toMatchObject({
      replayed: false,
      join: {
        undo_id: undoId,
        status: "undone",
        undone_at: expect.any(String),
      },
    });
    expect(undo(undoId).body).toMatchObject({
      replayed: true,
      join: { status: "undone" },
    });
    expect(join({ ...BODY, request_id: "join-second-2" }).status).toBe(200);
  });

  it("refuses picks naming different brands in their own words", () => {
    refusedWith(
      join({
        ...BODY,
        picks: [...picks(SHOPEE, "TH", "SG"), ...picks(LAZADA, "MY")],
      }),
      400,
      ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
      "BRAND_JOIN_DIFFERENT_BRANDS",
    );
  });

  it("refuses a country the link does not work in, and a country left out", () => {
    refusedWith(
      join({ ...BODY, picks: picks(SHOPEE, "TH", "SG", "MY", "VN") }),
      400,
      adminV2BrandJoinCountryNotInCampaignMessage("VN"),
      "BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN",
    );
    refusedWith(
      join({ ...BODY, picks: picks(SHOPEE, "SG") }),
      400,
      adminV2BrandJoinCountryLeftOutMessage(["TH", "MY"]),
      "BRAND_JOIN_COUNTRY_LEFT_OUT",
    );
  });

  it("refuses an unknown campaign, a held link and a link outside the markets", () => {
    refusedWith(
      join({ ...BODY, campaign_id: "9999" }),
      404,
      ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE,
      "BRAND_JOIN_CAMPAIGN_NOT_FOUND",
    );
    refusedWith(
      join({ ...BODY, campaign_id: "5031", picks: picks(SHOPEE, "TH") }),
      409,
      ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
      "BRAND_JOIN_LINK_HELD",
    );
    refusedWith(
      join({ ...BODY, campaign_id: "7300", picks: picks(SHOPEE, "TH") }),
      403,
      OUT_OF_MARKETS,
    );
  });

  it("refuses an unknown brand and a switched-off one", () => {
    refusedWith(
      join({ ...BODY, picks: picks(id("9999"), "TH", "SG", "MY") }),
      404,
      ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE,
      "BRAND_JOIN_BRAND_NOT_FOUND",
    );
    expect(
      answer(
        call(
          "PATCH",
          `brand/${SHOPEE}/switch`,
          {},
          { on: false, reason: "Paused" },
        ),
      ).status,
    ).toBe(200);
    refusedWith(
      join(BODY),
      409,
      adminV2BrandJoinBrandSwitchedOffMessage("Shopee"),
      "BRAND_JOIN_BRAND_SWITCHED_OFF",
    );
  });

  it("answers the pipe's 400s for a bad body", () => {
    refusedWith(
      join({ ...BODY, picks: picks(SHOPEE, "TH", "TH") }),
      400,
      ADMIN_V2_BRAND_JOIN_DUPLICATE_COUNTRY_MESSAGE,
    );
    refusedWith(
      join({ ...BODY, picks: [{ country: "th", brand_id: "new" }] }),
      400,
      `picks.0.${ADMIN_V2_BRAND_JOIN_BAD_COUNTRY_MESSAGE}, picks.0.brand_id must be a mongodb id`,
    );
    refusedWith(
      join({ ...BODY, request_id: "short" }),
      400,
      ADMIN_V2_BRAND_JOIN_BAD_REQUEST_ID_MESSAGE,
    );
    refusedWith(
      join({ ...BODY, brand_name: "Shopee" }),
      400,
      "property brand_name should not exist",
    );
  });

  it("answers Undo of an unknown or malformed id", () => {
    refusedWith(undo("nope"), 400, ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE);
    refusedWith(
      undo("665f0c0ffee00000000e9999"),
      404,
      ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE,
      "BRAND_JOIN_NOT_FOUND",
    );
  });

  it("draws the lost races with conflict, after the body checks and replays", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "brand-join:conflict");
    refusedWith(
      join(BODY),
      409,
      ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
      "BRAND_JOIN_CHANGED",
    );
    vi.unstubAllEnvs();
    const first = join(BODY);
    const undoId = (first.body as { join: { undo_id: string } }).join.undo_id;
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_V2_MOCK",
      "brand-join:conflict,brand-join-undo:conflict",
    );
    // A replay still answers the first join.
    expect(join(BODY).status).toBe(200);
    refusedWith(
      undo(undoId),
      409,
      ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE,
      "BRAND_JOIN_UNDO_CHANGED",
    );
  });

  it("is Super Admin only, through mockApiCore too", async () => {
    refusedWith(join(BODY, "admin"), 403, FORBIDDEN);
    refusedWith(undo("665f0c0ffee00000000e0001", "editor"), 403, FORBIDDEN);
    // A custom role holding brands:manage is refused too: no permission
    // lowers the bar.
    const brandEditor = createRole({
      label: "Brand editor",
      permissions: ["brands:manage"],
    });
    refusedWith(join(BODY, brandEditor.id), 403, FORBIDDEN);
    const viaCore = await handleMockApiRequest({
      method: "POST",
      path: JOIN.split("/"),
      searchParams: new URLSearchParams(),
      body: BODY,
      role: "admin",
    });
    expect(viaCore.status).toBe(403);
    const owner = await handleMockApiRequest({
      method: "POST",
      path: JOIN.split("/"),
      searchParams: new URLSearchParams(),
      body: BODY,
      role: "super_admin",
    });
    expect(owner.status).toBe(200);
  });
});
