import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_DASHBOARD_DEFAULT_RANGE,
  ADMIN_V2_DASHBOARD_INSIGHTS_PATH,
  ADMIN_V2_DASHBOARD_MARKET_MESSAGE,
  ADMIN_V2_DASHBOARD_RANGE_PRESETS,
  ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT,
  ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY,
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * #4378 slice 2: the dashboard insights money in
 * `packages/contracts/src/admin-v2-money-home.ts` is typed exactly as the API
 * answers it (#4416), and the mock answers that shape through
 * `handleMockApiRequest`. The API's answer and row keys, its words and its
 * money rules are read from its source, as the Phase 5 check does; the
 * sanity checks make a rename fail here instead of silently matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);

function read(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), "utf8");
}

const CONTRACT = read("packages/contracts/src/admin-v2-money-home.ts");
const API_SERVICE = read("apps/api/src/admin/dashboard/dashboard.service.ts");
const API_CONTROLLER = read(
  "apps/api/src/admin/dashboard/dashboard.controller.ts",
);
const API_DTO = read("apps/api/src/admin/dashboard/dto/dashboard-query.dto.ts");
const API_RANGE = read("apps/api/src/admin/dashboard/dashboard-range.ts");
const API_SCOPE = read("apps/api/src/admin/scope/admin-geo-scope.ts");
const API_MARKET = read("apps/api/src/utils/market.ts");
const API_CUT = read("apps/api/src/withdraw/cut-money.ts");
const INSIGHTS = "admin/dashboard/insights";

type Fields = { required: string[]; optional: string[] };

function fields(name: string): Fields {
  const block = CONTRACT.match(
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

function expectShape(value: unknown, name: string, label: string) {
  const shape = fields(name);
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

/** The keys an object literal lists at one indentation: `key:` or the shorthand `key,`. */
function literalKeys(block: string, indent: number): string[] {
  const pattern = new RegExp(
    `^ {${indent}}([A-Za-z_][A-Za-z0-9_]*)(?=[:,])`,
    "gm",
  );
  return [...new Set([...block.matchAll(pattern)].map((m) => m[1]))].sort();
}

/** What a pattern's first group captures in the API's dashboard service. */
function serviceBlock(pattern: RegExp, label: string): string {
  const match = API_SERVICE.match(pattern);
  expect(match, `${label} not found in dashboard.service.ts`).toBeTruthy();
  return match![1];
}

/** The insights answer's top-level keys (`return { lastUpdated: ...`). */
const answerKeys = () =>
  literalKeys(
    serviceBlock(
      /\n {4}return \{\n( {6}lastUpdated: now\.toISOString\(\),[\s\S]*?)\n {4}\};\n/,
      "the insights answer",
    ),
    6,
  );
/** A Top brands row's keys. */
const topOfferKeys = () =>
  literalKeys(
    serviceBlock(
      /const topOffers = \(facets\.topOffers \?\? \[\]\)\.map\(\(raw\) => \{[\s\S]*?return \{\n([\s\S]*?)\n {6}\};/,
      "the Top brands row",
    ),
    8,
  );
/** A By partner row's keys. */
const networkKeys = () =>
  literalKeys(
    serviceBlock(
      /const networkBreakdown = \(facets\.networkBreakdown \?\? \[\]\)\.map\(\(raw\) => \{[\s\S]*?return \{\n([\s\S]*?)\n {6}\};/,
      "the By partner row",
    ),
    8,
  );
/** A money line's keys (`DashboardCurrencyMoney`). */
const lineKeys = () =>
  literalKeys(
    serviceBlock(
      /type DashboardCurrencyMoney = \{\n([\s\S]*?)\n\};/,
      "the money line",
    ),
    2,
  );

function call(query: Record<string, string> = {}) {
  return handleMockApiRequest({
    method: "GET",
    path: INSIGHTS.split("/"),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role: "super_admin",
  });
}

afterEach(() => vi.unstubAllEnvs());

describe("Admin v2 dashboard insights: the mock matches the API and the contract (#4378)", () => {
  it("parses the contract and the API's answer, rows and money line", () => {
    expect(fields("AdminV2DashboardCurrencyMoney").required).toEqual([
      "conversions",
      "currency",
      "gmv",
      "payout",
    ]);
    expect(fields("AdminV2DashboardInsightsMoney").required).toEqual([
      "currency",
      "currencyBreakdown",
      "networkBreakdown",
      "priorCurrencyBreakdown",
      "topOffers",
    ]);
    expect(lineKeys()).toEqual(["conversions", "currency", "gmv", "payout"]);
    expect(topOfferKeys()).toHaveLength(11);
    expect(networkKeys()).toHaveLength(8);
    expect(answerKeys()).toHaveLength(27);
    expect(answerKeys()).toEqual(
      expect.arrayContaining([
        "lastUpdated",
        "priorCurrencyBreakdown",
        "growth_truth",
      ]),
    );
  });

  it("the contract types the API's money keys and rows exactly", () => {
    for (const name of [
      "AdminV2DashboardCurrencyMoney",
      "AdminV2DashboardTopOffer",
      "AdminV2DashboardNetwork",
      "AdminV2DashboardInsightsMoney",
    ]) {
      expect(fields(name).optional, name).toEqual([]);
    }
    expect(fields("AdminV2DashboardCurrencyMoney").required).toEqual(
      lineKeys(),
    );
    expect(fields("AdminV2DashboardTopOffer").required).toEqual(topOfferKeys());
    expect(fields("AdminV2DashboardNetwork").required).toEqual(networkKeys());
    expect(answerKeys()).toEqual(
      expect.arrayContaining(fields("AdminV2DashboardInsightsMoney").required),
    );
    expect(API_SERVICE).toContain(
      "moneyByCurrency: topOfferMoney.get(topOfferKey(id)) ?? [],",
    );
    expect(API_SERVICE).toContain(
      "moneyByCurrency: networkMoney.get(networkKey(row._id)) ?? [],",
    );
    expect(API_SERVICE).toContain(
      "currency: normalizeBreakdownLabel(currency, 'UNKNOWN').toUpperCase(),",
    );
    expect(API_SERVICE).toContain(
      "const priorCurrencyBreakdown = window.prior",
    );
  });

  it("the mock answers every top-level key the API answers, and the contract's rows exactly", async () => {
    for (const range of ["30d", "all"]) {
      const { status, body } = await call({ range });
      expect(status, range).toBe(200);
      const answer = body as Record<string, unknown>;
      // growth_truth is optional on the API (absent when its read fails) and
      // outside this contract; the classic builder has none.
      expect(Object.keys(answer).sort(), range).toEqual(
        answerKeys().filter((key) => key !== "growth_truth"),
      );
      expect(answer.currency, range).toBe("THB");
      const lines = [
        ...(answer.currencyBreakdown as unknown[]),
        ...((answer.priorCurrencyBreakdown as unknown[] | null) ?? []),
      ];
      expect(lines.length, range).toBeGreaterThan(0);
      for (const line of lines) {
        expectShape(line, "AdminV2DashboardCurrencyMoney", `${range} line`);
      }
      const rowLists: [string, unknown][] = [
        ["AdminV2DashboardTopOffer", answer.topOffers],
        ["AdminV2DashboardNetwork", answer.networkBreakdown],
      ];
      for (const [name, rows] of rowLists) {
        const list = rows as Record<string, unknown>[];
        expect(list.length, `${range} ${name}`).toBeGreaterThan(0);
        for (const row of list) {
          expectShape(row, name, `${range} ${name}`);
          expect(row.currency, name).toBe("THB");
          for (const line of row.moneyByCurrency as unknown[]) {
            expectShape(line, "AdminV2DashboardCurrencyMoney", `${name} line`);
          }
        }
      }
    }
    expect((await call({ range: "all" })).body).toMatchObject({
      priorCurrencyBreakdown: null,
    });
  });

  it("pins the request words and limits as literals", () => {
    // Literals, not the constants: the mock reads the same constants, so a
    // changed word would otherwise still agree with itself.
    expect(ADMIN_V2_DASHBOARD_INSIGHTS_PATH).toBe("/admin/dashboard/insights");
    expect([...ADMIN_V2_DASHBOARD_RANGE_PRESETS]).toEqual([
      "7d",
      "30d",
      "90d",
      "all",
    ]);
    expect(ADMIN_V2_DASHBOARD_DEFAULT_RANGE).toBe("30d");
    expect(ADMIN_V2_DASHBOARD_MARKET_MESSAGE).toBe(
      "market must be a two-letter ISO 3166-1 alpha-2 code",
    );
    expect(ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT).toBe(8);
    expect(ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY).toBe("UNKNOWN");
    expect(ADMIN_V2_OUT_OF_SCOPE_MESSAGE).toBe(
      "This record is outside your assigned markets.",
    );
  });

  it("the API's route, query and refusal match the contract", () => {
    expect(API_CONTROLLER).toContain("@Controller('admin/dashboard')");
    expect(API_CONTROLLER).toContain("@Roles('viewer')\n  @Get('insights')");
    expect(API_DTO).toContain("@Matches(/^([A-Za-z]{2})?$/, {");
    expect(API_DTO).toContain(
      `message: '${ADMIN_V2_DASHBOARD_MARKET_MESSAGE}',`,
    );
    expect(API_RANGE).toContain(
      `const requested = rawRange?.trim() || '${ADMIN_V2_DASHBOARD_DEFAULT_RANGE}';`,
    );
    expect(API_RANGE).toContain(
      `const range = [${ADMIN_V2_DASHBOARD_RANGE_PRESETS.map((preset) => `'${preset}'`).join(", ")}].includes(requested)`,
    );
    expect(API_RANGE).toContain(
      String.raw`/^custom:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/`,
    );
    expect(API_RANGE).toContain("export const BANGKOK_TIMEZONE = '+07:00';");
    expect(API_SCOPE).toContain(
      `export const ADMIN_GEO_OUT_OF_SCOPE =\n  '${ADMIN_V2_OUT_OF_SCOPE_MESSAGE}';`,
    );
    expect(API_SERVICE).toContain(
      "throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);",
    );
    expect(API_MARKET).toContain("export const DEFAULT_MARKET: Market = 'TH';");
    expect(API_SCOPE).toContain(
      "$in: codes.includes(DEFAULT_MARKET) ? [...codes, null] : codes,",
    );
  });

  it("the API's money rules are the ones the mock follows", () => {
    expect(API_SERVICE).toContain("const DASHBOARD_CURRENCY = 'THB' as const;");
    expect(API_SERVICE).toContain(
      "const FINANCIAL_INCLUDED_STATUSES = ['approved', 'pending', 'paid'] as const;",
    );
    expect(API_SERVICE).toContain(
      "return cutMoney2Expression(numericMongoField(field));",
    );
    expect(API_CUT).toContain(
      "return { $trunc: { $round: [{ $multiply: [amountExpr, 100] }, 6] } };",
    );
    expect(API_SERVICE).toContain("quest_synthetic_reward: { $ne: true },");
    expect(API_SERVICE).toContain(
      "offer_name: { $ne: 'reward_conversion_quest' },",
    );
    expect(API_SERVICE).toContain(
      "datetime_conversion: { $gte: window.from, $lte: window.to },",
    );
    expect(API_SERVICE).toContain(
      "networkId: { $toLower: { $ifNull: ['$source', 'involve'] } },",
    );
    expect(API_SERVICE).toContain(
      "{ $ifNull: ['$network_account', 'default'] },",
    );
    expect(API_SERVICE).toContain("{ $sort: { conversions: -1, _id: 1 } },");
    expect(API_SERVICE).toContain(
      "'_id.networkId': 1,\n                  '_id.providerAccount': 1,\n                  '_id.offerId': 1,",
    );
    expect(API_SERVICE).toContain(
      `{ $limit: ${ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT} },\n              topOfferLogoLookup(),`,
    );
    expect(API_SERVICE).toContain(
      "if (a.conversions !== b.conversions) return b.conversions - a.conversions;",
    );
    expect(API_SERVICE).toContain(
      "return a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0;",
    );
    expect(API_SERVICE).toContain(
      "case 'involve':\n      return 'Involve Asia';",
    );
    expect(API_SERVICE).toContain("case 'optimise':\n      return 'Optimise';");
    expect(API_SERVICE).toContain(
      "case 'accesstrade':\n      return 'AccessTrade';",
    );
    expect(API_SERVICE).toContain("return networkId || 'Unknown';");
  });

  it("refuses and fails in the API's envelope", async () => {
    const bad = await call({ market: "VNM" });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({
      statusCode: 400,
      message: ADMIN_V2_DASHBOARD_MARKET_MESSAGE,
      timestamp: expect.any(String),
      path: "/admin/dashboard/insights?market=[redacted]",
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "dashboard-insights:refused");
    const refused = await call();
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      statusCode: 403,
      message: ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
      timestamp: expect.any(String),
      path: `/${INSIGHTS}`,
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "dashboard-insights:error");
    const failed = await call();
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({
      statusCode: 500,
      message: "Internal server error",
      timestamp: expect.any(String),
      path: `/${INSIGHTS}`,
    });
  });
});
