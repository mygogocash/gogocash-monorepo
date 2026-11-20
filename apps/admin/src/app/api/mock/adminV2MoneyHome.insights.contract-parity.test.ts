import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_DASHBOARD_DEFAULT_RANGE,
  ADMIN_V2_DASHBOARD_INCLUDE_MESSAGE,
  ADMIN_V2_DASHBOARD_INCLUDE_SHARE,
  ADMIN_V2_DASHBOARD_INSIGHTS_PATH,
  ADMIN_V2_DASHBOARD_MARKET_MESSAGE,
  ADMIN_V2_DASHBOARD_RANGE_PRESETS,
  ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT,
  ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY,
  ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES,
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
// #6402 Part 11 moved the money reads' rules and pipelines out of the
// service: the port holds the money words, the adapter the queries.
const API_MONEY_PORT = read(
  "apps/api/src/admin/dashboard/dashboard-money.port.ts",
);
const API_MONEY_ADAPTER = read(
  "apps/api/src/admin/dashboard/dashboard-money.mongo.adapter.ts",
);
/** The dashboard's three files, so a pin finds its rule wherever it lives. */
const API_DASHBOARD = [API_SERVICE, API_MONEY_PORT, API_MONEY_ADAPTER].join(
  "\n",
);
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

/** An interface's own keys plus, for `extends Parent`, the parent's. */
function fields(name: string): Fields {
  const block = CONTRACT.match(
    new RegExp(
      `export interface ${name}(?:\\s+extends\\s+([A-Za-z0-9_]+))? \\{([\\s\\S]*?)\\n\\}`,
    ),
  );
  expect(block, `${name} not found in the contract`).toBeTruthy();
  const parent = block![1] ? fields(block![1]) : null;
  const required: string[] = [...(parent?.required ?? [])];
  const optional: string[] = [...(parent?.optional ?? [])];
  for (const m of block![2].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm)) {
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

/** What a pattern's first group captures in the API's dashboard files. */
function serviceBlock(pattern: RegExp, label: string): string {
  const match = API_DASHBOARD.match(pattern);
  expect(match, `${label} not found in the dashboard files`).toBeTruthy();
  return match![1];
}

/**
 * The one match of a pattern in the API's dashboard files, as its first
 * group. Zero or several matches fail: a renamed site fails here instead of
 * matching a copy of its rule somewhere else in them.
 */
function onlyCapture(pattern: RegExp, label: string): string {
  const flags = pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`;
  const matches = [
    ...API_DASHBOARD.matchAll(new RegExp(pattern.source, flags)),
  ];
  expect(
    matches.length,
    `${label}: exactly one match in the dashboard files`,
  ).toBe(1);
  return matches[0][1];
}

/** A top-level function's text, by name (its closing brace sits at column 0). */
const functionText = (name: string) =>
  onlyCapture(
    new RegExp(`\\n(function ${name}\\([\\s\\S]*?\\n\\})\\n`),
    `function ${name}`,
  );
/** A top-level one-line `const`, by name, exported or not. */
const constText = (name: string) =>
  onlyCapture(
    new RegExp(`\\n(?:export )?(const ${name} = [^\\n]*;)\\n`),
    `const ${name}`,
  );
/** A `$facet` stage's array, by key (the key and its closing `],` sit at ten spaces). */
const facetText = (key: string) =>
  onlyCapture(
    new RegExp(`\\n( {10}${key}: \\[[\\s\\S]*?\\n {10}\\],)`),
    `the ${key} facet`,
  );
/** The Top brands facet, from its key up to its logo join. */
const topOffersFacetText = () =>
  onlyCapture(
    /\n( {10}topOffers: \[[\s\S]*?topOfferLogoLookup\(\),)/,
    "the Top brands facet",
  );
/** The prior-period money stages (`priorCurrencyBreakdownStages`). */
const priorStagesText = () =>
  onlyCapture(
    /(const priorCurrencyBreakdownStages[\s\S]*?\];)\n/,
    "the prior money stages",
  );
/** The Top brands row mapper, from its arrow body to its closing `});`. */
const topOfferRowText = () =>
  onlyCapture(
    /const topOffers = \(facets\.topOffers \?\? \[\]\)\.map\(\(raw\) => \{([\s\S]*?)\n {4}\}\);/,
    "the Top brands row mapper",
  );
/** The By partner row mapper, from its arrow body to its closing `});`. */
const networkRowText = () =>
  onlyCapture(
    /const networkBreakdown = \(facets\.networkBreakdown \?\? \[\]\)\.map\(\(raw\) => \{([\s\S]*?)\n {4}\}\);/,
    "the By partner row mapper",
  );
/** The prior-period money mapping: null for All, the mapped lines otherwise. */
const priorMoneyText = () =>
  onlyCapture(
    /(const priorCurrencyBreakdown = window\.prior[\s\S]*?: null;)/,
    "the prior money mapping",
  );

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
/** A bank-details line's keys (`AwaitingPayoutDetailsMoney`, #4965). */
const awaitingLineKeys = () =>
  literalKeys(
    serviceBlock(
      /type AwaitingPayoutDetailsMoney = \{\n([\s\S]*?)\n\};/,
      "the bank-details line",
    ),
    2,
  );
/** The optional keys a period line adds (`DashboardPeriodMoney`, #4366). */
const periodLineKeys = () =>
  [
    ...serviceBlock(
      /type DashboardPeriodMoney = DashboardCurrencyMoney & \{\n([\s\S]*?)\n\};/,
      "the period line",
    ).matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\?:/gm),
  ]
    .map((m) => m[1])
    .sort();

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
      "awaitingPayoutDetailsByCurrency",
      "currency",
      "currencyBreakdown",
      "networkBreakdown",
      "priorCurrencyBreakdown",
      "topOffers",
    ]);
    expect(lineKeys()).toEqual(["conversions", "currency", "gmv", "payout"]);
    // #4965: literals, so a key renamed on both sides still fails here.
    expect(fields("AdminV2AwaitingPayoutDetailsMoney").required).toEqual([
      "count",
      "currency",
      "total",
    ]);
    expect(awaitingLineKeys()).toEqual(["count", "currency", "total"]);
    expect(fields("AdminV2DashboardPeriodMoney")).toEqual({
      required: ["conversions", "currency", "gmv", "payout"],
      optional: ["gogocashShare", "memberCashback"],
    });
    expect(periodLineKeys()).toEqual(["gogocashShare", "memberCashback"]);
    expect(topOfferKeys()).toHaveLength(11);
    expect(networkKeys()).toHaveLength(8);
    expect(answerKeys()).toHaveLength(28);
    expect(answerKeys()).toEqual(
      expect.arrayContaining([
        "lastUpdated",
        "priorCurrencyBreakdown",
        "awaitingPayoutDetailsByCurrency",
        "growth_truth",
      ]),
    );
  });

  it("the contract types the API's money keys and rows exactly", () => {
    for (const name of [
      "AdminV2DashboardCurrencyMoney",
      "AdminV2AwaitingPayoutDetailsMoney",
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
    // #4965: the bank-details line is the API's own type, and the answer
    // carries null when its read fails.
    expect(fields("AdminV2AwaitingPayoutDetailsMoney").required).toEqual(
      awaitingLineKeys(),
    );
    expect(CONTRACT).toContain(
      "awaitingPayoutDetailsByCurrency: AdminV2AwaitingPayoutDetailsMoney[] | null;",
    );
    expect(functionText("awaitingPayoutDetailsLines")).toContain(
      "): AwaitingPayoutDetailsMoney[] | null {",
    );
    expect(answerKeys()).toEqual(
      expect.arrayContaining(fields("AdminV2DashboardInsightsMoney").required),
    );
    expect(topOfferRowText()).toContain(
      "moneyByCurrency: topOfferMoney.get(topOfferKey(id)) ?? [],",
    );
    expect(networkRowText()).toContain(
      "moneyByCurrency: networkMoney.get(networkKey(row._id)) ?? [],",
    );
    expect(functionText("currencyMoneyLine")).toContain(
      "currency: normalizeBreakdownLabel(currency, 'UNKNOWN').toUpperCase(),",
    );
    expect(priorMoneyText()).toContain(
      "const priorCurrencyBreakdown = window.prior",
    );
    // BE-27 (#4366): the period lines, and only they, may carry the share.
    const period = fields("AdminV2DashboardPeriodMoney");
    expect(period.required).toEqual(lineKeys());
    expect(period.optional).toEqual(periodLineKeys());
    expect(CONTRACT).toContain(
      "currencyBreakdown: AdminV2DashboardPeriodMoney[];",
    );
    expect(CONTRACT).toContain(
      "priorCurrencyBreakdown: AdminV2DashboardPeriodMoney[] | null;",
    );
    expect(priorMoneyText()).toContain("? periodMoneyLines(");
    expect(
      onlyCapture(
        /(const currencyBreakdown = periodMoneyLines\([\s\S]*?\);)/,
        "the period money mapping",
      ),
    ).toContain("shareRows?.current ?? null,");
    const lines = functionText("periodMoneyLines");
    expect(lines).toContain("memberCashback: memberCashback / 100,");
    expect(lines).toContain(
      "gogocashShare: (commission - memberCashback) / 100,",
    );
  });

  it("the mock answers every top-level key the API answers, and the contract's rows exactly", async () => {
    for (const range of ["30d", "all"]) {
      const { status, body } = await call({
        range,
        include: ADMIN_V2_DASHBOARD_INCLUDE_SHARE,
      });
      expect(status, range).toBe(200);
      const answer = body as Record<string, unknown>;
      // growth_truth is optional on the API (absent when its read fails) and
      // outside this contract; the classic builder has none.
      expect(Object.keys(answer).sort(), range).toEqual(
        answerKeys().filter((key) => key !== "growth_truth"),
      );
      expect(answer.currency, range).toBe("THB");
      const prior = answer.priorCurrencyBreakdown;
      if (range === "all") {
        expect(prior, range).toBeNull();
      } else {
        expect(prior, range).not.toBeNull();
      }
      const lines = [
        ...(answer.currencyBreakdown as unknown[]),
        ...(range === "all" ? [] : (prior as unknown[])),
      ];
      expect(lines.length, range).toBeGreaterThan(0);
      for (const line of lines) {
        expectShape(line, "AdminV2DashboardPeriodMoney", `${range} line`);
        // Asked for, the mock prices the share, as the API with a readable
        // fee.
        expect(Object.keys(line as object), `${range} line`).toEqual(
          expect.arrayContaining(periodLineKeys()),
        );
      }
      // #4965: one line per currency, the mock's two currencies included.
      const awaiting = answer.awaitingPayoutDetailsByCurrency as unknown[];
      expect(Array.isArray(awaiting), range).toBe(true);
      expect(awaiting.length, range).toBeGreaterThan(1);
      for (const line of awaiting) {
        expectShape(
          line,
          "AdminV2AwaitingPayoutDetailsMoney",
          `${range} bank details`,
        );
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
    expect(
      (
        (await call({ range: "all" })).body as {
          priorCurrencyBreakdown: unknown;
        }
      ).priorCurrencyBreakdown,
    ).toBeNull();
    // Not asked for (page 7), no line carries the share, as on the API.
    const plain = (await call({ range: "30d" })).body as {
      currencyBreakdown: object[];
      priorCurrencyBreakdown: object[];
    };
    for (const line of [
      ...plain.currencyBreakdown,
      ...plain.priorCurrencyBreakdown,
    ]) {
      expectShape(line, "AdminV2DashboardCurrencyMoney", "plain line");
    }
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
    expect(ADMIN_V2_DASHBOARD_INCLUDE_SHARE).toBe("share");
    expect(ADMIN_V2_DASHBOARD_INCLUDE_MESSAGE).toBe("include must be share");
    expect(ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT).toBe(8);
    expect(ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY).toBe("UNKNOWN");
    // #4965 L5: a MyCashback half adds only while still to be sent.
    expect([...ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES]).toEqual([
      "pending",
      "awaiting_payout_details",
    ]);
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
    // #4366 review round 2: GoGoCash's share only for include=share.
    expect(API_DTO).toContain(
      `@IsIn(['${ADMIN_V2_DASHBOARD_INCLUDE_SHARE}'], { message: '${ADMIN_V2_DASHBOARD_INCLUDE_MESSAGE}' })`,
    );
    expect(API_DTO).toContain(
      `include?: '${ADMIN_V2_DASHBOARD_INCLUDE_SHARE}';`,
    );
    expect(API_CONTROLLER).toContain(
      `{ share: query.include === '${ADMIN_V2_DASHBOARD_INCLUDE_SHARE}' },`,
    );
    expect(CONTRACT).toContain(
      "include?: typeof ADMIN_V2_DASHBOARD_INCLUDE_SHARE;",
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

  it("cuts 7d, 30d and 90d on whole Bangkok days, compared like for like, as the API does (#5540)", async () => {
    // The API's lines, as literals: the mock's `dashboardWindow` and its
    // transactions window follow them.
    expect(API_RANGE).toContain(
      "import { nextBangkokDayStart } from 'src/utils/bangkok-day';",
    );
    expect(API_RANGE).toContain(
      "const from = new Date(nextBangkokDayStart(now).getTime() - span);",
    );
    expect(API_RANGE).toContain(
      "      from: new Date(from.getTime() - span),\n      to: new Date(now.getTime() - span),",
    );
    // The share read leaves out the orders between the two windows.
    expect(functionText("currencySharePipeline")).toContain(
      "{ datetime_conversion: { $gte: window.current.from } },\n                { datetime_conversion: { $lte: window.prior.to } },",
    );
    // The mock names the same window: 30d at 00:01 on 15/10/2026 in Bangkok.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-14T17:01:00.000Z"));
      const { status, body } = await call({ range: "30d" });
      expect(status).toBe(200);
      expect((body as { period: unknown }).period).toEqual({
        from: "2026-09-15T17:00:00.000Z",
        to: "2026-10-14T17:01:00.000Z",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("the API's money rules are the ones the mock follows", () => {
    // Each rule is read inside the block it belongs to, never anywhere in the
    // service: a copy of the same literal elsewhere cannot keep a changed rule
    // green (#4378 review M1).
    expect(constText("DASHBOARD_CURRENCY")).toBe(
      "const DASHBOARD_CURRENCY = 'THB' as const;",
    );
    // #5456: `yet to consume` (a travel booking before its stay) is open money.
    expect(
      onlyCapture(
        /\n(?:export )?(const FINANCIAL_INCLUDED_STATUSES = \[[\s\S]*?\] as const;)\n/,
        "const FINANCIAL_INCLUDED_STATUSES",
      ),
    ).toBe(
      "const FINANCIAL_INCLUDED_STATUSES = [\n  'approved',\n  'pending',\n  'paid',\n  'yet to consume',\n] as const;",
    );
    // The mock counts the same statuses' money as the API.
    expect(
      readFileSync(
        resolve(REPO_ROOT, "apps/admin/src/lib/mockAdminV2MoneyHome.ts"),
        "utf8",
      ),
    ).toContain(
      'const MONEY_STATUSES: readonly string[] = [\n  "approved",\n  "pending",\n  "paid",\n  "yet to consume",\n];',
    );
    // One line's cut, and the sums of the money the API adds up.
    expect(functionText("moneyLine")).toContain(
      "return cutMoney2Expression(numericMongoField(field));",
    );
    expect(API_CUT).toContain(
      "return { $trunc: { $round: [{ $multiply: [amountExpr, 100] }, 6] } };",
    );
    expect(functionText("normalizedMongoString")).toContain("$trim: {");
    expect(functionText("normalizedMongoString")).toContain(
      "return casing === 'lower' ? { $toLower: value } : { $toUpper: value };",
    );
    expect(functionText("financiallyEligibleAmount")).toContain(
      "normalizedMongoString('$currency', 'upper'),\n              DASHBOARD_CURRENCY,",
    );
    expect(functionText("financiallyEligibleAmount")).toContain(
      "FINANCIAL_INCLUDED_STATUSES,",
    );
    expect(functionText("nativeFinanciallyEligibleAmount")).toContain(
      "FINANCIAL_INCLUDED_STATUSES,",
    );
    expect(functionText("currencyMoneyAccumulators")).toContain(
      "nativeFinanciallyEligibleAmount('$sale_amount')",
    );
    expect(functionText("currencyMoneyAccumulators")).toContain(
      "nativeFinanciallyEligibleAmount('$payout')",
    );
    expect(functionText("totalsGroup")).toContain(
      "financiallyEligibleAmount('$payout')",
    );
    expect(functionText("totalsGroup")).toContain(
      "financiallyEligibleAmount('$sale_amount')",
    );
    // Quest rewards written as conversions never count, and the window is
    // inclusive at both ends.
    expect(functionText("dashboardCommercialConversionScope")).toContain(
      "quest_synthetic_reward: { $ne: true },",
    );
    expect(functionText("dashboardCommercialConversionScope")).toContain(
      "offer_name: { $ne: 'reward_conversion_quest' },",
    );
    expect(functionText("conversionMatch")).toContain(
      "datetime_conversion: { $gte: window.from, $lte: window.to },",
    );
    // The lines per currency: the current period, the period before, and the
    // By partner rows.
    expect(facetText("currencyBreakdown")).toContain(
      "{ $sort: { conversions: -1, _id: 1 } },",
    );
    expect(priorStagesText()).toContain(
      "{ $sort: { conversions: -1, _id: 1 } },",
    );
    expect(facetText("networkBreakdown")).toContain(
      "{ $sort: { conversions: -1, _id: 1 } },",
    );
    // The Top brands identity: the partner (a missing source reads involve),
    // then the account (the provider's, else the network's, else default).
    expect(functionText("topOfferGroupId")).toContain(
      "networkId: { $toLower: { $ifNull: ['$source', 'involve'] } },",
    );
    expect(functionText("topOfferGroupId")).toContain(
      "'$provider_account',\n        { $ifNull: ['$network_account', 'default'] },",
    );
    expect(functionText("networkGroupId")).toContain(
      "{ $toLower: { $ifNull: ['$source', 'involve'] } }",
    );
    // The Top brands facet: the newest conversion names the row, the order,
    // the limit of eight, then the logo join.
    const topFacet = topOffersFacetText();
    expect(topFacet).toContain("sortBy: { datetime_conversion: -1, _id: -1 },");
    expect(topFacet).toContain(
      "conversions: -1,\n                '_id.networkId': 1,\n                '_id.providerAccount': 1,\n                '_id.offerId': 1,",
    );
    expect(topFacet).toContain(
      `{ $limit: ${ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT} },\n            topOfferLogoLookup(),`,
    );
    // The row order of the lines, and the partner names.
    expect(functionText("byConversionsThenCurrency")).toContain(
      "if (a.conversions !== b.conversions) return b.conversions - a.conversions;",
    );
    expect(functionText("byConversionsThenCurrency")).toContain(
      "return a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0;",
    );
    // BE-27 (#4366): the share's orders and each order's member cashback,
    // in a read of their own (review round 1: bounded, never in the main
    // read), in the main read's own scope.
    const shareStages = functionText("currencySharePipeline");
    expect(shareStages).toContain("dashboardCommercialConversionScope(");
    expect(shareStages).toContain(
      "normalizedMongoString('$conversion_status', 'lower'),\n            FINANCIAL_INCLUDED_STATUSES,",
    );
    expect(shareStages).toContain("...buildConversionPayoutStages({");
    expect(shareStages).toContain("currency: conversionCurrencyKey(),");
    expect(shareStages).toContain(
      "$sum: cutMoneyToMinorExpression(numericMongoField('$payout')),",
    );
    expect(shareStages).toContain(
      "memberCashback: { $sum: walletCashbackMinor() },",
    );
    const cashback = functionText("walletCashbackMinor");
    expect(cashback).toContain("heldByAWallet(),");
    expect(cashback).toContain("{ $isNumber: '$payoutNew' },");
    expect(cashback).toContain("{ $gt: ['$payoutNew', 0] },");
    expect(cashback).toContain("cutMoneyToMinorExpression('$payoutNew'),");
    // Read only when asked for, beside the other reads.
    expect(API_SERVICE).toContain(
      "{ share = false }: { share?: boolean } = {},",
    );
    expect(API_SERVICE).toContain(
      "share\n        ? this.readShare(window, countrySet)\n        : Promise.resolve<CurrencyShareRows | null>(null),",
    );
    expect(API_SERVICE).toContain(
      "return fee ? this.readCurrencyShare(window, countrySet, fee) : null;",
    );
    expect(API_MONEY_ADAPTER).toContain(
      "{ maxTimeMS: SHARE_READ_MAX_TIME_MS },",
    );
    expect(API_DASHBOARD).not.toContain("currencyShare: currencyShareStages(");
    // #4965: the money waiting on member bank details, in a bounded read of
    // its own: every currency in the admin's countries, requests only, each
    // with every live MyCashback half whose money is still to be sent
    // (whatever the half's market; never a released or settled half),
    // self-voided rows left out, each row cut to whole satang before the sum.
    // The API and the mock read one list from the contract (L5), and the
    // mock keeps no copy of it.
    expect(
      readFileSync(
        resolve(REPO_ROOT, "apps/admin/src/lib/mockAdminV2MoneyHome.ts"),
        "utf8",
      ),
    ).toContain(
      "ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES as readonly string[]\n  ).includes(status);",
    );
    expect(
      readFileSync(
        resolve(REPO_ROOT, "apps/admin/src/lib/mockAdminV2MoneyHome.ts"),
        "utf8",
      ),
    ).not.toContain("HELD_STATUSES");
    const awaitingStages = functionText("awaitingPayoutDetailsPipeline");
    expect(awaitingStages).toContain(
      "status: AWAITING_PAYOUT_DETAILS,\n          parent_withdraw_id: null,\n          ...notSelfVoidedMongoFilter(),\n        },\n        countrySet,",
    );
    expect(awaitingStages).toContain(
      "from: 'withdraws',\n        localField: '_id',\n        foreignField: 'parent_withdraw_id',\n        pipeline: [\n          {\n            $match: {\n              ...notSelfVoidedMongoFilter(),\n              $expr: {\n                $in: [\n                  normalizedMongoString('$status', 'lower'),\n                  [...ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES],\n                ],\n              },\n            },\n          },\n          { $project: { _id: 0, amount_total: 1 } },\n        ],",
    );
    expect(awaitingStages).toContain(
      "_id: normalizedMongoString('$currency', 'upper'),\n        count: { $sum: 1 },",
    );
    expect(awaitingStages).toContain(
      "cutMoneyToMinorExpression(numericMongoField('$amount_total')),",
    );
    expect(awaitingStages).toContain(
      "in: cutMoneyToMinorExpression(\n                      numericMongoField('$$half.amount_total'),",
    );
    expect(awaitingStages).toContain("{ $sort: { count: -1, _id: 1 } },");
    expect(awaitingStages).not.toContain("DASHBOARD_CURRENCY");
    const awaitingLines = functionText("awaitingPayoutDetailsLines");
    expect(awaitingLines).toContain("total: minor / 100,");
    expect(awaitingLines).toContain(
      "currency: normalizeBreakdownLabel(row._id, 'UNKNOWN').toUpperCase(),",
    );
    expect(API_MONEY_ADAPTER).toContain(
      "{ maxTimeMS: AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS },",
    );
    expect(constText("AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS")).toBe(
      "const AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS = 3_000;",
    );
    expect(API_SERVICE).toContain(
      "this.readAwaitingPayoutDetails(countrySet),",
    );
    const names = functionText("networkName");
    expect(names).toContain("case 'involve':\n      return 'Involve Asia';");
    expect(names).toContain("case 'optimise':\n      return 'Optimise';");
    expect(names).toContain("case 'accesstrade':\n      return 'AccessTrade';");
    expect(names).toContain("return networkId || 'Unknown';");
  });

  it("refuses and fails in the API's envelope", async () => {
    const badInclude = await call({ include: "Share" });
    expect(badInclude.status).toBe(400);
    expect(badInclude.body).toEqual({
      statusCode: 400,
      message: ADMIN_V2_DASHBOARD_INCLUDE_MESSAGE,
      timestamp: expect.any(String),
      path: "/admin/dashboard/insights?include=[redacted]",
    });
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
    // #4965: as the API when its bank-details read fails or runs out of time.
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_V2_MOCK",
      "dashboard-insights:no-bank-details",
    );
    const noBankDetails = await call();
    expect(noBankDetails.status).toBe(200);
    expect(
      (noBankDetails.body as { awaitingPayoutDetailsByCurrency: unknown })
        .awaitingPayoutDetailsByCurrency,
    ).toBeNull();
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
