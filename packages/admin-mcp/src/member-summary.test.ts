/**
 * #5708 S18 slice 3: `get_member_summary`, the redacted member read.
 * A read only, shared by the remote Admin MCP and the in-page WebMCP agent.
 * The id is checked before the API is called, and only the fields the
 * description names are passed on. A sensitive field on the API's answer
 * fails the leak pin. Money finer than 2 decimals withholds the answer.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { advertisedMemberSummarySchema } from "./advertised-schemas.js";
import { ADMIN_WEB_READ_TOOLS, adminWebReadToolSpecs } from "./browser.js";
import type { AdminMcpClient } from "./client.js";
import { TOOL_DESCRIPTIONS, TOOL_INPUT_SCHEMAS } from "./tool-schemas.js";
import { listRegisteredToolNames, runAdminMcpTool } from "./tools.js";

const TOOL = "get_member_summary";
const ID = "66f1c2a9e4b07d3a1c5e8f20";

const SUMMARY = {
  id: ID,
  market: "TH",
  member_since_day: "2026-07-18",
  status: "active",
  membership: "gogopass",
  counts: { conversions: 4, withdrawals: 1 },
  money: [
    { currency: "THB", cashback_total: 15.75, withdrawn_total: 100.99 },
    { currency: "USD", cashback_total: 2.5, withdrawn_total: 0 },
    { currency: "unknown", cashback_total: 1.1, withdrawn_total: 0 },
  ],
  flags: {
    wallet_frozen: true,
    deletion_scheduled: true,
    email_verified: true,
    phone_verified: true,
    linked_mycashback: true,
  },
};

const SECRETS = [
  "1234567890",
  "9876543210",
  "12345678",
  "Bangkok Bank",
  "Somchai Rakdee",
  "somchai@example.com",
  "+66812345678",
  "1103700123456",
  "99/1 Sukhumvit Road",
  "device-9f3a",
  "secret-token-value",
];

function capture(body: unknown = SUMMARY) {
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

function payload(result: { content: Array<{ text: string }> }): unknown {
  return JSON.parse(result.content[0]?.text ?? "undefined") as unknown;
}

describe("get_member_summary is a read tool (#5708)", () => {
  it("is registered with writes off, and offered to the in-page agent as read-only", () => {
    assert.ok(listRegisteredToolNames(false).includes(TOOL));
    assert.ok(ADMIN_WEB_READ_TOOLS.includes(TOOL));
    const spec = adminWebReadToolSpecs().find((tool) => tool.name === TOOL);
    assert.deepEqual(spec?.annotations, {
      readOnlyHint: true,
      untrustedContentHint: true,
    });
    assert.equal(spec?.description, TOOL_DESCRIPTIONS[TOOL]);
    assert.deepEqual(spec?.inputSchema, TOOL_INPUT_SCHEMAS[TOOL]);
  });

  it("reads GET /admin/members/:id/summary and keeps the fields it names", async () => {
    const { result, paths } = await run({ id: ID });

    assert.equal(result.isError, undefined);
    assert.equal(paths[0], `/admin/members/${ID}/summary`);
    assert.deepEqual(payload(result), SUMMARY);
  });

  it("refuses an id that is not 24 hex before calling the API", async () => {
    for (const id of ["not-an-id", "123", `${ID}ff`, "somchai@example.com"]) {
      const { result, paths } = await run({ id });
      assert.equal(result.isError, true, id);
      assert.equal(paths.length, 0, id);
    }
  });

  it("drops a sensitive field the API adds, and does not echo a digit token", async () => {
    const payout = "9876543210";
    const { result } = await run(
      { id: ID },
      {
        ...SUMMARY,
        account_no: "1234567890",
        account_number: payout,
        account_name: "Somchai Rakdee",
        bank_name: "Bangkok Bank",
        email: "somchai@example.com",
        phone: "+66812345678",
        national_id: "1103700123456",
        address: "99/1 Sukhumvit Road",
        device_id: "device-9f3a",
        token: "secret-token-value",
        status: payout,
        membership: payout,
        market: "Vietnam",
        money: [
          { currency: "THB", cashback_total: 15.75, withdrawn_total: 100.99 },
          { currency: payout, cashback_total: 1.1, withdrawn_total: 0 },
          { currency: "12345678", cashback_total: 0, withdrawn_total: 0 },
          { currency: "usd", cashback_total: 2.5, withdrawn_total: 0 },
        ],
        flags: {
          ...SUMMARY.flags,
          phone_verified: "+66812345678",
        },
      },
    );

    const text = JSON.stringify(payload(result));
    for (const secret of SECRETS) {
      assert.equal(text.includes(secret), false, secret);
    }
    assert.equal(text.includes("Vietnam"), false);
    assert.equal(text.includes("usd"), false);
    const body = payload(result) as {
      status: string;
      membership: string;
      market: string | null;
      money: Array<{ currency: string }>;
      flags: { phone_verified: boolean };
    };
    assert.equal(body.status, "unknown");
    assert.equal(body.membership, "none");
    assert.equal(body.market, null);
    assert.equal(body.flags.phone_verified, false);
    assert.deepEqual(
      body.money.map((line) => line.currency),
      ["THB", "unknown", "unknown", "unknown"],
    );
  });

  it("withholds the answer when money is finer than 2 decimals", async () => {
    const uncut = await run(
      { id: ID },
      {
        ...SUMMARY,
        money: [
          {
            currency: "THB",
            cashback_total: 1500.759,
            withdrawn_total: 100.99,
          },
        ],
      },
    );
    assert.equal(payload(uncut.result), null);
    assert.equal(
      JSON.stringify(payload(uncut.result)).includes("1500.759"),
      false,
    );
  });

  it("withholds the answer when a count is not a whole number, or the day is not a day", async () => {
    const fraction = await run(
      { id: ID },
      { ...SUMMARY, counts: { conversions: 1.5, withdrawals: 1 } },
    );
    assert.equal(payload(fraction.result), null);

    const negative = await run(
      { id: ID },
      { ...SUMMARY, counts: { conversions: -1, withdrawals: 1 } },
    );
    assert.equal(payload(negative.result), null);

    const day = await run(
      { id: ID },
      { ...SUMMARY, member_since_day: "18 July 2026" },
    );
    assert.equal(payload(day.result), null);
  });

  it("advertises the same id the handler requires", () => {
    assert.equal(
      advertisedMemberSummarySchema.safeParse({ id: ID }).success,
      true,
    );
    assert.equal(
      advertisedMemberSummarySchema.safeParse({ id: "nope" }).success,
      false,
    );
  });
});
