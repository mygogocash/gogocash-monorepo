import { describe, expect, it } from "vitest";

import { sanitisedErrorBody } from "../../src/admin/envelope.ts";
import { NestHttpException } from "../../src/admin/nest-exception.ts";
import {
  ADMIN_MCP_READ_NOT_ALLOWLISTED,
  ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE,
  ADMIN_MCP_WRITE_NOT_ALLOWLISTED,
  ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE,
  ADMIN_MCP_WRITES_DISABLED,
  ADMIN_MCP_WRITES_DISABLED_CODE,
  ADMIN_NATIVE_WRITE_APPROVALS,
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  ADMIN_NATIVE_WRITE_NOT_APPROVED,
  ADMIN_NATIVE_WRITE_NOT_APPROVED_CODE,
  ADMIN_NATIVE_WRITES_DISABLED,
  ADMIN_NATIVE_WRITES_DISABLED_CODE,
  assertOperationAllowed,
  isAdminNativeWriteCapabilityApproved,
  isAdminReadOnlyOperation,
  type AdminNativeWriteApproval,
  type AdminOperationMarks,
  type AdminWriteEnv,
} from "../../src/admin/operation-allowed.ts";
import { nestSource, nestStringLiterals } from "./nest-source.ts";

// Cases follow apps/api/src/admin/jwt-auth-admin.guard.ts assertOperationAllowed
// and apps/api/src/admin/admin-native-write-capability.ts.

type Channel = "web" | "native" | "mcp";

function refusal(method: string, channel: Channel, marks: AdminOperationMarks, env: AdminWriteEnv, approvals?: readonly AdminNativeWriteApproval[]) {
  try {
    assertOperationAllowed(method, channel, marks, env, approvals);
    return null;
  } catch (error) {
    if (!(error instanceof NestHttpException)) throw error;
    return sanitisedErrorBody(error, "/admin/x");
  }
}

/** The response the guard threw, code included: refusal() keeps only the fields the filter sends, and drops the code. */
function thrownResponse(method: string, channel: Channel, marks: AdminOperationMarks, env: AdminWriteEnv, approvals?: readonly AdminNativeWriteApproval[]) {
  try {
    assertOperationAllowed(method, channel, marks, env, approvals);
    return null;
  } catch (error) {
    if (!(error instanceof NestHttpException)) throw error;
    return error.getResponse();
  }
}

const body = (message: string) => ({ statusCode: 403, message, path: "/admin/x" });
const ALL_ON: AdminWriteEnv = {
  ADMIN_NATIVE_WRITES_ENABLED: "true",
  ADMIN_NATIVE_WRITE_CAPABILITIES: "market.home_layout",
  ADMIN_MCP_WRITES_ENABLED: "true",
};
const APPROVED: readonly AdminNativeWriteApproval[] = [
  { capability: "market.home_layout", screenRoute: "/home-layout", approvedAt: "2026-10-10", approvedBy: "test", evidence: "test" },
];

describe("isAdminReadOnlyOperation", () => {
  it("given the verb and the read/write marks > then write metadata wins, then a safe verb or a read mark", () => {
    expect(isAdminReadOnlyOperation("GET", {})).toBe(true);
    expect(isAdminReadOnlyOperation("head", {})).toBe(true);
    expect(isAdminReadOnlyOperation("OPTIONS", {})).toBe(true);
    expect(isAdminReadOnlyOperation("POST", {})).toBe(false);
    expect(isAdminReadOnlyOperation("POST", { adminRead: true })).toBe(true);
    expect(isAdminReadOnlyOperation("GET", { adminWrite: true })).toBe(false);
    expect(isAdminReadOnlyOperation("POST", { adminRead: true, adminWrite: true })).toBe(false);
  });
});

describe("assertOperationAllowed", () => {
  it("given a web session > then nothing is refused, whatever the switches", () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      expect(refusal(method, "web", {}, {})).toBeNull();
    }
  });

  it("given an MCP read > then only an @AdminMcpRead route passes", () => {
    expect(refusal("GET", "mcp", {}, ALL_ON)).toEqual(body(ADMIN_MCP_READ_NOT_ALLOWLISTED));
    expect(refusal("POST", "mcp", { adminRead: true }, ALL_ON)).toEqual(body(ADMIN_MCP_READ_NOT_ALLOWLISTED));
    expect(refusal("GET", "mcp", { mcpRead: true }, {})).toBeNull();
    // A read mark does not open writes, and a write mark does not need it.
    expect(refusal("GET", "mcp", { mcpRead: true, adminWrite: true }, ALL_ON)).toEqual(body(ADMIN_MCP_WRITE_NOT_ALLOWLISTED));
  });

  it("given an MCP write > then the switch is checked before the allowlist", () => {
    expect(refusal("PUT", "mcp", {}, {})).toEqual(body(ADMIN_MCP_WRITES_DISABLED));
    expect(refusal("PUT", "mcp", { mcpWrite: true }, { ADMIN_MCP_WRITES_ENABLED: "TRUE" })).toEqual(body(ADMIN_MCP_WRITES_DISABLED));
    expect(refusal("PUT", "mcp", {}, ALL_ON)).toEqual(body(ADMIN_MCP_WRITE_NOT_ALLOWLISTED));
    expect(refusal("PUT", "mcp", { mcpWrite: true }, ALL_ON)).toBeNull();
  });

  it("given a native read > then it passes; a native write needs the switch, then an approved capability", () => {
    expect(refusal("GET", "native", {}, {})).toBeNull();
    expect(refusal("PUT", "native", { nativeCapability: "market.home_layout" }, {})).toEqual(body(ADMIN_NATIVE_WRITES_DISABLED));
    expect(refusal("GET", "native", { adminWrite: true }, {})).toEqual(body(ADMIN_NATIVE_WRITES_DISABLED));
    // The API's approval list is empty, so the environment alone opens nothing.
    expect(refusal("PUT", "native", { nativeCapability: "market.home_layout" }, ALL_ON)).toEqual(body(ADMIN_NATIVE_WRITE_NOT_APPROVED));
    expect(refusal("PUT", "native", {}, ALL_ON, APPROVED)).toEqual(body(ADMIN_NATIVE_WRITE_NOT_APPROVED));
    expect(refusal("PUT", "native", { nativeCapability: " market.home_layout " }, ALL_ON, APPROVED)).toBeNull();
  });

  it("given an MCP session on a route with every mark > then MCP never takes the native path", () => {
    expect(refusal("PUT", "mcp", { mcpWrite: true, nativeCapability: "market.home_layout" }, ALL_ON)).toBeNull();
  });
});

describe("isAdminNativeWriteCapabilityApproved", () => {
  it("given all three controls > then approved; any one missing > then refused", () => {
    expect(isAdminNativeWriteCapabilityApproved("market.home_layout", ALL_ON, APPROVED)).toBe(true);
    expect(isAdminNativeWriteCapabilityApproved("market.home_layout", ALL_ON)).toBe(false);
    expect(isAdminNativeWriteCapabilityApproved("market.home_layout", { ...ALL_ON, ADMIN_NATIVE_WRITES_ENABLED: "1" }, APPROVED)).toBe(false);
    expect(isAdminNativeWriteCapabilityApproved("market.home_layout", { ...ALL_ON, ADMIN_NATIVE_WRITE_CAPABILITIES: "market.app_chrome" }, APPROVED)).toBe(false);
    expect(
      isAdminNativeWriteCapabilityApproved("market.home_layout", { ...ALL_ON, ADMIN_NATIVE_WRITE_CAPABILITIES: " market.app_chrome , market.home_layout ," }, APPROVED),
    ).toBe(true);
    expect(isAdminNativeWriteCapabilityApproved("  ", ALL_ON, APPROVED)).toBe(false);
    expect(isAdminNativeWriteCapabilityApproved(undefined, ALL_ON, APPROVED)).toBe(false);
  });
});

describe("pinned to the API's source", () => {
  it("given the guard's source > then every 403 message is the API's, verbatim", () => {
    const literals = nestStringLiterals("admin/jwt-auth-admin.guard.ts");
    for (const message of [
      ADMIN_MCP_READ_NOT_ALLOWLISTED,
      ADMIN_NATIVE_WRITES_DISABLED,
      ADMIN_NATIVE_WRITE_NOT_APPROVED,
      ADMIN_MCP_WRITES_DISABLED,
      ADMIN_MCP_WRITE_NOT_ALLOWLISTED,
    ]) {
      expect(literals).toContain(message);
    }
  });

  it("given the guard's refusals > then each carries the code and message the API throws with, and the guard's source names the code", () => {
    const literals = nestStringLiterals("admin/jwt-auth-admin.guard.ts");
    const refusals: [string, unknown, string, string][] = [
      ["an MCP read", thrownResponse("GET", "mcp", {}, ALL_ON), ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE, ADMIN_MCP_READ_NOT_ALLOWLISTED],
      [
        "a native write with writes off",
        thrownResponse("PUT", "native", { nativeCapability: "market.home_layout" }, {}),
        ADMIN_NATIVE_WRITES_DISABLED_CODE,
        ADMIN_NATIVE_WRITES_DISABLED,
      ],
      [
        "a native write not approved",
        thrownResponse("PUT", "native", { nativeCapability: "market.home_layout" }, ALL_ON),
        ADMIN_NATIVE_WRITE_NOT_APPROVED_CODE,
        ADMIN_NATIVE_WRITE_NOT_APPROVED,
      ],
      ["an MCP write with writes off", thrownResponse("PUT", "mcp", {}, {}), ADMIN_MCP_WRITES_DISABLED_CODE, ADMIN_MCP_WRITES_DISABLED],
      ["an MCP write not allowlisted", thrownResponse("PUT", "mcp", {}, ALL_ON), ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE, ADMIN_MCP_WRITE_NOT_ALLOWLISTED],
    ];
    for (const [name, response, code, message] of refusals) {
      expect(response, name).toEqual({ statusCode: 403, code, message });
      expect(literals, name).toContain(code);
    }
  });

  it("given the capability file > then the approvals are still empty and the capability names match", () => {
    const source = nestSource("admin/admin-native-write-capability.ts");
    expect(source).toMatch(/export const ADMIN_NATIVE_WRITE_APPROVALS: readonly AdminNativeWriteApproval\[\] =\s*\[\];/);
    expect(ADMIN_NATIVE_WRITE_APPROVALS).toEqual([]);
    const block = /export const ADMIN_NATIVE_WRITE_CAPABILITIES = \{([\s\S]*?)\} as const;/.exec(source)![1];
    const nest = Object.fromEntries([...block.matchAll(/^\s*(\w+): '([^']+)',$/gm)].map((match) => [match[1], match[2]]));
    expect(ADMIN_NATIVE_WRITE_CAPABILITIES).toEqual(nest);
  });
});
