/**
 * #5708 S18 slice 2: `get_withdrawal_detail`, the redacted withdrawal read.
 * A read only, shared by the remote Admin MCP and the in-page WebMCP agent.
 * The id is checked before the API is called, and only the fields the
 * description names are passed on. A sensitive field on the API's answer
 * fails the leak pin.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { advertisedWithdrawalDetailSchema } from "./advertised-schemas.js";
import { ADMIN_WEB_READ_TOOLS, adminWebReadToolSpecs } from "./browser.js";
import type { AdminMcpClient } from "./client.js";
import { TOOL_DESCRIPTIONS, TOOL_INPUT_SCHEMAS } from "./tool-schemas.js";
import { listRegisteredToolNames, runAdminMcpTool } from "./tools.js";

const TOOL = "get_withdrawal_detail";
const ID = "66f1c2a9e4b07d3a1c5e8f20";

const DETAIL = {
  id: ID,
  status: "pending",
  market: "TH",
  method: "bank_transfer",
  currency: "THB",
  amount_total: 1500.75,
  amount_net: 1485.12,
  fee: 15.63,
  mycashback_amount: 200.99,
  user_id: "66f1c2a9e4b07d3a1c5e8f21",
  created_at: "2026-07-18T16:30:00.000Z",
  updated_at: "2026-07-18T17:30:00.000Z",
  created_day: "2026-07-18",
  updated_day: "2026-07-19",
  flagged: true,
  rejection_code: "payout_details_expired",
  withdraw_mode: "manual",
  payout_correction: {
    fields: ["account_number"],
    expires_day: "2026-08-02",
  },
};

const SECRETS = [
  "1234567890",
  "9876543210",
  "Bangkok Bank",
  "Somchai Rakdee",
  "somchai@example.com",
  "+66812345678",
  "1103700123456",
  "99/1 Sukhumvit Road",
  "https://cdn.example/slip.png",
  "secret-token-value",
];

function capture(body: unknown = DETAIL) {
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

describe("get_withdrawal_detail is a read tool (#5708)", () => {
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

  it("reads GET /admin/withdrawals/:id and keeps the fields it names", async () => {
    const { result, paths } = await run({ id: ID });

    assert.equal(result.isError, undefined);
    assert.equal(paths[0], `/admin/withdrawals/${ID}`);
    assert.deepEqual(payload(result), DETAIL);
  });

  it("refuses an id that is not 24 hex before calling the API", async () => {
    for (const id of ["not-an-id", "123", `${ID}ff`, "somchai@example.com"]) {
      const { result, paths } = await run({ id });
      assert.equal(result.isError, true, id);
      assert.equal(paths.length, 0, id);
    }
  });

  it("drops a sensitive field the API adds, including one hiding in a name", async () => {
    const { result } = await run(
      { id: ID },
      {
        ...DETAIL,
        account_no: "1234567890",
        account_number: "9876543210",
        account_name: "Somchai Rakdee",
        bank_name: "Bangkok Bank",
        email: "somchai@example.com",
        phone: "+66812345678",
        national_id: "1103700123456",
        address: "99/1 Sukhumvit Road",
        slip_file: "https://cdn.example/slip.png",
        token: "secret-token-value",
        status: "Somchai Rakdee",
        user_id: { _id: DETAIL.user_id, email: "somchai@example.com" },
        payout_correction: {
          fields: ["account_number", "1234567890"],
          expires_day: "2026-08-02",
          note: "Somchai Rakdee",
        },
      },
    );

    const text = JSON.stringify(payload(result));
    for (const secret of SECRETS) {
      assert.equal(text.includes(secret), false, secret);
    }
    const body = payload(result) as { status: string; user_id: string };
    assert.equal(body.status, "unknown");
    assert.equal(body.user_id, DETAIL.user_id);
  });

  it("withholds the answer when money is finer than 2 decimals", async () => {
    const uncut = await run({ id: ID }, { ...DETAIL, amount_total: 1500.759 });
    assert.equal(payload(uncut.result), null);
    assert.equal(
      JSON.stringify(payload(uncut.result)).includes("1500.759"),
      false,
    );

    const cut = await run({ id: ID }, { ...DETAIL, fee: 15.6 });
    assert.equal((payload(cut.result) as { fee: unknown }).fee, 15.6);
  });

  it("does not echo a digit payout string as status, method, or rejection_code", async () => {
    const payout = "9876543210";
    const { result } = await run(
      { id: ID },
      {
        ...DETAIL,
        status: payout,
        method: payout,
        rejection_code: payout,
      },
    );

    const body = payload(result) as {
      status: string;
      method: string;
      rejection_code: string | null;
    };
    assert.equal(JSON.stringify(body).includes(payout), false);
    assert.equal(body.status, "unknown");
    assert.equal(body.method, "unknown");
    assert.equal(body.rejection_code, null);
  });

  it("advertises the same id the handler requires", () => {
    assert.equal(
      advertisedWithdrawalDetailSchema.safeParse({ id: ID }).success,
      true,
    );
    assert.equal(
      advertisedWithdrawalDetailSchema.safeParse({ id: "nope" }).success,
      false,
    );
  });
});
