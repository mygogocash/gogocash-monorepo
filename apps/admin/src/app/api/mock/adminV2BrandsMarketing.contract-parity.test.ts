import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_BRAND_JOIN_ERROR_CODES,
  ADMIN_V2_BRAND_JOIN_STATUSES,
  ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES,
  ADMIN_V2_BRAND_MATCH_PARTNERS,
  ADMIN_V2_BRAND_MATCH_REASONS,
  ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE,
  ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_LIST_BAD_COUNTRY_MESSAGE,
  ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH,
  ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE,
  ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
  ADMIN_V2_INVITE_CODE_JOURNEYS_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
  ADMIN_V2_INVITE_CODE_MAX_LENGTH,
  ADMIN_V2_OTHER_COUNTRIES_REGION,
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_PROGRAM_STATES,
  ADMIN_V2_REFERRAL_JOURNEY_STEPS,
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
  ["GET", "admin/referral-funnel/journeys"],
  ["POST", "admin/brand-match", { partner: "involve", campaign_id: "7208" }],
  [
    "POST",
    "admin/brand-join",
    {
      partner: "involve",
      campaign_id: "7208",
      picks: [{ country: "TH", brand_id: SHOPEE }],
      request_id: "join-12345678",
    },
  ],
  ["POST", "admin/brand-join/665f0c0ffee00000000e0001/undo"],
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

/**
 * #5486 slice A: Find's answer gained the partner's tracking model, max cap,
 * currency and category, and `owner` (board 4D). The field lists are pinned
 * as literals, so a contract change fails here until the mock follows, and
 * every fixture answer is checked against the parsed contract: no field
 * outside it, and a partner field the partner did not give is left out,
 * never sent empty.
 */
describe("Find campaign mock matches the contract (#5486)", () => {
  const FIND = "admin/find-campaign";
  // Every fixture link the mock knows: free, held in the admin's markets,
  // held outside them.
  const FIXTURES: Array<{ partner: string; link: string }> = [
    { partner: "involve", link: "https://invl.me/aff_c?offer_id=4242" },
    { partner: "involve", link: "https://invl.me/aff_c?offer_id=5031" },
    { partner: "involve", link: "https://invl.me/aff_c?offer_id=6060" },
    { partner: "involve", link: "https://invl.me/cl007208" },
    { partner: "involve", link: "https://invl.me/cl007300" },
    { partner: "accesstrade", link: "https://atth.me/x?mcn=9001" },
    { partner: "optimise", link: "https://omgt1.com/c/1001" },
  ];

  it("pins the found answer's fields and the owner's two shapes", () => {
    expect(fields("AdminV2FindCampaignFound")).toEqual({
      required: [
        "approved",
        "campaign_id",
        "cashback_rule",
        "cashback_rule_note",
        "confirm_days",
        "countries",
        "name",
        "rate",
        "status",
        "tracking_days",
      ],
      optional: ["category", "currency", "max_cap", "owner", "tracking_model"],
    });
    expect(fields("AdminV2FindCampaignOwnerInYourMarkets")).toEqual({
      required: [
        "brand",
        "countries",
        "in_your_markets",
        "is_worldwide",
        "program_id",
        "program_name",
      ],
      optional: [],
    });
    expect(fields("AdminV2FindCampaignOwnerOutsideYourMarkets")).toEqual({
      required: ["in_your_markets"],
      optional: [],
    });
    expect(fields("AdminV2FindCampaignOwnerBrand")).toEqual({
      required: ["id", "name"],
      optional: [],
    });
  });

  it("every fixture answer has the contract's fields, and partner fields are present with a value or left out", async () => {
    const owners: boolean[] = [];
    for (const { partner, link } of FIXTURES) {
      const { status, body } = await call("POST", FIND, { partner, link });
      expect(status, link).toBe(200);
      const found = body as Record<string, unknown>;
      expect(found.status, link).toBe("found");
      expectShape(found, fields("AdminV2FindCampaignFound"), link);
      for (const key of ["tracking_model", "currency", "category"]) {
        if (key in found) {
          expect(typeof found[key], `${link} ${key}`).toBe("string");
          expect((found[key] as string).trim(), `${link} ${key}`).not.toBe("");
        }
      }
      if ("max_cap" in found) {
        expect(typeof found.max_cap, `${link} max_cap`).toBe("number");
        expect(found.max_cap as number, `${link} max_cap`).toBeGreaterThan(0);
      }
      if (!("owner" in found)) continue;
      const owner = found.owner as Record<string, unknown>;
      owners.push(owner.in_your_markets as boolean);
      if (owner.in_your_markets === true) {
        expectShape(
          owner,
          fields("AdminV2FindCampaignOwnerInYourMarkets"),
          `${link} owner`,
        );
        if (owner.brand !== null) {
          expectShape(
            owner.brand,
            fields("AdminV2FindCampaignOwnerBrand"),
            `${link} owner brand`,
          );
        }
      } else {
        expectShape(
          owner,
          fields("AdminV2FindCampaignOwnerOutsideYourMarkets"),
          `${link} owner`,
        );
        expect(owner.in_your_markets, `${link} owner`).toBe(false);
      }
    }
    // Both owner shapes are drawn, and at least one link is free.
    expect(owners.sort()).toEqual([false, true]);
  });
});

/**
 * #5486 slice B: the brand match per country (board 4B) and the Create new
 * duplicate check (4E, 4F). The field lists, reasons and partners are pinned
 * as literals, so a contract change fails here until the mock follows, and
 * every fixture answer is checked against the parsed contract: both country
 * shapes, both reasons, and at most one Recommended per country, only for a
 * same name and website.
 */
describe("Brand match mock matches the contract (#5486 slice B)", () => {
  const MATCH = "admin/brand-match";
  // Every fixture campaign the mock knows, and the duplicate check.
  const BODIES: Array<Record<string, unknown>> = [
    { partner: "involve", campaign_id: "4242" },
    { partner: "involve", campaign_id: "7208" },
    { partner: "involve", campaign_id: "7208", name: "Shopee Mall" },
    { partner: "involve", campaign_id: "7208", name: "Shopee", websites: [] },
    { partner: "involve", campaign_id: "7300" },
    { partner: "accesstrade", campaign_id: "9001" },
    { partner: "optimise", campaign_id: "1001" },
    { partner: "involve", campaign_id: "5031" },
    { partner: "involve", campaign_id: "6060" },
    { partner: "involve", campaign_id: "9999" },
  ];

  it("pins the request, the answers and the candidate's fields", () => {
    expect(fields("AdminV2BrandMatchRequest")).toEqual({
      required: ["campaign_id", "partner"],
      optional: ["name", "websites"],
    });
    expect(fields("AdminV2BrandMatched")).toEqual({
      required: ["countries", "from", "status"],
      optional: [],
    });
    expect(fields("AdminV2BrandMatchFrom")).toEqual({
      required: ["countries", "name", "websites"],
      optional: [],
    });
    expect(fields("AdminV2BrandMatchCountryInYourMarkets")).toEqual({
      required: ["candidates", "country", "in_your_markets"],
      optional: [],
    });
    expect(fields("AdminV2BrandMatchCountryOutsideYourMarkets")).toEqual({
      required: ["country", "in_your_markets"],
      optional: [],
    });
    expect(fields("AdminV2BrandMatchCandidate")).toEqual({
      required: [
        "brand_id",
        "country",
        "joinable",
        "logo",
        "name",
        "partners_in_country",
        "programs_in_country",
        "reason",
        "recommended",
        "switched_off",
      ],
      optional: [],
    });
    expect(fields("AdminV2BrandMatchNotFound")).toEqual({
      required: ["message", "status"],
      optional: [],
    });
    expect(fields("AdminV2BrandMatchAlreadyAdded")).toEqual({
      required: ["message", "status"],
      optional: [],
    });
    // Literals, not the constants: a renamed or reordered value must fail here.
    expect(ADMIN_V2_BRAND_MATCH_REASONS).toEqual([
      "same_name_and_website",
      "similar_name",
    ]);
    expect(ADMIN_V2_BRAND_MATCH_PARTNERS).toEqual([
      "involve",
      "accesstrade",
      "optimise",
    ]);
    expect(ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES).toBe(10);
  });

  it("every fixture answer has the contract's fields; both country shapes, both reasons and every status are drawn", async () => {
    const statuses = new Set<string>();
    const shapes = new Set<boolean>();
    const reasons = new Set<string>();
    for (const body of BODIES) {
      const label = JSON.stringify(body);
      const { status, body: answer } = await call("POST", MATCH, body);
      expect(status, label).toBe(200);
      const result = answer as Record<string, unknown>;
      statuses.add(result.status as string);
      if (result.status === "not_found") {
        expectShape(result, fields("AdminV2BrandMatchNotFound"), label);
        continue;
      }
      if (result.status === "already_added") {
        expectShape(result, fields("AdminV2BrandMatchAlreadyAdded"), label);
        continue;
      }
      expectShape(result, fields("AdminV2BrandMatched"), label);
      expectShape(
        result.from,
        fields("AdminV2BrandMatchFrom"),
        `${label} from`,
      );
      const from = result.from as { countries: string[] };
      const countries = result.countries as Array<Record<string, unknown>>;
      expect(
        countries.map((entry) => entry.country),
        `${label} one entry per country, in order`,
      ).toEqual(from.countries);
      for (const entry of countries) {
        shapes.add(entry.in_your_markets as boolean);
        if (entry.in_your_markets === false) {
          expectShape(
            entry,
            fields("AdminV2BrandMatchCountryOutsideYourMarkets"),
            `${label} ${String(entry.country)}`,
          );
          continue;
        }
        expectShape(
          entry,
          fields("AdminV2BrandMatchCountryInYourMarkets"),
          `${label} ${String(entry.country)}`,
        );
        const candidates = entry.candidates as Array<Record<string, unknown>>;
        expect(candidates.length).toBeLessThanOrEqual(
          ADMIN_V2_BRAND_MATCH_MAX_CANDIDATES,
        );
        const recommended = candidates.filter((c) => c.recommended === true);
        expect(
          recommended.length,
          `${label} one Recommended`,
        ).toBeLessThanOrEqual(1);
        for (const candidate of candidates) {
          expectShape(
            candidate,
            fields("AdminV2BrandMatchCandidate"),
            `${label} candidate`,
          );
          expect(candidate.country).toBe(entry.country);
          expect(ADMIN_V2_BRAND_MATCH_REASONS).toContain(candidate.reason);
          reasons.add(candidate.reason as string);
          if (candidate.recommended === true) {
            expect(candidate.reason).toBe("same_name_and_website");
            expect(candidate.switched_off).toBe(false);
            // #5549: never a brand the admin cannot join.
            expect(candidate.joinable).toBe(true);
            // Recommended is listed first.
            expect(candidates[0]).toBe(candidate);
          }
        }
      }
    }
    expect([...statuses].sort()).toEqual([
      "already_added",
      "matched",
      "not_found",
    ]);
    expect([...shapes].sort()).toEqual([false, true]);
    expect([...reasons].sort()).toEqual(
      [...ADMIN_V2_BRAND_MATCH_REASONS].sort(),
    );
  });
});

/**
 * #5486 slice C: the join with Undo (boards 4C, 4F). The field lists,
 * statuses and codes are pinned as literals; the codes are also read from
 * the API's own source, so a code the API adds or drops fails here before
 * the page branches on it. Every mock answer, a refusal included, is checked
 * against the parsed contract.
 */
describe("Brand join mock matches the contract (#5486 slice C)", () => {
  const JOIN = "admin/brand-join";
  const BODY = {
    partner: "involve",
    campaign_id: "7208",
    picks: ["TH", "SG", "MY"].map((country) => ({
      country,
      brand_id: SHOPEE,
    })),
    request_id: "join-parity-1",
  };
  const apiCodes = readFileSync(
    resolve(REPO_ROOT, "apps/api/src/admin/brand-grouping/brand-join.codes.ts"),
    "utf8",
  );
  const apiAllowlist = readFileSync(
    resolve(REPO_ROOT, "apps/api/src/common/feature-error-codes.ts"),
    "utf8",
  );

  it("pins the request, the pick, the join and the answer", () => {
    expect(fields("AdminV2BrandJoinRequest")).toEqual({
      required: ["campaign_id", "partner", "picks", "request_id"],
      optional: [],
    });
    expect(fields("AdminV2BrandJoinPick")).toEqual({
      required: ["brand_id", "country"],
      optional: [],
    });
    expect(fields("AdminV2BrandJoin")).toEqual({
      required: [
        "brand_id",
        "brand_name",
        "campaign_id",
        "countries",
        "joined_at",
        "partner",
        "program_id",
        "request_id",
        "status",
        "undo_id",
        "undone_at",
      ],
      optional: [],
    });
    expect(fields("AdminV2BrandJoinResponse")).toEqual({
      required: ["join", "replayed"],
      optional: [],
    });
    // Literals, not the constants: a renamed or dropped value must fail here.
    expect(ADMIN_V2_BRAND_JOIN_STATUSES).toEqual(["joined", "undone"]);
    expect(ADMIN_V2_BRAND_JOIN_ERROR_CODES).toEqual([
      "BRAND_JOIN_DIFFERENT_BRANDS",
      "BRAND_JOIN_CAMPAIGN_NOT_FOUND",
      "BRAND_JOIN_LINK_HELD",
      "BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN",
      "BRAND_JOIN_COUNTRY_LEFT_OUT",
      "BRAND_JOIN_BRAND_NOT_FOUND",
      "BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM",
      "BRAND_JOIN_BRAND_SWITCHED_OFF",
      "BRAND_JOIN_CHANGED",
      "BRAND_JOIN_REQUEST_REUSED",
      "BRAND_JOIN_REPLAY_OUT_OF_SCOPE",
      "BRAND_JOIN_NOT_FOUND",
      "BRAND_JOIN_UNDO_CHANGED",
    ]);
  });

  it("the API sends exactly the contract's codes, each allowlisted by its error filter", () => {
    const sent = [...apiCodes.matchAll(/=\s*'(BRAND_JOIN_[A-Z_]+)'/g)].map(
      (m) => m[1],
    );
    expect(sent).toEqual([...ADMIN_V2_BRAND_JOIN_ERROR_CODES]);
    for (const code of ADMIN_V2_BRAND_JOIN_ERROR_CODES) {
      expect(apiAllowlist, code).toContain(`'${code}'`);
    }
  });

  it("a join, its replay, its Undo and its refusals have the contract's shape", async () => {
    const joined = await call("POST", JOIN, BODY);
    expect(joined.status).toBe(200);
    expectShape(joined.body, fields("AdminV2BrandJoinResponse"), "join");
    const join = (joined.body as { join: Record<string, unknown> }).join;
    expectShape(join, fields("AdminV2BrandJoin"), "join.join");
    expect(ADMIN_V2_BRAND_JOIN_STATUSES).toContain(join.status);

    const replay = await call("POST", JOIN, BODY);
    expect(replay.body).toEqual({ join, replayed: true });

    const undone = await call("POST", `${JOIN}/${String(join.undo_id)}/undo`);
    expect(undone.status).toBe(200);
    expectShape(undone.body, fields("AdminV2BrandJoinResponse"), "undo");
    expectShape(
      (undone.body as { join: unknown }).join,
      fields("AdminV2BrandJoin"),
      "undo.join",
    );

    const codes = new Set<string>();
    for (const body of [
      { ...BODY, request_id: "join-parity-2", campaign_id: "9999" },
      { ...BODY, request_id: "join-parity-3", picks: BODY.picks.slice(1) },
      { ...BODY, request_id: "join-parity-1", picks: BODY.picks.slice(0, 1) },
    ]) {
      const refused = await call("POST", JOIN, body);
      const envelope = refused.body as Record<string, unknown>;
      expect(Object.keys(envelope).sort()).toEqual(
        ["code", "message", "path", "statusCode", "timestamp"].sort(),
      );
      expect(envelope.statusCode).toBe(refused.status);
      expect(ADMIN_V2_BRAND_JOIN_ERROR_CODES).toContain(envelope.code);
      codes.add(envelope.code as string);
    }
    expect([...codes].sort()).toEqual([
      "BRAND_JOIN_CAMPAIGN_NOT_FOUND",
      "BRAND_JOIN_COUNTRY_LEFT_OUT",
      "BRAND_JOIN_REQUEST_REUSED",
    ]);
  });
});

/**
 * #4971 (BE-19, page 46 board 1B): one invite code's journeys, joined
 * friends only. The step list is read from the API's own source, so a step
 * the API adds, drops or moves fails here before the page draws it wrong.
 */
describe("Invite code journeys mock matches the contract (#4971)", () => {
  const JOURNEYS = "admin/referral-funnel/journeys";
  const FIXTURE_CODE = "GG7N2K";

  // The mock draws its times back from the request time. Two searches compared
  // field for field must read one clock, or a millisecond tick between them
  // fails the comparison on a busy machine.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T05:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  type Journey = {
    friend_id: string;
    joined_at: string;
    first_seen_at: string | null;
    last_seen_at: string | null;
    consent_granted: boolean;
    steps: Array<{ step: string; reached: boolean; reached_at: string | null }>;
    stopped_at: string | null;
  };
  type Answer = {
    code: string;
    window_days: number;
    since: string;
    total: number;
    total_capped: boolean;
    journeys: Journey[];
  };

  async function search(code?: string, role = "viewer") {
    return call(
      "GET",
      JOURNEYS,
      undefined,
      code === undefined ? {} : { code },
      role,
    );
  }

  function apiSteps(): string[] {
    const source = readFileSync(
      resolve(REPO_ROOT, "apps/api/src/user/referral-visit.ts"),
      "utf8",
    );
    const block = captureOnce(
      source,
      /export const REFERRAL_VISIT_STEPS = \[([\s\S]*?)\] as const;/,
    );
    return [...block[1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
  }

  /**
   * Review round 2, L3: the API's own reading of a code, built from the
   * rules in its source (`normalizeReferralLinkValue`, `normalizeReferralCode`):
   * the member id pattern, the longest input it looks at, the characters it
   * keeps, its look-alike folds and the length a code must have. The mock
   * reads codes by hand, so a rule the API changes must fail here.
   */
  function apiCodeReader() {
    const link = readFileSync(
      resolve(REPO_ROOT, "apps/api/src/user/referral-link-open.ts"),
      "utf8",
    );
    const source = readFileSync(
      resolve(REPO_ROOT, "apps/api/src/common/referral-code.ts"),
      "utf8",
    );
    const memberId = new RegExp(
      captureOnce(link, /const REFERRAL_ID_PATTERN = \/(.+?)\/i;/)[1]!,
      "i",
    );
    // The length `normalizeReferralLinkValue` reads, not the generator's.
    const length = Number(
      captureOnce(
        link,
        /return normalized\.length === (\d+) \? normalized : '';/,
      )[1],
    );
    const longest = Number(
      captureOnce(source, /const MAX_INPUT_LENGTH = (\d+);/)[1],
    );
    const dropped = new RegExp(
      captureOnce(
        source,
        /const compact = trimmed\.toUpperCase\(\)\.replace\(\/(.+?)\/g, ''\);/,
      )[1]!,
      "g",
    );
    const block = captureOnce(
      source,
      /const LOOKALIKE_REPLACEMENTS: ReadonlyArray<\[RegExp, string\]> = \[([\s\S]*?)\n\];/,
    )[1]!;
    const folds = [...block.matchAll(/\[\/(.+?)\/g, '(.*?)'\]/g)].map(
      (m) => [new RegExp(m[1]!, "g"), m[2]!] as const,
    );
    // Every fold parsed: one written another way must fail, not drop out.
    expect(folds.length).toBeGreaterThan(0);
    expect(folds).toHaveLength(block.split("[/").length - 1);
    // The order the API reads in: trim, member id, length guard, fold, length.
    expect(link).toContain(
      "const raw = typeof value === 'string' ? value.trim() : '';",
    );
    expect(link).toContain(
      "if (REFERRAL_ID_PATTERN.test(raw) && isValidObjectId(raw)) {",
    );
    expect(link).toContain("return new Types.ObjectId(raw).toHexString();");
    expect(source).toContain(
      "if (!trimmed || trimmed.length > MAX_INPUT_LENGTH) {",
    );
    expect(source).toContain("return LOOKALIKE_REPLACEMENTS.reduce(");
    const read = (typed: string): string => {
      const raw = typed.trim();
      if (!raw) return "";
      if (memberId.test(raw)) return raw.toLowerCase();
      if (raw.length > longest) return "";
      const code = folds.reduce(
        (text, [pattern, to]) => text.replace(pattern, to),
        raw.toUpperCase().replace(dropped, ""),
      );
      return code.length === length ? code : "";
    };
    return { read, folds, length, longest };
  }

  it("the step list is the API's REFERRAL_VISIT_STEPS, in its order", () => {
    expect(apiSteps().length).toBeGreaterThanOrEqual(10);
    expect([...ADMIN_V2_REFERRAL_JOURNEY_STEPS]).toEqual(apiSteps());
  });

  it("a viewer's search answers the contract's fields, for the answer, every journey and every step", async () => {
    const { status, body } = await search(FIXTURE_CODE);
    expect(status, JSON.stringify(body)).toBe(200);
    expectShape(body, fields("AdminV2InviteCodeJourneysResponse"), "answer");
    const answer = body as Answer;
    expect(answer.code).toBe(FIXTURE_CODE);
    expect(answer.window_days).toBe(ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS);
    expect(answer.journeys.length).toBeGreaterThan(1);
    expect(answer.journeys.length).toBeLessThanOrEqual(
      ADMIN_V2_INVITE_CODE_JOURNEYS_MAX,
    );
    expect(answer.total).toBe(answer.journeys.length);
    // The fixture is far below the read cap, so the count is exact.
    expect(answer.total_capped).toBe(false);
    for (const journey of answer.journeys) {
      expectShape(journey, fields("AdminV2InviteCodeJourney"), "journey");
      expect(journey.friend_id).toMatch(/^[0-9a-f]{24}$/);
      expect(journey.steps.map((row) => row.step)).toEqual([
        ...ADMIN_V2_REFERRAL_JOURNEY_STEPS,
      ]);
      for (const row of journey.steps) {
        expectShape(row, fields("AdminV2InviteCodeJourneyStep"), "step");
      }
    }
  });

  it("joined inside the window, most recent join first, each stopped at its furthest step", async () => {
    const answer = (await search(FIXTURE_CODE)).body as Answer;
    const since = Date.parse(answer.since);
    const windowMs = ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS * 86_400_000;
    expect(Math.abs(Date.now() - windowMs - since)).toBeLessThan(60_000);
    const joined = answer.journeys.map((journey) =>
      Date.parse(journey.joined_at),
    );
    for (const at of joined) expect(at).toBeGreaterThanOrEqual(since);
    expect(joined).toEqual([...joined].sort((a, b) => b - a));
    for (const journey of answer.journeys) {
      const reached = journey.steps.filter((row) => row.reached);
      expect(journey.stopped_at).toBe(reached.at(-1)?.step ?? null);
      // A joined friend reached Created an account.
      expect(
        journey.steps.find((row) => row.step === "signup_completed")?.reached,
      ).toBe(true);
    }
  });

  it("only a friend who accepted cookies has times before the join; any other friend has none, and every join shows", async () => {
    const answer = (await search(FIXTURE_CODE)).body as Answer;
    const agreed = answer.journeys.filter((journey) => journey.consent_granted);
    const refused = answer.journeys.filter(
      (journey) => !journey.consent_granted,
    );
    expect(agreed.length).toBeGreaterThan(0);
    expect(refused.length).toBeGreaterThan(0);
    for (const journey of refused) {
      expect(journey.steps.every((row) => row.reached_at === null)).toBe(true);
      expect(journey.first_seen_at).toBeNull();
      expect(journey.last_seen_at).toBeNull();
      expect(Date.parse(journey.joined_at)).not.toBeNaN();
    }
    for (const journey of agreed) {
      expect(journey.first_seen_at).not.toBeNull();
      for (const row of journey.steps) {
        expect(row.reached_at !== null, row.step).toBe(row.reached);
      }
    }
  });

  it("reads the code as sign-up reads it: case, dashes, spaces and look-alikes", async () => {
    const typed = await search(" gg7-n2k ");
    expect(typed.status).toBe(200);
    expect((typed.body as Answer).code).toBe(FIXTURE_CODE);
    expect((typed.body as Answer).journeys).toEqual(
      ((await search(FIXTURE_CODE)).body as Answer).journeys,
    );
    // O reads as 0, I and L as 1, as normalizeReferralCode reads them.
    const folded = await search("ab0lio");
    expect(folded.status).toBe(200);
    expect((folded.body as Answer).code).toBe("AB0110");
  });

  it("reads every code as the API's own rules read it, or refuses it with the contract's 400 where the API would", async () => {
    const api = apiCodeReader();
    const typed = [
      FIXTURE_CODE,
      " gg7-n2k ",
      "gg 7n 2k",
      "gg.7n.2k",
      "ab0lio",
      "AB0110",
      "uuuuuu",
      "GG7N2",
      "GG7N2KX",
      "---",
      "",
      "665F0C0FFEE00000000C0001",
      " 665f0c0ffee00000000c0001 ",
      "665f0c0ffee00000000c000",
      "665f0c0ffee00000000c00011",
      "Z".repeat(ADMIN_V2_INVITE_CODE_MAX_LENGTH),
      // Drawn from the API's rules, so a rule it changes is tried too: each
      // letter it folds, the lengths either side of its own, and the longest
      // input it looks at, with one character more.
      ...api.folds.flatMap(([pattern]) =>
        [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"]
          .filter((letter) => new RegExp(pattern.source).test(letter))
          .map((letter) => letter.toLowerCase().repeat(api.length)),
      ),
      ...[api.length - 1, api.length, api.length + 1].map((size) =>
        "GG7N2KXYZW".slice(0, size),
      ),
      ...[api.longest, api.longest + 1].map(
        (size) => `${"-".repeat(size - api.length)}${FIXTURE_CODE}`,
      ),
      // Past the DTO's 64 the pipe answers first; that is pinned below.
    ].filter((raw) => raw.length <= ADMIN_V2_INVITE_CODE_MAX_LENGTH);
    expect(typed.length).toBeGreaterThan(20);
    for (const raw of typed) {
      const expected = api.read(raw);
      const { status, body } = await search(raw);
      if (expected) {
        expect(status, JSON.stringify(raw)).toBe(200);
        expect((body as Answer).code, JSON.stringify(raw)).toBe(expected);
      } else {
        expect(status, JSON.stringify(raw)).toBe(400);
        expect((body as { message: string }).message, JSON.stringify(raw)).toBe(
          ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
        );
      }
    }
  });

  it("the inviter's member id (a referral_id link) reads as the same invite, in lower-case hex", async () => {
    const byId = await search(" 665F0C0FFEE00000000C0001 ");
    expect(byId.status).toBe(200);
    expect((byId.body as Answer).code).toBe("665f0c0ffee00000000c0001");
    expect((byId.body as Answer).journeys).toEqual(
      ((await search(FIXTURE_CODE)).body as Answer).journeys,
    );
  });

  it("a code nobody joined through answers no journeys, and does not say whether it exists", async () => {
    const { status, body } = await search("ZZZZZZ");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      code: "ZZZZZZ",
      total: 0,
      total_capped: false,
      journeys: [],
    });
  });

  it.each([
    ["five characters", "GG7N2"],
    ["seven characters", "GG7N2KX"],
    ["only dashes", "---"],
  ])(
    "refuses %s with 400 and the contract's words, in the API's envelope",
    async (_label, code) => {
      const { status, body } = await search(code);
      expect(status).toBe(400);
      expect(body).toEqual({
        statusCode: 400,
        message: ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
        timestamp: expect.any(String),
        path: `/${JOURNEYS}?code=[redacted]`,
      });
    },
  );

  it("refuses a missing code and a code past 64 characters with the pipe's words", async () => {
    const missing = await search();
    expect(missing.status).toBe(400);
    expect((missing.body as { message: string }).message).toBe(
      `code must be shorter than or equal to ${ADMIN_V2_INVITE_CODE_MAX_LENGTH} characters, code must be a string`,
    );
    const long = await search("A".repeat(ADMIN_V2_INVITE_CODE_MAX_LENGTH + 1));
    expect(long.status).toBe(400);
    expect((long.body as { message: string }).message).toBe(
      `code must be shorter than or equal to ${ADMIN_V2_INVITE_CODE_MAX_LENGTH} characters`,
    );
  });

  /** Every journey has the contract's fields, most recent join first, each friend once. */
  function expectListed(answer: Answer) {
    expectShape(answer, fields("AdminV2InviteCodeJourneysResponse"), "answer");
    for (const journey of answer.journeys) {
      expectShape(journey, fields("AdminV2InviteCodeJourney"), "journey");
      expect(journey.friend_id).toMatch(/^[0-9a-f]{24}$/);
      expect(journey.steps.map((row) => row.step)).toEqual([
        ...ADMIN_V2_REFERRAL_JOURNEY_STEPS,
      ]);
      if (!journey.consent_granted) {
        expect(journey.steps.every((row) => row.reached_at === null)).toBe(
          true,
        );
      }
    }
    const joined = answer.journeys.map((journey) =>
      Date.parse(journey.joined_at),
    );
    for (const at of joined) {
      expect(at).toBeGreaterThanOrEqual(Date.parse(answer.since));
    }
    expect(joined).toEqual([...joined].sort((a, b) => b - a));
    const friends = answer.journeys.map((journey) => journey.friend_id);
    expect(new Set(friends).size).toBe(friends.length);
  }

  /*
   * Review round 2, L4: the two counts the panel draws past one answer,
   * "50 of N" and "N or more", each reachable against the mock.
   */
  it('a code with more friends than one answer lists: the exact total, the latest 50 listed ("50 of N")', async () => {
    const { status, body } = await search(" many-64 ");
    expect(status).toBe(200);
    const answer = body as Answer;
    expect(answer.code).toBe("MANY64");
    expectListed(answer);
    expect(answer.total_capped).toBe(false);
    expect(answer.total).toBeGreaterThan(ADMIN_V2_INVITE_CODE_JOURNEYS_MAX);
    expect(answer.total).toBeLessThan(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX);
    expect(answer.journeys).toHaveLength(ADMIN_V2_INVITE_CODE_JOURNEYS_MAX);
  });

  it('a code with more joined rows than one search reads: the total is the read cap, a floor, and total_capped says so ("N or more")', async () => {
    const { status, body } = await search("CAPPED");
    expect(status).toBe(200);
    const answer = body as Answer;
    expectListed(answer);
    expect(answer.total_capped).toBe(true);
    expect(answer.total).toBe(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX);
    expect(answer.journeys).toHaveLength(ADMIN_V2_INVITE_CODE_JOURNEYS_MAX);
  });

  it("empty: the answer with no journeys, for every code; refused: the contract's out-of-markets words, which are the API's", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-code-journeys:empty");
    for (const code of [FIXTURE_CODE, "MANY64", "CAPPED"]) {
      const empty = await search(code);
      expect(empty.status).toBe(200);
      expectShape(
        empty.body,
        fields("AdminV2InviteCodeJourneysResponse"),
        "empty answer",
      );
      expect(empty.body).toMatchObject({
        total: 0,
        total_capped: false,
        journeys: [],
      });
    }
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-code-journeys:refused");
    const refused = await search(FIXTURE_CODE);
    expect(refused.status).toBe(403);
    expect((refused.body as { message: string }).message).toBe(
      ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    );
    // Review round 2, L2: the contract's words are the ones the API throws
    // (`ADMIN_GEO_OUT_OF_SCOPE`, read from its source), not a copy here.
    const scope = readFileSync(
      resolve(REPO_ROOT, "apps/api/src/admin/scope/admin-geo-scope.ts"),
      "utf8",
    );
    expect(
      captureOnce(
        scope,
        /export const ADMIN_GEO_OUT_OF_SCOPE =\s+'([^']*)';/,
      )[1],
    ).toBe(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
  });
});
