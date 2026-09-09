import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AdminMcpClient } from "./client.js";
import { listRegisteredToolNames, runAdminMcpTool } from "./tools.js";

function client(
  handler: (path: string, init?: RequestInit) => Promise<unknown>,
): AdminMcpClient {
  return { request: handler as AdminMcpClient["request"] };
}

describe("runAdminMcpTool", () => {
  it("lists read tools without writes", () => {
    assert.ok(listRegisteredToolNames(false).includes("admin_whoami"));
    assert.equal(
      listRegisteredToolNames(false).includes("approve_offer"),
      false,
    );
  });

  it("pings without calling the API", async () => {
    const result = await runAdminMcpTool(
      "ping",
      { client: client(async () => ({})), writesEnabled: false },
      {},
    );
    assert.equal(result.isError, undefined);
    assert.match(result.content[0]?.text ?? "", /gogocash-admin-mcp/);
  });

  it("redacts user search rows and classifies the query", async () => {
    const result = await runAdminMcpTool(
      "search_users",
      {
        client: client(async () => ({
          total: 1,
          data: [
            {
              _id: "507f1f77bcf86cd799439011",
              email: "member@example.com",
              phone: "+66123456789",
              status: "active",
              market: "TH",
            },
          ],
        })),
        writesEnabled: false,
      },
      { search: "member@example.com" },
    );
    const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
      query_kind: string;
      data: Array<Record<string, unknown>>;
    };
    assert.equal(payload.query_kind, "email");
    assert.equal(payload.data[0]?.email, undefined);
    assert.equal(payload.data[0]?.phone, undefined);
    assert.equal(payload.data[0]?.status, "active");
  });

  it("refuses writes without confirm and without the flag", async () => {
    const calls: string[] = [];
    const ctx = {
      client: client(async (path) => {
        calls.push(path);
        return {};
      }),
      writesEnabled: false,
    };
    const disabled = await runAdminMcpTool("approve_offer", ctx, {
      id: "abc",
      confirm: true,
    });
    assert.equal(disabled.isError, true);
    const missingConfirm = await runAdminMcpTool(
      "approve_offer",
      { ...ctx, writesEnabled: true },
      { id: "abc" },
    );
    assert.equal(missingConfirm.isError, true);
    assert.equal(calls.length, 0);
  });

  it("patches tracking only after confirm", async () => {
    const calls: Array<{ path: string; method?: string }> = [];
    const result = await runAdminMcpTool(
      "update_offer_tracking",
      {
        client: client(async (path, init) => {
          calls.push({ path, method: init?.method });
          return { ok: true };
        }),
        writesEnabled: true,
      },
      {
        id: "507f1f77bcf86cd799439011",
        tracking_link: "https://involve.asia/x",
        confirm: true,
      },
    );
    assert.equal(result.isError, undefined);
    assert.deepEqual(calls, [
      {
        path: "/admin/offer/507f1f77bcf86cd799439011/tracking",
        method: "PATCH",
      },
    ]);
  });

  it("reads admin offer detail and redacts withdrawal accounts", async () => {
    const offer = await runAdminMcpTool(
      "get_offer",
      {
        client: client(async (path) => {
          assert.equal(path, "/offer/admin/abc");
          return { _id: "abc" };
        }),
        writesEnabled: false,
      },
      { id: "abc" },
    );
    assert.equal(offer.isError, undefined);

    const withdrawals = await runAdminMcpTool(
      "list_withdrawals",
      {
        client: client(async () => ({
          data: [
            {
              _id: "w1",
              status: "pending",
              amount: 100,
              account_no: "1234567890",
              address: "secret-wallet",
              email: "member@example.com",
            },
          ],
        })),
        writesEnabled: false,
      },
      {},
    );
    const payload = JSON.parse(withdrawals.content[0]?.text ?? "{}") as {
      data: Array<Record<string, unknown>>;
    };
    assert.equal(payload.data[0]?.account_no, undefined);
    assert.equal(payload.data[0]?.address, undefined);
    assert.equal(payload.data[0]?.email, undefined);
    assert.equal(payload.data[0]?.status, "pending");
  });

  it("strips populated user documents from withdrawals and conversions", async () => {
    const withdrawals = await runAdminMcpTool(
      "list_withdrawals",
      {
        client: client(async () => ({
          data: [
            {
              _id: "w1",
              status: "pending",
              user_id: { _id: "u1", email: "member@example.com" },
            },
          ],
        })),
        writesEnabled: false,
      },
      {},
    );
    const withdrawPayload = JSON.parse(
      withdrawals.content[0]?.text ?? "{}",
    ) as { data: Array<Record<string, unknown>> };
    assert.equal(withdrawPayload.data[0]?.user_id, "u1");

    const conversions = await runAdminMcpTool(
      "list_conversions",
      {
        client: client(async () => ({
          data: [
            {
              _id: "c1",
              status: "pending",
              email: "member@example.com",
              user_id: { _id: "u1", phone: "+66111" },
            },
          ],
        })),
        writesEnabled: false,
      },
      {},
    );
    const conversionPayload = JSON.parse(
      conversions.content[0]?.text ?? "{}",
    ) as { data: Array<Record<string, unknown>> };
    assert.equal(conversionPayload.data[0]?.email, undefined);
    assert.equal(conversionPayload.data[0]?.user_id, "u1");
  });

  it("saves top brands as the API brands list, not offer_ids", async () => {
    let body: string | undefined;
    const result = await runAdminMcpTool(
      "save_top_brands",
      {
        client: client(async (_path, init) => {
          body = typeof init?.body === "string" ? init.body : undefined;
          return { ok: true };
        }),
        writesEnabled: true,
      },
      { offer_ids: ["507f1f77bcf86cd799439011"], confirm: true },
    );
    assert.equal(result.isError, undefined);
    assert.equal(
      body,
      JSON.stringify({
        brands: [{ offerId: "507f1f77bcf86cd799439011", cashback: "" }],
      }),
    );
  });
});
