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
