/**
 * #5708 S18 slice 1: `get_dashboard_numbers`, the first new WebMCP read
 * (founder decision Q7 of 7 Nov 2026: dashboard numbers first). A read only,
 * shared by the remote Admin MCP and the admin's in-page WebMCP agent. It
 * takes a window and a market, validated before the API is called, says
 * what its numbers mean as S16's rules ask, and passes on only the fields it
 * names, whatever else the API sends.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { advertisedDashboardNumbersSchema } from "./advertised-schemas.js";
import { ADMIN_WEB_READ_TOOLS, adminWebReadToolSpecs } from "./browser.js";
import { AdminMcpApiError, type AdminMcpClient } from "./client.js";
import { TOOL_DESCRIPTIONS, TOOL_INPUT_SCHEMAS } from "./tool-schemas.js";
import { listRegisteredToolNames, runAdminMcpTool } from "./tools.js";

const TOOL = "get_dashboard_numbers";

/** The API's answer for one window, as `GET /admin/dashboard/numbers` sends it. */
const NUMBERS = {
  range: "30d",
  period: {
    from: "2026-06-18T17:00:00.000Z",
    to: "2026-07-18T12:00:00.000Z",
  },
  market: null,
  members: { total: 120, joined_in_period: 7, joined_in_prior_period: 4 },
  conversions: {
    count: 9,
    prior_count: 6,
    by_currency: [
      { currency: "THB", conversions: 7, sale_amount: 1000.5, payout: 50.25 },
      { currency: "USD", conversions: 2, sale_amount: 40.12, payout: 2.5 },
    ],
    prior_by_currency: [
      { currency: "THB", conversions: 6, sale_amount: 900, payout: 45 },
    ],
  },
  withdrawals: {
    currency: "THB",
    pending: {
      count: 3,
      total: 1500.75,
      oldest_at: "2026-07-10T03:00:00.000Z",
    },
    approved: { count: 4, total: 2000 },
    rejected: { count: 1 },
    pending_over_48h: 2,
    awaiting_bank_details: [
      { currency: "THB", count: 2, total: 1500.5 },
      { currency: "USD", count: 1, total: 12.34 },
    ],
  },
  last_updated: "2026-07-18T12:00:00.000Z",
};

function capture(body: unknown = NUMBERS) {
  const paths: string[] = [];
  const client: AdminMcpClient = {
    request: (async (path: string, init?: RequestInit) => {
      assert.equal(init?.method ?? "GET", "GET", "a read sends GET only");
      paths.push(path);
      return body;
    }) as AdminMcpClient["request"],
  };
  return { client, paths };
}

async function run(input: unknown, body?: unknown) {
  const { client, paths } = capture(body);
  const result = await runAdminMcpTool(
    TOOL,
    { client, writesEnabled: false },
    input,
  );
  return { result, paths };
}

function sent(path: string | undefined): URL {
  assert.ok(path, "the tool called the API");
  return new URL(path, "https://api.test");
}

function payload(result: { content: Array<{ text: string }> }): unknown {
  return JSON.parse(result.content[0]?.text ?? "undefined") as unknown;
}

describe("get_dashboard_numbers is a read tool (#5708)", () => {
  it("is registered with writes off, and offered to the in-page agent as read-only", () => {
    assert.ok(listRegisteredToolNames(false).includes(TOOL));
    assert.ok(ADMIN_WEB_READ_TOOLS.includes(TOOL));
    const spec = adminWebReadToolSpecs().find((tool) => tool.name === TOOL);
    assert.deepEqual(spec?.annotations, {
      readOnlyHint: true,
      untrustedContentHint: true,
    });
  });

  it("reads GET /admin/dashboard/numbers for 30 days and every market by default", async () => {
    const { result, paths } = await run({});

    assert.equal(result.isError, undefined);
    assert.equal(paths.length, 1);
    const url = sent(paths[0]);
    assert.equal(url.pathname, "/admin/dashboard/numbers");
    assert.deepEqual([...url.searchParams], [["range", "30d"]]);
  });

  it("sends each window it takes, and a market upper-cased", async () => {
    for (const range of ["7d", "30d", "90d", "all"]) {
      const { result, paths } = await run({ range, market: "vn" });
      assert.equal(result.isError, undefined, range);
      const url = sent(paths[0]);
      assert.equal(url.searchParams.get("range"), range);
      assert.equal(url.searchParams.get("market"), "VN");
    }
  });

  it("refuses any other window or market before the API is called", async () => {
    for (const input of [
      { range: "custom:2026-07-01:2026-07-02" },
      { range: "7D" },
      { range: "14d" },
      { range: "" },
      { range: 7 },
      { range: "x".repeat(500) },
      { market: "VNM" },
      { market: "T1" },
      { market: "" },
      { market: "x".repeat(500) },
    ]) {
      const { result, paths } = await run(input);
      assert.equal(result.isError, true, JSON.stringify(input).slice(0, 60));
      assert.equal(paths.length, 0, JSON.stringify(input).slice(0, 60));
    }
  });

  it("reports a refusal as the short API error, never its body", async () => {
    const client: AdminMcpClient = {
      request: (async () => {
        throw new AdminMcpApiError(
          403,
          "This record is outside your assigned markets.",
        );
      }) as AdminMcpClient["request"],
    };

    const result = await runAdminMcpTool(
      TOOL,
      { client, writesEnabled: false },
      { market: "VN" },
    );

    assert.equal(result.isError, true);
    assert.equal(result.content[0]?.text, "API 403");
  });
});

describe("get_dashboard_numbers passes on only the fields it names (#5708)", () => {
  it("passes the API's numbers through unchanged", async () => {
    const { result } = await run({});

    assert.deepEqual(payload(result), NUMBERS);
  });

  it("drops every field the description does not name, at every level", async () => {
    const { result } = await run(
      {},
      {
        ...NUMBERS,
        growth_truth: { registered_users: 999 },
        alerts: [{ title: "Partner text" }],
        members: {
          ...NUMBERS.members,
          mycashback: 777,
          email: "member@example.com",
        },
        conversions: {
          ...NUMBERS.conversions,
          topOffers: [{ offerName: "Partner text" }],
          by_currency: [
            {
              ...NUMBERS.conversions.by_currency[0],
              memberCashback: 12,
              gogocashShare: 38.25,
            },
          ],
        },
        withdrawals: {
          ...NUMBERS.withdrawals,
          pending: {
            ...NUMBERS.withdrawals.pending,
            user_id: "665f0c0ffee00000000000a1",
          },
          awaiting_bank_details: [
            { currency: "THB", count: 2, total: 1500.5, account_no: "123-4" },
          ],
        },
      },
    );

    const text = JSON.stringify(payload(result));
    for (const leaked of [
      "growth_truth",
      "999",
      "alerts",
      "Partner text",
      "mycashback",
      "777",
      "member@example.com",
      "topOffers",
      "memberCashback",
      "gogocashShare",
      "user_id",
      "account_no",
      "123-4",
    ]) {
      assert.ok(!text.includes(leaked), leaked);
    }
    assert.deepEqual(
      (payload(result) as typeof NUMBERS).conversions.by_currency,
      [NUMBERS.conversions.by_currency[0]],
    );
  });

  it("never passes an object or a list where it names a number or a word", async () => {
    const { result } = await run(
      {},
      {
        ...NUMBERS,
        market: { $ne: null },
        members: {
          total: { email: "member@example.com" },
          joined_in_period: [1],
        },
      },
    );

    const numbers = payload(result) as Record<string, Record<string, unknown>>;
    assert.equal(numbers.market, undefined);
    assert.equal(numbers.members?.total, undefined);
    assert.equal(numbers.members?.joined_in_period, undefined);
    assert.ok(!JSON.stringify(numbers).includes("member@example.com"));
  });

  it("answers null for a body that is not one object, never the body", async () => {
    for (const body of [null, "<html>login</html>", [NUMBERS], 42]) {
      const { result } = await run({}, body);
      assert.equal(result.isError, undefined);
      assert.equal(payload(result), null, JSON.stringify(body).slice(0, 40));
    }
  });

  it("keeps a missing bank-details total as null, never 0 or an empty list", async () => {
    const { result } = await run(
      {},
      {
        ...NUMBERS,
        withdrawals: { ...NUMBERS.withdrawals, awaiting_bank_details: null },
      },
    );

    const numbers = payload(result) as typeof NUMBERS;
    assert.equal(numbers.withdrawals.awaiting_bank_details, null);
  });
});

describe("get_dashboard_numbers says what its numbers mean (#5706 S16 rules)", () => {
  const text = TOOL_DESCRIPTIONS[TOOL] ?? "";

  it("names its input, result shape, units, country scope and that it is one object, not a page", () => {
    assert.match(text, /\bInput: range \(7d, 30d, 90d or all/);
    assert.match(text, /\bmarket\b/);
    assert.match(
      text,
      /\bResult: \{ range, period: \{ from, to \}, market, members: /,
    );
    for (const field of [
      "joined_in_period",
      "prior_count",
      "by_currency",
      "sale_amount",
      "payout",
      "pending_over_48h",
      "awaiting_bank_details",
      "last_updated",
    ]) {
      assert.match(text, new RegExp(`\\b${field}\\b`), field);
    }
    assert.match(text, /\bUnits: /);
    assert.match(text, /Not paged: one object\./);
    assert.doesNotMatch(text, /\bPage size: /);
  });

  it("tells the agent to cut money to 2 decimals with its currency, and never to add currencies", () => {
    assert.match(
      text,
      /cut, never rounded, to 2 decimals, with its currency code/,
    );
    assert.match(text, /never add amounts in different currencies/);
    assert.match(text, /withdrawal totals are THB/);
  });

  it("says a day is a Bangkok calendar day, and that the queue is now whatever the window", () => {
    assert.match(text, /Bangkok calendar day \(UTC\+7\)/);
    assert.match(text, /Bangkok calendar days ending today, today included/);
    assert.match(text, /queue right now, whatever range says/);
  });

  it("says the server holds it to the admin's markets, refuses a market outside them, and leaves out what has no market", () => {
    assert.match(text, /Scope: [^.]*your assigned markets/);
    assert.match(text, /outside them is refused \(API 403\)/);
    assert.match(text, /MyCashback/);
  });

  it("offers range as a closed set and market as two letters, in tools/list and in the stdio schema", () => {
    assert.deepEqual(TOOL_INPUT_SCHEMAS[TOOL], {
      type: "object",
      properties: {
        range: { type: "string", enum: ["7d", "30d", "90d", "all"] },
        market: {
          type: "string",
          pattern: "^[A-Za-z]{2}$",
          minLength: 2,
          maxLength: 2,
        },
      },
      additionalProperties: false,
    });
    for (const range of ["7d", "30d", "90d", "all"]) {
      assert.equal(
        advertisedDashboardNumbersSchema.safeParse({ range }).success,
        true,
        range,
      );
    }
    for (const input of [
      { range: "7D" },
      { range: "custom:2026-07-01:2026-07-02" },
      { market: "THA" },
      { market: "T1" },
    ]) {
      assert.equal(
        advertisedDashboardNumbersSchema.safeParse(input).success,
        false,
        JSON.stringify(input),
      );
    }
    assert.equal(advertisedDashboardNumbersSchema.safeParse({}).success, true);
  });
});
