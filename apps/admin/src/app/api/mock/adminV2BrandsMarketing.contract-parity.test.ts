import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE,
  ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH,
  ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE,
  ADMIN_V2_OTHER_COUNTRIES_REGION,
  ADMIN_V2_PROGRAM_STATES,
  SEEDED_COUNTRY_CODES,
  type AdminV2CountriesWithRegionsResponse,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2BrandsMarketingForTest } from "@/lib/mockAdminV2BrandsMarketing";

/**
 * #4377: the Phase 3 mock answers the contract in
 * `packages/contracts/src/admin-v2-brands-marketing.ts` in its exact shape,
 * so the Brands pages read the fields the API will send. The declared types
 * are parsed from source, as the member activity check does (#3477); the
 * sanity checks make a rename fail here instead of silently matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const contract = readFileSync(
  resolve(REPO_ROOT, "packages/contracts/src/admin-v2-brands-marketing.ts"),
  "utf8",
);

/** Exactly one match of the pattern, or a loud failure: a rename must not pass silently. */
function captureOnce(source: string, pattern: RegExp): RegExpMatchArray {
  const found = [...source.matchAll(new RegExp(pattern.source, "g"))];
  expect(found, `${pattern.source} must match exactly once`).toHaveLength(1);
  return found[0]!;
}

type Fields = { required: string[]; optional: string[] };

function fields(name: string): Fields {
  const block = contract.match(
    new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`),
  );
  expect(block, `${name} not found in the contract`).toBeTruthy();
  const required: string[] = [];
  const optional: string[] = [];
  for (const m of block![1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm)) {
    (m[2] ? optional : required).push(m[1]);
  }
  return { required: required.sort(), optional: optional.sort() };
}

function expectShape(value: unknown, shape: Fields, label: string) {
  expect(
    typeof value === "object" && value !== null && !Array.isArray(value),
    label,
  ).toBe(true);
  const keys = Object.keys(value as object);
  for (const key of shape.required) {
    expect(keys, `${label} lacks ${key}`).toContain(key);
  }
  for (const key of keys) {
    expect(
      [...shape.required, ...shape.optional],
      `${label} has extra ${key}`,
    ).toContain(key);
  }
}

function call(
  method: string,
  path: string,
  body?: unknown,
  query: Record<string, string> = {},
  role = "super_admin",
) {
  return handleMockApiRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });
}

// Every route this module owns, with a body where it takes one.
const SHOPEE = "665f0c0ffee00000000b1001";
const ROUTES: [string, string, unknown?][] = [
  ["GET", "admin/brand-pages"],
  ["GET", "admin/brand-pages/summary"],
  ["GET", "offer/admin/category/list"],
  ["PUT", "admin/category-order", { order: ["cat1"] }],
  ["PATCH", `brand/${SHOPEE}/switch`, { on: false, reason: "Paused" }],
  [
    "POST",
    "admin/search/rules/clash-check",
    { offer_id: "o1", treatment: "boost", keywords: ["travel"], weight: 1 },
  ],
  ["GET", "admin/countries-with-regions"],
  ["PUT", `brand/${SHOPEE}/countries`, { countries: ["TH"] }],
  ["GET", "brand/shop-slug-check"],
  [
    "POST",
    "admin/notification-campaigns/nc-send-back-1/send-back",
    { note: "Fix copy" },
  ],
];

beforeEach(() => __resetMockAdminV2BrandsMarketingForTest());
afterEach(() => vi.unstubAllEnvs());

describe("Admin v2 Brands and Marketing mock matches the contract (#4377)", () => {
  it("parses the contract's field lists", () => {
    expect(fields("AdminV2BrandListRow").required).toContain("top_brand");
    expect(fields("AdminV2BrandListCounts").required).toContain(
      "programs_cashback_not_allowed",
    );
  });

  it("pins the programme states, and the summary counts one key per state", () => {
    // A literal, not the constant: a reordered or renamed state must fail here.
    expect(ADMIN_V2_PROGRAM_STATES).toEqual([
      "live",
      "inactive",
      "hidden_by_partner",
      "pending_review",
      "rejected",
      "cashback_not_allowed",
    ]);
    expect(fields("AdminV2BrandListCounts")).toEqual({
      required: [
        "brands_inactive",
        "brands_live",
        ...ADMIN_V2_PROGRAM_STATES.map((state) => `programs_${state}`),
      ].sort(),
      optional: [],
    });
  });

  it("brand list: the answer, every row, programme and main link have the contract's fields", async () => {
    const { status, body } = await call("GET", "admin/brand-pages", undefined, {
      country: "TH",
    });
    expect(status).toBe(200);
    expectShape(body, fields("AdminV2BrandListResponse"), "list body");
    const rows = (body as { data: Array<Record<string, unknown>> }).data;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((row) => row.main_link === null)).toBe(true);
    for (const row of rows) {
      expectShape(
        row,
        fields("AdminV2BrandListRow"),
        `row ${String(row.name)}`,
      );
      for (const programme of row.programmes as unknown[]) {
        expectShape(programme, fields("AdminV2BrandListProgram"), "programme");
      }
      if (row.main_link !== null) {
        expectShape(
          row.main_link,
          fields("AdminV2BrandListMainLink"),
          "main link",
        );
      }
    }
  });

  it("summary: { summary } with the contract's counts and items", async () => {
    const { status, body } = await call(
      "GET",
      "admin/brand-pages/summary",
      undefined,
      { country: "TH" },
    );
    expect(status).toBe(200);
    expect(Object.keys(body as object)).toEqual(["summary"]);
    const summary = (
      body as {
        summary: {
          counts: unknown;
          items: Record<string, { counts: unknown }>;
        };
      }
    ).summary;
    expectShape(summary, fields("AdminV2BrandListSummary"), "summary");
    expectShape(summary.counts, fields("AdminV2BrandListCounts"), "counts");
    const items = Object.values(summary.items);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expectShape(item, fields("AdminV2BrandCountrySummaryItem"), "item");
      expectShape(
        item.counts,
        fields("AdminV2BrandCountryCounts"),
        "item counts",
      );
    }
  });

  it("category order: the write answers the contract's shape", async () => {
    const shown = await call("GET", "offer/admin/category/list");
    const ids = (shown.body as Array<{ _id: string }>).map(
      (category) => category._id,
    );
    const order = [...ids].reverse();
    const { status, body } = await call("PUT", "admin/category-order", {
      order,
      noise: 1,
    });
    expect(status).toBe(200);
    // Exact body, not expectShape: mockApiCore echoes `{ ...body }` for an
    // unknown admin/:id PUT, which would keep `noise` and not persist.
    expect(body).toEqual({ order });
    expectShape(body, fields("AdminV2CategoryOrderResponse"), "order body");
    const listed = await call("GET", "offer/admin/category/list");
    expect(
      (listed.body as Array<{ _id: string }>).map((category) => category._id),
    ).toEqual(order);
  });

  it("brand switch (#3981): off answers the record, on answers null, both in the contract's shape", async () => {
    expect(fields("AdminV2BrandSwitchResponse")).toEqual({
      required: ["id", "on", "programs", "switched_off"],
      optional: [],
    });
    const off = await call("PATCH", `brand/${SHOPEE}/switch`, {
      on: false,
      reason: "  Partner contract paused  ",
    });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expectShape(off.body, fields("AdminV2BrandSwitchResponse"), "off body");
    const record = (off.body as { switched_off: unknown }).switched_off;
    expectShape(record, fields("AdminV2BrandSwitchedOff"), "switched_off");
    expect(record).toMatchObject({ reason: "Partner contract paused" });

    const on = await call("PATCH", `brand/${SHOPEE}/switch`, { on: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expectShape(on.body, fields("AdminV2BrandSwitchResponse"), "on body");
    expect(on.body).toMatchObject({ on: true, switched_off: null });
  });

  it("brand switch (#3981): the reason words are the API DTO's, from the contract", () => {
    const dto = readFileSync(
      resolve(REPO_ROOT, "apps/api/src/brand/dto/switch-brand.dto.ts"),
      "utf8",
    );
    expect(ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE).toBe(
      "Say why the brand is switched off.",
    );
    expect(ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH).toBe(500);
    expect(dto).toContain("ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE");
    expect(dto).toContain("ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH");
  });

  it("the bad-country words are the API list's BadRequestException text: the only throw in normalizeCountry, which the list calls first", () => {
    const apiSource = readFileSync(
      resolve(
        REPO_ROOT,
        "apps/api/src/admin/brand-pages/brand-pages.service.ts",
      ),
      "utf8",
    );
    expect(ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE).toBe(
      "Pick a country, e.g. TH.",
    );
    // Read where the API applies the words: the only throw in normalizeCountry
    // (an earlier refusal would send other words), called first by the list.
    const normalize = captureOnce(
      apiSource,
      /\nfunction normalizeCountry\(country: string\): string \{\n([\s\S]*?)\n\}\n/,
    )[1];
    expect(normalize.match(/throw new \w+\([^)]*\);/g)).toEqual([
      `throw new BadRequestException('${ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE}');`,
    ]);
    const list = captureOnce(
      apiSource,
      /\n {2}async list\(query: BrandListQuery, access: AdminGeoAccess\) \{\n([\s\S]*?)\n {2}\}\n/,
    )[1];
    expect(list).toMatch(
      /^\s*const country = normalizeCountry\(query\.country\);/,
    );
  });

  it("the permission gate: a viewer and an accountant cannot save the order, an editor can", async () => {
    const order = { order: ["cat1", "cat2", "cat3", "cat4", "cat5"] };
    for (const role of ["viewer", "accountant"]) {
      const refused = await call(
        "PUT",
        "admin/category-order",
        order,
        {},
        role,
      );
      expect(refused.status, role).toBe(403);
      expect(refused.body, role).toEqual({
        message:
          'Forbidden: this action requires the "brands:manage" permission.',
      });
    }
    expect(
      (await call("PUT", "admin/category-order", order, {}, "editor")).status,
    ).toBe(200);
  });

  it("every owned route refuses in the API's envelope: four keys, message as text", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    expect(ROUTES.length).toBeGreaterThanOrEqual(10);
    for (const [method, path, body] of ROUTES) {
      const result = await call(method, path, body);
      expect(result.status, `${method} ${path}`).toBe(403);
      const envelope = result.body as Record<string, unknown>;
      expect(Object.keys(envelope).sort(), `${method} ${path}`).toEqual([
        "message",
        "path",
        "statusCode",
        "timestamp",
      ]);
      expect(envelope.statusCode, `${method} ${path}`).toBe(403);
      expect(typeof envelope.message, `${method} ${path}`).toBe("string");
      expect(envelope.path, `${method} ${path}`).toBe(`/${path}`);
    }
  });

  it("every owned route answers the drawn error in the same envelope", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path, body] of ROUTES) {
      const result = await call(method, path, body);
      expect(result.status, `${method} ${path}`).toBe(500);
      expect(result.body, `${method} ${path}`).toEqual({
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: `/${path}`,
      });
    }
  });

  it("search clash: blocked wins travel; pinned weight wins hotel", async () => {
    const { status, body } = await call(
      "POST",
      "admin/search/rules/clash-check",
      {
        offer_id: "o-draft",
        treatment: "boost",
        keywords: ["travel", "hotel", "unique"],
        weight: 1,
      },
    );
    expect(status).toBe(200);
    expectShape(body, fields("AdminV2SearchRuleClashCheckResponse"), "clash");
    const clashes = (body as { clashes: Array<Record<string, unknown>> })
      .clashes;
    expect(clashes.map((row) => row.keyword).sort()).toEqual([
      "hotel",
      "travel",
    ]);
    const travel = clashes.find((row) => row.keyword === "travel")!;
    expect(travel.draft_wins).toBe(false);
    expect((travel.winner as { treatment: string }).treatment).toBe("blocked");
    const hotel = clashes.find((row) => row.keyword === "hotel")!;
    expect((hotel.winner as { id: string }).id).toBe("sr-pin-hotel-hi");
  });

  it("countries with regions: sea group has the compiled launch markets", async () => {
    const { status, body } = await call("GET", "admin/countries-with-regions");
    expect(status).toBe(200);
    expectShape(
      body,
      fields("AdminV2CountriesWithRegionsResponse"),
      "regions body",
    );
    const regions = (
      body as { regions: Array<{ slug: string; countries: unknown[] }> }
    ).regions;
    expect(regions[0]?.slug).toBe("sea");
    expect(regions[0]?.countries.length).toBeGreaterThan(0);
    expectShape(
      regions[0]?.countries[0],
      fields("AdminV2CountryWithRegionItem"),
      "country",
    );
  });

  // #4365, review round 3, finding L2: the API lists the registry countries no
  // admin region names last, under Other countries, by name, so the picker can
  // show every code a brand can hold. The mock applies the same rule to its
  // registry, the seeded countries the mock's Markets list starts with.
  it("countries with regions: the registry countries no region names are last, under Other countries, by name", async () => {
    const { status, body } = await call("GET", "admin/countries-with-regions");
    expect(status).toBe(200);
    const regions = (body as AdminV2CountriesWithRegionsResponse).regions;
    expect(regions.map((region) => [region.slug, region.label])).toEqual([
      ["sea", "Southeast Asia"],
      [
        ADMIN_V2_OTHER_COUNTRIES_REGION.slug,
        ADMIN_V2_OTHER_COUNTRIES_REGION.label,
      ],
    ]);
    expect(regions[0]?.countries.map((country) => country.iso2)).toEqual([
      "TH",
      "VN",
      "PH",
      "LA",
    ]);
    // By name, which is not the code order here (MY Malaysia before MM Myanmar).
    expect(regions[1]?.countries).toEqual([
      { iso2: "ID", name: "Indonesia" },
      { iso2: "MY", name: "Malaysia" },
      { iso2: "MM", name: "Myanmar" },
      { iso2: "SG", name: "Singapore" },
    ]);
    for (const region of regions) {
      for (const country of region.countries) {
        expectShape(
          country,
          fields("AdminV2CountryWithRegionItem"),
          country.iso2,
        );
      }
    }
  });

  // #4365, review round 3, finding L2: the API takes only registry codes.
  it("brand countries: takes every code the picker shows and refuses a code the registry does not hold", async () => {
    const picker = await call("GET", "admin/countries-with-regions");
    const shown = (
      picker.body as AdminV2CountriesWithRegionsResponse
    ).regions.flatMap((region) =>
      region.countries.map((country) => country.iso2),
    );
    expect(shown).toHaveLength(SEEDED_COUNTRY_CODES.length);

    const saved = await call("PUT", `brand/${SHOPEE}/countries`, {
      countries: shown,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({
      id: SHOPEE,
      countries: shown,
      worldwide: false,
    });

    for (const code of ["XX", "zz"]) {
      const refused = await call("PUT", `brand/${SHOPEE}/countries`, {
        countries: ["TH", code],
      });
      expect(refused.status, code).toBe(400);
      expect(refused.body, code).toMatchObject({
        statusCode: 400,
        message: ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE,
        path: `/brand/${SHOPEE}/countries`,
      });
    }
  });

  // #4365, review round 3, finding L2: the API answers 409 when the stored
  // list changed between its read and its write. The mock cannot race, so
  // the fixture switch draws it ("brand-countries:conflict"), after the
  // checks the API runs first and never for a save that changes nothing.
  it("brand countries: the conflict fixture answers the API's 409 after the code check, and only for a change", async () => {
    const first = await call("PUT", `brand/${SHOPEE}/countries`, {
      countries: ["TH"],
    });
    expect(first.status).toBe(200);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "brand-countries:conflict");

    const raced = await call("PUT", `brand/${SHOPEE}/countries`, {
      countries: ["TH", "VN"],
    });
    expect(raced.status).toBe(409);
    expect(raced.body).toEqual({
      statusCode: 409,
      message: ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE,
      timestamp: expect.any(String),
      path: `/brand/${SHOPEE}/countries`,
    });

    const badCode = await call("PUT", `brand/${SHOPEE}/countries`, {
      countries: ["XX"],
    });
    expect(badCode.status).toBe(400);

    const unchanged = await call("PUT", `brand/${SHOPEE}/countries`, {
      countries: [" th "],
    });
    expect(unchanged.status).toBe(200);
    expect(unchanged.body).toEqual({
      id: SHOPEE,
      countries: ["TH"],
      worldwide: false,
    });

    // Every other route ignores the state.
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:conflict");
    expect((await call("GET", "admin/countries-with-regions")).status).toBe(
      200,
    );
    expect(
      (
        await call("PUT", `brand/${SHOPEE}/countries`, {
          countries: ["VN"],
        })
      ).status,
    ).toBe(409);
  });

  it("brand countries: empty list is worldwide; codes are kept unique", async () => {
    const saved = await call("PUT", `brand/${SHOPEE}/countries`, {
      countries: ["th", "TH", "VN"],
    });
    expect(saved.status).toBe(200);
    expectShape(saved.body, fields("AdminV2BrandCountriesResponse"), "saved");
    expect(saved.body).toEqual({
      id: SHOPEE,
      countries: ["TH", "VN"],
      worldwide: false,
    });
    const world = await call("PUT", `brand/${SHOPEE}/countries`, {
      countries: [],
    });
    expect(world.body).toEqual({
      id: SHOPEE,
      countries: [],
      worldwide: true,
    });
  });

  it("shop slug check: taken, invalid and free", async () => {
    const taken = await call("GET", "brand/shop-slug-check", undefined, {
      slug: "shopee",
    });
    expect(taken.status).toBe(200);
    expectShape(taken.body, fields("AdminV2BrandShopSlugCheck"), "taken");
    expect(taken.body).toMatchObject({
      slug: "shopee",
      available: false,
      reason: "taken",
    });
    const invalid = await call("GET", "brand/shop-slug-check", undefined, {
      slug: "Bad_Slug",
    });
    expect(invalid.body).toMatchObject({
      available: false,
      reason: "invalid_format",
    });
    const free = await call("GET", "brand/shop-slug-check", undefined, {
      slug: "acme-store",
      brand_id: SHOPEE,
    });
    expect(free.body).toMatchObject({ available: true, reason: null });
  });

  it("send back: returns the campaign to draft with the note", async () => {
    const { status, body } = await call(
      "POST",
      "admin/notification-campaigns/nc-send-back-1/send-back",
      { note: "  Fix the Thai copy  " },
    );
    expect(status, JSON.stringify(body)).toBe(200);
    expectShape(body, fields("AdminV2CampaignSendBackResponse"), "send-back");
    const campaign = (
      body as {
        campaign: {
          status: string;
          send_back: { note: string };
        };
        changed: boolean;
      }
    ).campaign;
    expect(campaign.status).toBe("draft");
    expect(campaign.send_back.note).toBe("Fix the Thai copy");
    expectShape(
      campaign.send_back,
      fields("AdminV2CampaignSendBackRecord"),
      "record",
    );
    // The API sends back any campaign that has not started sending (draft,
    // scheduled or review_required), and answers the same reviewer's same
    // note as a no-op (#4232, review round 1, L6).
    const repeat = await call(
      "POST",
      "admin/notification-campaigns/nc-send-back-1/send-back",
      { note: "Fix the Thai copy" },
    );
    expect(repeat.status).toBe(200);
    expect(repeat.body).toMatchObject({
      changed: false,
      campaign: { status: "draft", send_back: campaign.send_back },
    });
    const again = await call(
      "POST",
      "admin/notification-campaigns/nc-send-back-1/send-back",
      { note: "Again" },
    );
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      changed: true,
      campaign: { status: "draft", send_back: { note: "Again" } },
    });
  });
});
