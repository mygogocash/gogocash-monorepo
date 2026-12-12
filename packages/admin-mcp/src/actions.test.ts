import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { describe, it } from "node:test";
import {
  APPROVAL_HEADER,
  APPROVAL_PREFIX,
  canonicalJson,
  loadApproval,
  parseActionCaps,
  parseEnabledActions,
  saveApproval,
  type ActionRuntime,
  type ApprovalRecord,
} from "./actions.js";
import {
  approvalPageAfterSignIn,
  handleApprovalDecision,
} from "./approval-page.js";
import type { AdminMcpClient } from "./client.js";
import { listRegisteredToolNames, runAdminMcpTool } from "./tools.js";

const SECRET = "s".repeat(48);
const NOW_MS = 1_800_000_000_000;
const CLOCK = () => NOW_MS;
const ADMIN_ID = "66f1c2a9e4b07d3a1c5e8f99";
const WITHDRAWAL_ID = "66f1c2a9e4b07d3a1c5e8f20";
const DETAIL = {
  id: WITHDRAWAL_ID,
  status: "pending",
  market: "TH",
  method: "bank_transfer",
  currency: "THB",
  amount_total: 1500.75,
  amount_net: 1485.12,
  fee: 15.63,
  user_id: "66f1c2a9e4b07d3a1c5e8f21",
  created_at: "2026-07-18T16:30:00.000Z",
  updated_at: "2026-07-18T17:30:00.000Z",
  created_day: "2026-07-18",
  updated_day: "2026-07-19",
};

function memoryKv() {
  const map = new Map<string, string>();
  return {
    map,
    get: async (key: string) => map.get(key) ?? null,
    put: async (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function runtime(overrides: Partial<ActionRuntime> = {}) {
  const kv = memoryKv();
  const rt: ActionRuntime = {
    enabled: new Set(["withdraw_approve", "wallet_adjust"]),
    operatorEmail: "ops@gogocash.co",
    kv,
    origin: "https://mcp-admin-preview.gogocash.co",
    secret: SECRET,
    caps: { withdraw_approve: 2000 },
    apiAllowsActions: true,
    now: CLOCK,
    ...overrides,
  };
  return { rt, kv };
}

function client(detail: unknown = DETAIL) {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const c: AdminMcpClient = {
    request: (async (path: string, init?: RequestInit) => {
      calls.push({ path, init });
      if (path.startsWith("/admin/withdrawals/")) return detail;
      if (path === "/admin/profile")
        return { id: ADMIN_ID, email: "ops@gogocash.co" };
      return { ok: true };
    }) as AdminMcpClient["request"],
  };
  return { c, calls };
}

function json(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0]?.text ?? "null") as Record<
    string,
    unknown
  >;
}

const PREPARE = {
  route: "patch_withdraw_id_approve",
  path_params: { id: WITHDRAWAL_ID },
};

describe("action switches", () => {
  it("reads the enabled actions and caps from env", () => {
    assert.deepEqual(
      [...parseEnabledActions(" withdraw_approve, ,WALLET_ADJUST,bad key ")],
      ["withdraw_approve", "wallet_adjust"],
    );
    assert.deepEqual(parseEnabledActions(undefined).size, 0);
    assert.deepEqual(
      parseActionCaps({
        GOGOCASH_ADMIN_MCP_MAX_WITHDRAW_APPROVE: "2000",
        GOGOCASH_ADMIN_MCP_MAX_WALLET_ADJUST: "-1",
        GOGOCASH_ADMIN_MCP_MAX_POINTS_GRANT: "10000000000.000001",
        GOGOCASH_ADMIN_MCP_MAX_CONVERSION_ADD: "-0.30",
        GOGOCASH_ADMIN_MCP_MAX_REWARDS_GIVE: " 0.30 ",
        OTHER: "5",
      }),
      { withdraw_approve: 2000, rewards_give: 0.3 },
      "a negative cap, or one a number can't hold exactly, keeps the action closed",
    );
  });

  it("lists the action tools only with writes and a runtime", () => {
    assert.equal(
      listRegisteredToolNames(true).includes("admin_action_prepare"),
      false,
    );
    assert.equal(
      listRegisteredToolNames(false, true).includes("admin_action_prepare"),
      false,
    );
    assert.equal(
      listRegisteredToolNames(true, true).includes("admin_action_prepare"),
      true,
    );
  });
});

describe("admin_action_prepare", () => {
  it("refuses without a runtime, when switched off, against production, and for ordinary routes", async () => {
    const cases: Array<[Partial<ActionRuntime> | null, unknown, RegExp]> = [
      [null, PREPARE, /not set up/],
      [{ enabled: new Set() }, PREPARE, /switched off/],
      [{ apiAllowsActions: false }, PREPARE, /production/],
      [{}, { route: "post_flash_sales" }, /not a money/],
      [{ caps: {} }, PREPARE, /no amount limit/],
      [
        { caps: { withdraw_approve: 1000 } },
        PREPARE,
        /over the admin MCP limit/,
      ],
    ];
    for (const [overrides, input, message] of cases) {
      const { rt, kv } = runtime(overrides ?? {});
      const { c } = client();
      const result = await runAdminMcpTool(
        "admin_action_prepare",
        {
          client: c,
          writesEnabled: true,
          actions: overrides === null ? undefined : rt,
        },
        input,
      );
      assert.equal(result.isError, true, String(message));
      assert.match(result.content[0]?.text ?? "", message);
      assert.equal(kv.map.size, 0);
    }
  });

  it("stores the exact call as pending and returns an approval link", async () => {
    const { rt, kv } = runtime();
    const { c, calls } = client();
    const result = await runAdminMcpTool(
      "admin_action_prepare",
      { client: c, writesEnabled: true, actions: rt },
      PREPARE,
    );
    assert.equal(result.isError, undefined, result.content[0]?.text);
    const body = json(result);
    assert.match(
      String(body.approval_url),
      /^https:\/\/mcp-admin-preview\.gogocash\.co\/approve\/[a-f0-9]{64}$/,
    );
    assert.deepEqual(
      calls.map((call) => call.path),
      [`/admin/withdrawals/${WITHDRAWAL_ID}`, "/admin/profile"],
      "only reads; nothing changed",
    );
    const record = await loadApproval(kv, body.approval_id);
    assert.ok(record, "the approval was stored");
    assert.equal(record.status, "pending");
    assert.equal(record.path, `/withdraw/${WITHDRAWAL_ID}/approve`);
    assert.equal(record.method, "PATCH");
    assert.equal(record.email, "ops@gogocash.co");
    assert.equal(record.admin_id, ADMIN_ID);
    assert.deepEqual(
      (record.summary as { withdrawal: { amount_total: number } }).withdrawal
        .amount_total,
      1500.75,
    );
  });
});

describe("approval page and admin_action_execute", () => {
  async function prepared() {
    const { rt, kv } = runtime();
    const { c, calls } = client();
    const result = await runAdminMcpTool(
      "admin_action_prepare",
      { client: c, writesEnabled: true, actions: rt },
      PREPARE,
    );
    const id = String(json(result).approval_id);
    return { rt, kv, c, calls, id };
  }

  function approvePost(
    id: string,
    csrf: string,
    cookie: string,
    decision = "approve",
  ) {
    return new Request("https://mcp-admin-preview.gogocash.co/approve", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://mcp-admin-preview.gogocash.co",
        cookie: `__Host-admin-mcp-approve-${id.slice(0, 16)}=${cookie}`,
      },
      body: new URLSearchParams({ approval_id: id, csrf, decision }).toString(),
    });
  }

  it("waits for the person, runs once after Approve, with a token the API can verify", async () => {
    const { rt, kv, c, calls, id } = await prepared();

    const waiting = await runAdminMcpTool(
      "admin_action_execute",
      { client: c, writesEnabled: true, actions: rt },
      { approval_id: id },
    );
    assert.equal(json(waiting).status, "pending");
    assert.equal(calls.length, 2);

    const otherAdmin = await approvalPageAfterSignIn(
      kv,
      id,
      "someone@gogocash.co",
      CLOCK,
    );
    assert.equal(otherAdmin.status, 403);

    const page = await approvalPageAfterSignIn(
      kv,
      id,
      "ops@gogocash.co",
      CLOCK,
    );
    assert.equal(page.status, 200);
    const csrf = /__Host-admin-mcp-approve-[a-f0-9]{16}=([a-f0-9]+)/.exec(
      page.headers.get("set-cookie") ?? "",
    )?.[1];
    assert.ok(csrf);
    const html = await page.text();
    assert.match(html, /Approve a withdrawal/);
    assert.match(html, /1500\.75/);

    const forged = await handleApprovalDecision(
      approvePost(id, csrf, "f".repeat(64)),
      kv,
      CLOCK,
    );
    assert.equal(forged.status, 403);

    const approved = await handleApprovalDecision(
      approvePost(id, csrf, csrf),
      kv,
      CLOCK,
    );
    assert.equal(approved.status, 200);

    const done = await runAdminMcpTool(
      "admin_action_execute",
      { client: c, writesEnabled: true, actions: rt },
      { approval_id: id },
    );
    assert.equal(done.isError, undefined, done.content[0]?.text);
    const call = calls[2];
    assert.equal(call?.path, `/withdraw/${WITHDRAWAL_ID}/approve`);
    assert.equal(call?.init?.method, "PATCH");
    const headers = call?.init?.headers as Record<string, string>;
    assert.equal(headers["idempotency-key"], id);
    assert.equal(headers["x-expected-admin-id"], ADMIN_ID);
    const token = headers[APPROVAL_HEADER];
    const [version, payload, signature] = token.split(".");
    assert.equal(version, "v1");
    assert.equal(
      createHmac("sha256", SECRET).update(`v1.${payload}`).digest("base64url"),
      signature,
    );
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    assert.equal(claims.a, "withdraw_approve");
    assert.equal(claims.m, "PATCH");
    assert.equal(claims.p, `/withdraw/${WITHDRAWAL_ID}/approve`);
    assert.equal(claims.e, "ops@gogocash.co");
    assert.equal(claims.n, id, "every token for one approval carries its id");
    assert.equal(
      claims.h,
      createHash("sha256")
        .update(canonicalJson(JSON.parse(String(call?.init?.body))))
        .digest("hex"),
    );

    const replay = await runAdminMcpTool(
      "admin_action_execute",
      { client: c, writesEnabled: true, actions: rt },
      { approval_id: id },
    );
    assert.equal(replay.isError, true);
    assert.equal(calls.length, 3);
  });

  it("runs nothing after Reject", async () => {
    const { rt, kv, c, calls, id } = await prepared();
    const page = await approvalPageAfterSignIn(
      kv,
      id,
      "ops@gogocash.co",
      CLOCK,
    );
    const csrf = /__Host-admin-mcp-approve-[a-f0-9]{16}=([a-f0-9]+)/.exec(
      page.headers.get("set-cookie") ?? "",
    )?.[1] as string;
    await handleApprovalDecision(
      approvePost(id, csrf, csrf, "reject"),
      kv,
      CLOCK,
    );
    const rejected = await runAdminMcpTool(
      "admin_action_execute",
      { client: c, writesEnabled: true, actions: rt },
      { approval_id: id },
    );
    assert.equal(rejected.isError, true);
    assert.equal(calls.length, 2);
  });

  it("runs nothing for another admin's approved call", async () => {
    const { rt, kv, c, calls, id } = await prepared();
    const record = (await loadApproval(kv, id)) as ApprovalRecord;
    await saveApproval(kv, { ...record, status: "approved" }, NOW_MS / 1000);
    const other = await runAdminMcpTool(
      "admin_action_execute",
      {
        client: c,
        writesEnabled: true,
        actions: { ...rt, operatorEmail: "someone@gogocash.co" },
      },
      { approval_id: id },
    );
    assert.equal(other.isError, true);
    assert.equal(calls.length, 2, "no API call");
    assert.equal((await loadApproval(kv, id))?.status, "approved");
  });

  it("keeps an answer when a page shown earlier is shown again", async () => {
    const { kv, id } = await prepared();
    const page = await approvalPageAfterSignIn(
      kv,
      id,
      "ops@gogocash.co",
      CLOCK,
    );
    const csrf = /__Host-admin-mcp-approve-[a-f0-9]{16}=([a-f0-9]+)/.exec(
      page.headers.get("set-cookie") ?? "",
    )?.[1] as string;
    await handleApprovalDecision(
      approvePost(id, csrf, csrf, "reject"),
      kv,
      CLOCK,
    );
    const again = await approvalPageAfterSignIn(
      kv,
      id,
      "ops@gogocash.co",
      CLOCK,
    );
    assert.equal(again.status, 404);
    assert.equal((await loadApproval(kv, id))?.status, "rejected");
  });

  it("lets two approvals open in two tabs each keep their own cookie", async () => {
    const first = await prepared();
    const { kv } = first;
    const { c } = client();
    const second = await runAdminMcpTool(
      "admin_action_prepare",
      { client: c, writesEnabled: true, actions: first.rt },
      PREPARE,
    );
    const secondId = String(json(second).approval_id);
    const cookieOf = async (id: string) =>
      /__Host-admin-mcp-approve-([a-f0-9]{16})=([a-f0-9]+)/.exec(
        (
          await approvalPageAfterSignIn(kv, id, "ops@gogocash.co", CLOCK)
        ).headers.get("set-cookie") ?? "",
      );
    const a = await cookieOf(first.id);
    const b = await cookieOf(secondId);
    assert.notEqual(a?.[1], b?.[1]);
    const answered = await handleApprovalDecision(
      approvePost(first.id, a?.[2] as string, a?.[2] as string),
      kv,
      CLOCK,
    );
    assert.equal(answered.status, 200);
  });

  it("expires", async () => {
    const { rt, kv, c, id } = await prepared();
    const record = (await loadApproval(kv, id)) as ApprovalRecord;
    await saveApproval(kv, { ...record, status: "approved", expires_at: 1 }, 0);
    const result = await runAdminMcpTool(
      "admin_action_execute",
      { client: c, writesEnabled: true, actions: rt },
      { approval_id: id },
    );
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /expired/);
    assert.ok(
      [...kv.map.keys()].every((key) => key.startsWith(APPROVAL_PREFIX)),
    );
  });
});

describe("amount limits on the call body", () => {
  const ADJUST = {
    route: "post_wallets_userid_adjust",
    path_params: { userId: "66f1c2a9e4b07d3a1c5e8f21" },
  };

  it("refuses an over-limit wallet adjustment before storing anything", async () => {
    const { rt, kv } = runtime({ caps: { wallet_adjust: 50 } });
    const { c } = client();
    const over = await runAdminMcpTool(
      "admin_action_prepare",
      { client: c, writesEnabled: true, actions: rt },
      { ...ADJUST, body: { type: "credit", amount: 75 } },
    );
    assert.equal(over.isError, true);
    assert.match(over.content[0]?.text ?? "", /over the admin MCP limit/);
    assert.equal(kv.map.size, 0);
    const ok = await runAdminMcpTool(
      "admin_action_prepare",
      { client: c, writesEnabled: true, actions: rt },
      { ...ADJUST, body: { type: "credit", amount: 50 } },
    );
    assert.equal(ok.isError, undefined, ok.content[0]?.text);
    assert.equal((json(ok).summary as { limit: number }).limit, 50);
  });

  it("reads string amounts exactly, to the millionth", async () => {
    const { rt, kv } = runtime({ caps: { wallet_adjust: 50 } });
    const { c } = client();
    const over = await runAdminMcpTool(
      "admin_action_prepare",
      { client: c, writesEnabled: true, actions: rt },
      { ...ADJUST, body: { type: "credit", amount: "50.000001" } },
    );
    assert.equal(over.isError, true);
    assert.match(over.content[0]?.text ?? "", /over the admin MCP limit/);
    assert.equal(kv.map.size, 0);
    const ok = await runAdminMcpTool(
      "admin_action_prepare",
      { client: c, writesEnabled: true, actions: rt },
      { ...ADJUST, body: { type: "credit", amount: "50.00" } },
    );
    assert.equal(ok.isError, undefined, ok.content[0]?.text);
  });

  it("totals a reward batch in one currency and keeps a mixed batch closed", async () => {
    const { rt, kv } = runtime({
      enabled: new Set(["rewards_give"]),
      caps: { rewards_give: 0.3 },
    });
    const { c } = client();
    const give = (rows: unknown[]) =>
      runAdminMcpTool(
        "admin_action_prepare",
        { client: c, writesEnabled: true, actions: rt },
        { route: "post_rewards_give", body: { rows } },
      );
    const ok = await give([
      { amount: "0.10", currency: "THB" },
      { amount: 0.2, currency: "THB" },
    ]);
    assert.equal(ok.isError, undefined, ok.content[0]?.text);
    const over = await give([
      { amount: "0.10", currency: "THB" },
      { amount: "0.21", currency: "THB" },
    ]);
    assert.match(over.content[0]?.text ?? "", /over the admin MCP limit/);
    const mixed = await give([
      { amount: "0.10", currency: "THB" },
      { amount: "0.10", currency: "USD" },
    ]);
    assert.match(
      mixed.content[0]?.text ?? "",
      /no amount the admin MCP limit can check/,
    );
    assert.equal(kv.map.size, 1, "only the one good batch was stored");
  });

  it("keeps a capped call with no amount closed", async () => {
    const { rt, kv } = runtime({ caps: { wallet_adjust: 50 } });
    const { c } = client();
    const result = await runAdminMcpTool(
      "admin_action_prepare",
      { client: c, writesEnabled: true, actions: rt },
      { ...ADJUST, body: { type: "credit" } },
    );
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /no amount/);
    assert.equal(kv.map.size, 0);
  });
});
