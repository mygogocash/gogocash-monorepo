import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertToolAllowed,
  DENIED_ADMIN_MCP_TOOLS,
  isDeniedAdminMcpTool,
} from "./deny.js";
import { listRegisteredToolNames } from "./tools.js";

describe("admin MCP deny list", () => {
  it("blocks money-path and IAM tool names", () => {
    assert.ok(isDeniedAdminMcpTool("approve_withdraw"));
    assert.ok(isDeniedAdminMcpTool("update_fee_rate"));
    assert.throws(() => assertToolAllowed("add_conversion"));
  });

  it("blocks the Solana rail allowlist writes (contract v0 §7.3)", () => {
    assert.ok(isDeniedAdminMcpTool("add_solana_allowlist_entry"));
    assert.ok(isDeniedAdminMcpTool("remove_solana_allowlist_entry"));
    assert.throws(() => assertToolAllowed("add_solana_allowlist_entry"));
    assert.throws(() => assertToolAllowed("remove_solana_allowlist_entry"));
  });

  it("blocks the Solana rail row and rail actions (contract v0 §7.3, #2991)", () => {
    for (const name of [
      "reverify_solana_withdrawal",
      "retry_solana_withdrawal",
      "resume_solana_rail",
    ]) {
      assert.ok(isDeniedAdminMcpTool(name), name);
      assert.throws(() => assertToolAllowed(name), name);
    }
  });

  it("never registers a denied tool", () => {
    const registered = [
      ...listRegisteredToolNames(false),
      ...listRegisteredToolNames(true),
    ];
    for (const name of DENIED_ADMIN_MCP_TOOLS) {
      assert.equal(registered.includes(name), false, name);
    }
  });
});
