/**
 * #5706 S16: the read tools tell an agent what their numbers mean (units,
 * money cut to 2 decimals with its currency, Bangkok days, the server's
 * country scope, page size and result shape), and take the `status` and
 * `market` filters their API routes already take, validated and bounded.
 * The remote Admin MCP and the admin's in-page WebMCP tools share all of it.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  advertisedListConversionsSchema,
  advertisedListMissingOrdersSchema,
  advertisedListOffersSchema,
  advertisedListWithdrawalsSchema,
  advertisedMarketSchema,
  advertisedSearchUsersSchema,
} from "./advertised-schemas.js";
import type { AdminMcpClient } from "./client.js";
import { TOOL_DESCRIPTIONS, TOOL_INPUT_SCHEMAS } from "./tool-schemas.js";
import {
  CATALOG_TOOL_NAMES,
  listRegisteredToolNames,
  runAdminMcpTool,
} from "./tools.js";

// The route-catalog tools pass any catalog route's own result through, so
// these per-tool description rules cover the curated reads only.
const READ_TOOLS = listRegisteredToolNames(false).filter(
  (name) => name !== "ping" && !CATALOG_TOOL_NAMES.includes(name),
);

function capture(body: unknown = { data: [] }) {
  const paths: string[] = [];
  const client: AdminMcpClient = {
    request: (async (path: string) => {
      paths.push(path);
      return body;
    }) as AdminMcpClient["request"],
  };
  return { client, paths };
}

async function run(name: string, input: unknown, body?: unknown) {
  const { client, paths } = capture(body);
  const result = await runAdminMcpTool(
    name,
    { client, writesEnabled: false },
    input,
  );
  return { result, paths };
}

function query(path: string | undefined): URLSearchParams {
  assert.ok(path, "the tool called the API");
  return new URL(path, "https://api.test").searchParams;
}

function payload(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0]?.text ?? "null") as Record<
    string,
    unknown
  >;
}

describe("read tool descriptions (#5706 S16)", () => {
  it("name the result, the units and the country scope of every read tool", () => {
    for (const name of READ_TOOLS) {
      const text = TOOL_DESCRIPTIONS[name] ?? "";
      assert.match(text, /\bResult: /, `${name}: result shape`);
      assert.match(text, /\bUnits: /, `${name}: units`);
      assert.match(text, /\bScope: /, `${name}: country scope`);
    }
  });

  /** The rows a page holds, as the API serves them (`limit` each sends). */
  const PAGE_SIZES: Record<string, number> = {
    list_offers: 20,
    search_users: 10,
    list_conversions: 10,
    list_withdrawals: 10,
    list_missing_orders: 20,
    list_activity: 20,
  };

  it("name the page size of every list, and only of lists", () => {
    const named = READ_TOOLS.filter((name) =>
      /\bPage size: /.test(TOOL_DESCRIPTIONS[name] ?? ""),
    );
    assert.deepEqual(named.sort(), Object.keys(PAGE_SIZES).sort());
  });

  for (const [name, size] of Object.entries(PAGE_SIZES)) {
    it(`${name} asks the API for the ${size} rows a page its description names`, async () => {
      assert.match(
        TOOL_DESCRIPTIONS[name] ?? "",
        new RegExp(`\\bPage size: ${size}\\b`),
      );
      const { result, paths } = await run(name, {});
      assert.equal(result.isError, undefined);
      assert.equal(query(paths[0]).get("limit"), String(size));
    });
  }

  const MONEY_TOOLS = [
    "list_offers",
    "get_offer",
    "list_conversions",
    "list_withdrawals",
    "list_missing_orders",
    "list_quests",
    "get_fee_rate",
    // #5708 S18 slice 1.
    "get_dashboard_numbers",
    // #5708 S18 slice 2.
    "get_withdrawal_detail",
    // #5708 S18 slice 3.
    "get_member_summary",
  ];

  it("tell the agent to cut money to 2 decimals, never round, and name its currency", () => {
    for (const name of MONEY_TOOLS) {
      const text = TOOL_DESCRIPTIONS[name] ?? "";
      assert.match(text, /cut, never rounded, to 2 decimals/, name);
      assert.match(text, /currency/, name);
    }
  });

  it("say there are no amounts where a tool returns none", () => {
    for (const name of READ_TOOLS.filter((n) => !MONEY_TOOLS.includes(n))) {
      assert.match(TOOL_DESCRIPTIONS[name] ?? "", /\bUnits: none\b/, name);
    }
  });

  it("keep withdrawals in USD and the dollar tokens at 6 decimals, as the withdrawal page does (#3106)", () => {
    assert.match(
      TOOL_DESCRIPTIONS.list_withdrawals ?? "",
      /USD, USDT, USDC and cUSD[^.]*6 decimals/,
    );
  });

  it("tell the agent that a day is a Bangkok calendar day wherever a row carries a time", () => {
    for (const name of [
      "list_offers",
      "get_offer",
      "list_conversions",
      "list_withdrawals",
      "list_missing_orders",
      "list_quests",
      "list_markets",
      "list_activity",
      "get_dashboard_numbers",
      "get_withdrawal_detail",
      "get_member_summary",
    ]) {
      const text = TOOL_DESCRIPTIONS[name] ?? "";
      assert.match(text, /UTC/, name);
      assert.match(text, /Bangkok calendar day \(UTC\+7\)/, name);
    }
  });

  it("say which reads the server holds to the admin's own markets and which are the same for everyone", () => {
    for (const name of [
      "list_offers",
      "get_offer",
      "search_users",
      "list_conversions",
      "list_withdrawals",
      "list_missing_orders",
      "list_quests",
      "list_activity",
      "get_dashboard_numbers",
      "get_withdrawal_detail",
      "get_member_summary",
    ]) {
      assert.match(
        TOOL_DESCRIPTIONS[name] ?? "",
        /Scope: [^.]*your assigned markets/,
        name,
      );
    }
    for (const name of ["list_banners", "list_markets", "get_fee_rate"]) {
      assert.match(
        TOOL_DESCRIPTIONS[name] ?? "",
        /Scope: [^.]*same for every admin/,
        name,
      );
    }
    assert.match(TOOL_DESCRIPTIONS.admin_whoami ?? "", /Scope: your own/);
  });
});

/** The status values each route filters on, from its API source. */
const STATUS_FILTERS: Record<string, readonly string[]> = {
  // OfferController.findAllAdmin, @ApiQuery status enum.
  list_offers: ["pending_review", "approved", "rejected"],
  // The conversion page's Status filter (conversionListModel.ts).
  list_conversions: [
    "pending",
    "approved",
    "rejected",
    "yet to consume",
    "invalid",
  ],
  // WITHDRAW_ADMIN_SETTABLE_STATUSES (withdraw-status.ts).
  list_withdrawals: [
    "pending",
    "awaiting_payout_details",
    "approved",
    "paid",
    "rejected",
    "returned",
  ],
  // MissingOrderQueryDto status.
  list_missing_orders: ["pending", "under_review", "approved", "rejected"],
};

/** The tools whose route takes `?market=` (an ISO-2 launch market). */
const MARKET_TOOLS = [
  "list_offers",
  "search_users",
  "list_conversions",
  "list_withdrawals",
  "list_banners",
  // #5708 S18 slice 1.
  "get_dashboard_numbers",
];

describe("status and market inputs (#5706 S16)", () => {
  it("offer status on exactly the lists whose route filters on it, as a closed set", () => {
    const withStatus = READ_TOOLS.filter((name) => {
      const props = TOOL_INPUT_SCHEMAS[name]?.properties as
        Record<string, unknown> | undefined;
      return Boolean(props?.status);
    });
    assert.deepEqual(withStatus.sort(), Object.keys(STATUS_FILTERS).sort());
    for (const [name, values] of Object.entries(STATUS_FILTERS)) {
      const props = TOOL_INPUT_SCHEMAS[name]?.properties as Record<
        string,
        { type?: string; enum?: string[] }
      >;
      assert.deepEqual(props.status, { type: "string", enum: [...values] });
    }
  });

  it("offer market on exactly the reads whose route takes it, two letters only", () => {
    const withMarket = READ_TOOLS.filter((name) => {
      const props = TOOL_INPUT_SCHEMAS[name]?.properties as
        Record<string, unknown> | undefined;
      return Boolean(props?.market);
    });
    assert.deepEqual(withMarket.sort(), [...MARKET_TOOLS].sort());
    for (const name of MARKET_TOOLS) {
      const props = TOOL_INPUT_SCHEMAS[name]?.properties as Record<
        string,
        unknown
      >;
      assert.deepEqual(props.market, {
        type: "string",
        pattern: "^[A-Za-z]{2}$",
        minLength: 2,
        maxLength: 2,
      });
    }
  });

  it("name the new inputs in each description", () => {
    for (const name of Object.keys(STATUS_FILTERS)) {
      assert.match(TOOL_DESCRIPTIONS[name] ?? "", /\bstatus\b/, name);
    }
    for (const name of MARKET_TOOLS) {
      assert.match(TOOL_DESCRIPTIONS[name] ?? "", /\bmarket\b/, name);
    }
  });

  for (const [name, values] of Object.entries(STATUS_FILTERS)) {
    it(`${name} sends a known status to the API and refuses any other before calling it`, async () => {
      for (const status of values) {
        const { result, paths } = await run(name, { status });
        assert.equal(result.isError, undefined, status);
        assert.equal(query(paths[0]).get("status"), status);
      }
      for (const status of ["Approved", "paid,rejected", "x".repeat(500), 1]) {
        const { result, paths } = await run(name, { status });
        assert.equal(result.isError, true, String(status));
        assert.equal(paths.length, 0, String(status));
      }
    });
  }

  for (const name of MARKET_TOOLS) {
    it(`${name} sends a market upper-cased and refuses anything but two letters before calling the API`, async () => {
      const { result, paths } = await run(name, { market: "vn" });
      assert.equal(result.isError, undefined);
      assert.equal(query(paths[0]).get("market"), "VN");
      for (const market of ["VNM", "V", "", "T1", "Vietnam", "x".repeat(500)]) {
        const refused = await run(name, { market });
        assert.equal(refused.result.isError, true, market);
        assert.equal(refused.paths.length, 0, market);
      }
    });
  }

  it("leaves status and market out of the request when they are not asked for", async () => {
    for (const name of [...Object.keys(STATUS_FILTERS), ...MARKET_TOOLS]) {
      const { paths } = await run(name, {});
      const sent = query(paths[0]);
      assert.equal(sent.has("status"), false, name);
      assert.equal(sent.has("market"), false, name);
    }
  });

  it("lets list_missing_orders turn the page", async () => {
    const { paths } = await run("list_missing_orders", { page: 3 });
    assert.equal(query(paths[0]).get("page"), "3");
  });

  it("bounds the schemas the stdio server advertises the same way", () => {
    const schemas = {
      list_offers: advertisedListOffersSchema,
      list_conversions: advertisedListConversionsSchema,
      list_withdrawals: advertisedListWithdrawalsSchema,
      list_missing_orders: advertisedListMissingOrdersSchema,
    } as const;
    for (const [name, schema] of Object.entries(schemas)) {
      for (const status of STATUS_FILTERS[name] ?? []) {
        assert.equal(schema.safeParse({ status }).success, true, status);
      }
      assert.equal(schema.safeParse({ status: "nope" }).success, false, name);
    }
    for (const schema of [
      advertisedListOffersSchema,
      advertisedSearchUsersSchema,
      advertisedListConversionsSchema,
      advertisedListWithdrawalsSchema,
      advertisedMarketSchema,
    ]) {
      assert.equal(schema.safeParse({ market: "TH" }).success, true);
      assert.equal(schema.safeParse({ market: "THA" }).success, false);
      assert.equal(schema.safeParse({ market: "T1" }).success, false);
    }
  });
});

describe("result shapes the descriptions name (#5706 S16)", () => {
  it("list_conversions carries each row's status, amounts, currency and purchase time, and no member contact", async () => {
    const { result } = await run(
      "list_conversions",
      {},
      {
        data: [
          {
            _id: "c1",
            conversion_id: 991,
            conversion_status: "approved",
            market: "TH",
            offer_name: "Shop A",
            offer_id: 77,
            currency: "THB",
            sale_amount: 1234.5678,
            payout: 61.234,
            payoutNew: 42.86,
            datetime_conversion: "2026-11-01T18:30:00.000Z",
            aff_sub1: "user_id:665f0c0ffee00000000000a1",
            email: "member@example.com",
          },
        ],
        pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
      },
    );
    const body = payload(result);
    assert.deepEqual((body.data as unknown[])[0], {
      _id: "c1",
      conversion_id: 991,
      status: "approved",
      market: "TH",
      merchant: "Shop A",
      offer_id: 77,
      currency: "THB",
      sale_amount: 1234.5678,
      payout: 61.234,
      member_cashback: 42.86,
      purchased_at: "2026-11-01T18:30:00.000Z",
    });
    assert.deepEqual(body.pagination, {
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
  });

  it("list_withdrawals carries the requested and received amounts with their currency, and the MyCashback leg", async () => {
    const { result } = await run(
      "list_withdrawals",
      {},
      {
        data: [
          {
            _id: "w1",
            status: "pending",
            market: "TH",
            method: "bank_transfer",
            currency: "THB",
            amount_total: 1500,
            amount_net: 1480,
            percent_fee: 0,
            mycashback_companion: { amount_total: 500, account_no: "x" },
            account_number: "1234567890",
            createdAt: "2026-11-02T03:00:00.000Z",
            user_id: { _id: "u1", email: "member@example.com" },
          },
          {
            _id: "w2",
            status: "paid",
            currency: "USDC",
            amount_total: 46.123456,
            amount_net: 45.123456,
            method: "minipay_manual",
          },
        ],
        pagination: { page: 1, limit: 10, total: 2, totalPages: 1 },
      },
    );
    const rows = payload(result).data as Array<Record<string, unknown>>;
    assert.deepEqual(rows[0], {
      _id: "w1",
      status: "pending",
      market: "TH",
      method: "bank_transfer",
      currency: "THB",
      amount_total: 1500,
      amount_net: 1480,
      mycashback_amount: 500,
      createdAt: "2026-11-02T03:00:00.000Z",
      user_id: "u1",
    });
    assert.equal(rows[1]?.amount_total, 46.123456);
    assert.equal(rows[1]?.currency, "USDC");
    assert.equal("mycashback_amount" in (rows[1] ?? {}), false);
  });

  it("search_users reports the server's total, not the rows on this page", async () => {
    const { result } = await run(
      "search_users",
      {},
      {
        data: [{ _id: "u1", status: "active", market: "TH" }],
        pagination: { page: 2, limit: 10, total: 37, totalPages: 4 },
      },
    );
    const body = payload(result);
    assert.equal(body.total, 37);
    assert.equal(body.page, 2);
    assert.equal(body.totalPages, 4);
  });
});

describe("activity filters (#5708 S18 slice 4)", () => {
  it("sends the platform activity page filters and keeps the page size at 20", async () => {
    const { result, paths } = await run("list_activity", {
      page: 2,
      search: "coupon",
      action: "wallet.adjusted",
      actor_id: "admin-1",
      entity_id: "returned item",
      from: "2026-11-01",
      to: "2026-11-10",
      include_reads: true,
    });
    assert.equal(result.isError, undefined);
    const sent = query(paths[0]);
    assert.equal(sent.get("page"), "2");
    assert.equal(sent.get("limit"), "20");
    assert.equal(sent.get("search"), "coupon");
    assert.equal(sent.get("action"), "wallet.adjusted");
    assert.equal(sent.get("actor_id"), "admin-1");
    assert.equal(sent.get("entity_id"), "returned item");
    assert.equal(sent.get("from"), "2026-11-01");
    assert.equal(sent.get("to"), "2026-11-10");
    assert.equal(sent.get("include_reads"), "true");
    assert.equal(sent.has("via"), false);
    assert.equal(sent.has("entity_type"), false);
    assert.equal(sent.has("brand_id"), false);
  });

  it("leaves the filters out when they are not asked for", async () => {
    const { paths } = await run("list_activity", {});
    const sent = query(paths[0]);
    for (const key of [
      "search",
      "action",
      "actor_id",
      "entity_id",
      "from",
      "to",
      "include_reads",
    ]) {
      assert.equal(sent.has(key), false, key);
    }
  });

  it("does not send include_reads when it is false", async () => {
    const { result, paths } = await run("list_activity", {
      include_reads: false,
    });
    assert.equal(result.isError, undefined);
    assert.equal(query(paths[0]).has("include_reads"), false);
  });

  it("trims text filters and forwards an action the page dropdown omits", async () => {
    const { result, paths } = await run("list_activity", {
      search: "  coupon  ",
      action: "  fee.rate_updated  ",
      actor_id: "  admin-1  ",
      entity_id: "  w1  ",
    });
    assert.equal(result.isError, undefined);
    const sent = query(paths[0]);
    assert.equal(sent.get("search"), "coupon");
    assert.equal(sent.get("action"), "fee.rate_updated");
    assert.equal(sent.get("actor_id"), "admin-1");
    assert.equal(sent.get("entity_id"), "w1");
  });

  it("refuses unknown keys, over-long text, a bad date and an inverted range before calling the API", async () => {
    const cases: unknown[] = [
      { via: "webmcp" },
      { actor: "admin-1" },
      { subject: "w1" },
      { entity_type: "withdraw" },
      { brand_id: "brand-1" },
      { limit: 50 },
      { search: "x".repeat(101) },
      { action: "a".repeat(201) },
      { actor_id: "a".repeat(201) },
      { entity_id: "e".repeat(201) },
      { from: "not-a-date" },
      { to: "2026-02-31" },
      { from: "2026-11-10", to: "2026-11-01" },
      { include_reads: "true" },
    ];
    for (const input of cases) {
      const { result, paths } = await run("list_activity", input);
      assert.equal(result.isError, true, JSON.stringify(input));
      assert.equal(paths.length, 0, JSON.stringify(input));
      assert.match(result.content[0]?.text ?? "", /Invalid tool arguments/);
    }
  });

  it("accepts a 100-character search, a 200-character filter and equal date bounds", async () => {
    const { result, paths } = await run("list_activity", {
      search: "s".repeat(100),
      action: "a".repeat(200),
      actor_id: "b".repeat(200),
      entity_id: "e".repeat(200),
      from: "2026-11-10",
      to: "2026-11-10T00:00:00.000Z",
    });
    assert.equal(result.isError, undefined);
    const sent = query(paths[0]);
    assert.equal(sent.get("search")?.length, 100);
    assert.equal(sent.get("action")?.length, 200);
    assert.equal(sent.get("actor_id")?.length, 200);
    assert.equal(sent.get("entity_id")?.length, 200);
    assert.equal(sent.get("from"), "2026-11-10");
    assert.equal(sent.get("to"), "2026-11-10T00:00:00.000Z");
  });

  it("advertises the page filters with bounds and rejects unknown properties", () => {
    const schema = TOOL_INPUT_SCHEMAS.list_activity ?? {};
    assert.equal(schema.additionalProperties, false);
    const props = schema.properties as Record<
      string,
      { maxLength?: number; type?: string }
    >;
    assert.equal(props.search?.maxLength, 100);
    assert.equal(props.action?.maxLength, 200);
    assert.equal(props.actor_id?.maxLength, 200);
    assert.equal(props.entity_id?.maxLength, 200);
    assert.equal(typeof props.from?.maxLength, "number");
    assert.equal(typeof props.to?.maxLength, "number");
    assert.ok((props.from?.maxLength ?? 0) <= 40);
    assert.equal(props.include_reads?.type, "boolean");
    assert.equal(props.via, undefined);
    assert.equal(props.actor, undefined);
    assert.equal(props.subject, undefined);
    assert.equal(props.entity_type, undefined);
    assert.equal(props.brand_id, undefined);
    assert.equal(props.limit, undefined);
  });

  it("says reads stay out unless include_reads is true", () => {
    const text = TOOL_DESCRIPTIONS.list_activity ?? "";
    assert.match(text, /reads are left out unless include_reads is true/);
    assert.match(text, /\bsearch\b/);
    assert.match(text, /\bactor_id\b/);
    assert.match(text, /\bentity_id\b/);
    assert.match(text, /\baction\b/);
    assert.match(text, /\bfrom\b/);
    assert.match(text, /\bto\b/);
    assert.match(text, /Page size: 20/);
    assert.match(text, /Units: none/);
  });

  it("still strips actor names, summaries and metadata when filters are set", async () => {
    const { result } = await run(
      "list_activity",
      { action: "withdraw.approve", include_reads: true },
      {
        data: [
          {
            _id: "e1",
            occurred_at: "2026-09-04T00:00:00.000Z",
            actor_type: "admin",
            actor_id: "a1",
            actor_label: "ops.person@gogocash.co",
            action: "withdraw.approve",
            entity_type: "withdraw",
            entity_id: "w1",
            summary: "Approved payout for Somchai Jaidee",
            metadata: { email: "member@example.com", market: "TH" },
            access_kind: "write",
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      },
    );
    assert.equal(result.isError, undefined);
    const text = result.content[0]?.text ?? "";
    for (const leaked of ["ops.person", "Somchai", "member@example.com"]) {
      assert.equal(text.includes(leaked), false, `leaked ${leaked}`);
    }
    const payloadBody = JSON.parse(text) as {
      data: Array<Record<string, unknown>>;
    };
    assert.deepEqual(payloadBody.data[0], {
      _id: "e1",
      occurred_at: "2026-09-04T00:00:00.000Z",
      actor_type: "admin",
      action: "withdraw.approve",
      entity_type: "withdraw",
      entity_id: "w1",
      access_kind: "write",
    });
  });
});
