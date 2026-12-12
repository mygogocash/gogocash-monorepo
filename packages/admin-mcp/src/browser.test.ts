import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AdminMcpApiError, type AdminMcpClient } from "./client.js";
import { ALLOWED_WRITE_TOOLS, DENIED_ADMIN_MCP_TOOLS } from "./deny.js";
import { CATALOG_TOOL_NAMES, listRegisteredToolNames } from "./tools.js";
import { TOOL_DESCRIPTIONS, TOOL_INPUT_SCHEMAS } from "./tool-schemas.js";
import {
  ADMIN_WEB_READ_TOOLS,
  adminWebReadToolSpecs,
  runAdminWebReadTool,
} from "./browser.js";

function client(
  handler: (path: string, init?: RequestInit) => Promise<unknown>,
): AdminMcpClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    request: (async (path: string, init?: RequestInit) => {
      calls.push(path);
      return handler(path, init);
    }) as AdminMcpClient["request"],
  };
}

describe("browser read catalog", () => {
  it("offers exactly the curated Admin MCP read tools, minus the API-less ping", () => {
    assert.deepEqual(
      [...ADMIN_WEB_READ_TOOLS],
      listRegisteredToolNames(false).filter(
        (name) => name !== "ping" && !CATALOG_TOOL_NAMES.includes(name),
      ),
    );
    for (const name of CATALOG_TOOL_NAMES) {
      assert.equal(ADMIN_WEB_READ_TOOLS.includes(name), false, name);
    }
  });

  it("never offers a write or denied tool", () => {
    const offered = new Set(adminWebReadToolSpecs().map((spec) => spec.name));
    for (const name of [...ALLOWED_WRITE_TOOLS, ...DENIED_ADMIN_MCP_TOOLS]) {
      assert.equal(offered.has(name), false, `${name} must not be offered`);
    }
  });

  it("reuses the Admin MCP descriptions and schemas, all read-only and untrusted", () => {
    for (const spec of adminWebReadToolSpecs()) {
      assert.equal(spec.description, TOOL_DESCRIPTIONS[spec.name]);
      assert.deepEqual(spec.inputSchema, TOOL_INPUT_SCHEMAS[spec.name]);
      assert.equal(spec.annotations.readOnlyHint, true);
      // Even whoami carries free text: an operator can rename themselves.
      assert.equal(
        spec.annotations.untrustedContentHint,
        true,
        `${spec.name} untrustedContentHint`,
      );
    }
  });

  it("returns redacted data rather than MCP text content", async () => {
    const api = client(async () => ({
      total: 1,
      data: [
        {
          _id: "507f1f77bcf86cd799439011",
          email: "member@example.com",
          phone: "+66123456789",
          market: "TH",
        },
      ],
    }));

    const result = (await runAdminWebReadTool("search_users", api, {
      search: "member",
    })) as { total: number; data: Array<Record<string, unknown>> };

    assert.equal(result.total, 1);
    assert.equal(result.data[0]?._id, "507f1f77bcf86cd799439011");
    assert.equal("email" in (result.data[0] ?? {}), false);
    assert.equal("phone" in (result.data[0] ?? {}), false);
    assert.doesNotMatch(JSON.stringify(result), /member@example\.com/);
  });

  it("refuses a write tool without calling the API", async () => {
    const api = client(async () => ({}));

    await assert.rejects(
      runAdminWebReadTool("approve_offer", api, { id: "x", confirm: true }),
      /not an admin read tool/,
    );
    assert.deepEqual(api.calls, []);
  });

  it("turns an API failure into an error carrying only the status", async () => {
    const api = client(async () => {
      throw new AdminMcpApiError(403, "Forbidden: secret detail");
    });

    await assert.rejects(runAdminWebReadTool("list_withdrawals", api, {}), {
      message: "API 403",
    });
  });

  for (const tool of ["list_withdrawals", "list_conversions"] as const) {
    it(`${tool} fails closed when the page shape changes`, async () => {
      const row = {
        _id: "row-1",
        account_no: "123-4-56789-0",
        promptpay_id: "0812345678",
        address: "99 Secret Road",
        email: "member@example.com",
        phone: "+66123456789",
      };
      for (const body of [{ items: [row] }, { data: { rows: [row] } }, [row]]) {
        const text = JSON.stringify(
          await runAdminWebReadTool(
            tool,
            client(async () => body),
            {},
          ),
        );
        for (const secret of [
          "123-4-56789-0",
          "0812345678",
          "99 Secret Road",
          "member@example.com",
          "+66123456789",
        ]) {
          assert.equal(
            text.includes(secret),
            false,
            `${tool} leaked ${secret} for ${JSON.stringify(body).slice(0, 20)}`,
          );
        }
      }
    });
  }

  it("rejects malformed input before calling the API", async () => {
    const api = client(async () => ({}));

    await assert.rejects(
      runAdminWebReadTool("get_offer", api, { id: "" }),
      /Invalid tool arguments/,
    );
    assert.deepEqual(api.calls, []);
  });
});
