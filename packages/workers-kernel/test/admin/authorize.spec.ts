import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import { ADMIN_SESSION_UNAVAILABLE, type AdminRow } from "../../src/admin/admin-session.ts";
import {
  authorizeAdminRequest,
  isModelledAdminOp,
  type AdminAuthzEnv,
  type AdminOpMeta,
  type AuthorizeAdminRequestInput,
} from "../../src/admin/authorize.ts";
import { MAINTENANCE_MESSAGE } from "../../src/admin/maintenance.ts";
import { serviceUnavailableException } from "../../src/admin/nest-exception.ts";
import {
  ADMIN_MCP_READ_NOT_ALLOWLISTED,
  ADMIN_MCP_WRITES_DISABLED,
  ADMIN_NATIVE_WRITE_NOT_APPROVED,
  ADMIN_NATIVE_WRITES_DISABLED,
} from "../../src/admin/operation-allowed.ts";
import { ADMIN_FORBIDDEN, type CustomAdminRoleLookup } from "../../src/admin/roles.ts";
import { ADMIN_EXPIRED, ADMIN_INVALID, ADMIN_MCP_OFF, ADMIN_NATIVE_OFF, ADMIN_TOKEN_NOT_FOUND } from "../../src/nest-claims.ts";

// The composed pipeline, in Nest's order. Tokens use the golden matrix's fixed
// test secret and clock.
const SECRET = "test-admin-secret-do-not-use";
const NOW_S = 1_790_000_000;
const ADMIN = "66f0000000000000000000aa";

/** A W1 op's manifest facts beyond the decorators: AuthAdminGuard then RolesGuard, no money approval, not public. */
const GATED = { guards: ["AuthAdminGuard", "RolesGuard"], moneyApproval: null, isPublic: false } as const;

const OPS = {
  getHomeLayout: { ...GATED, roles: ["viewer"], adminRoleService: false, maintenance: "allow" },
  putHomeLayout: { ...GATED, roles: ["superadmin"], nativeCapability: "market.home_layout", adminRoleService: false, maintenance: "refuse" },
  putPopups: { ...GATED, roles: ["support"], permissions: ["banner:manage"], adminRoleService: true, maintenance: "refuse" },
  getFlashSales: { ...GATED, roles: ["viewer"], permissions: ["banner:view"], adminRoleService: true, maintenance: "allow" },
  getMarketAvailability: { ...GATED, roles: ["viewer"], mcpRead: true, adminRoleService: false, maintenance: "allow" },
  putTopBrands: { ...GATED, roles: ["approver"], permissions: ["brands:manage"], mcpWrite: true, adminRoleService: true, maintenance: "refuse" },
} satisfies Record<string, AdminOpMeta>;

const SESSIONS_ON: AdminAuthzEnv = {
  ADMIN_NATIVE_SESSION_ENABLED: "true",
  ADMIN_NATIVE_SESSION_GENERATION: "native-1",
  ADMIN_MCP_SESSION_ENABLED: "true",
  ADMIN_MCP_SESSION_GENERATION: "mcp-1",
};

const bearer = (claims: object = {}, secret = SECRET) =>
  `Bearer ${jwt.sign({ iat: NOW_S - 60, exp: NOW_S + 900, typ: "admin_access", session_channel: "web", sub: ADMIN, ...claims }, secret)}`;

function request(overrides: Partial<AuthorizeAdminRequestInput> & { row?: AdminRow | null | "error"; customRoles?: Record<string, string[]> }) {
  const { row = { _id: ADMIN, email: "ops@example.test", username: "ops", role: "superadmin" }, customRoles = {}, ...rest } = overrides;
  const reads: string[] = [];
  const roleReads: string[] = [];
  const readCustomRole: CustomAdminRoleLookup = async (roleId) => {
    roleReads.push(roleId);
    return roleId in customRoles ? { system: false, permissions: customRoles[roleId] } : null;
  };
  const input: AuthorizeAdminRequestInput = {
    method: "GET",
    url: "/admin/home-layout",
    authorization: bearer(),
    op: OPS.getHomeLayout,
    env: {},
    adminSecret: SECRET,
    nowMs: NOW_S * 1000,
    readAdmin: async (adminId) => {
      reads.push(adminId);
      if (row === "error") throw new Error("connection reset");
      return row;
    },
    readCustomRole,
    ...rest,
  };
  return { run: () => authorizeAdminRequest(input), reads, roleReads };
}

const deny = (status: number, message: string, path = "/admin/home-layout") => ({ outcome: "deny", status, body: { statusCode: status, message, path }, headers: {} });

describe("authorizeAdminRequest", () => {
  it("given maintenance on and a write > then 503 before any token check, with Retry-After", async () => {
    const { run, reads } = request({
      method: "PUT",
      authorization: null,
      op: OPS.putHomeLayout,
      env: { MAINTENANCE_MODE_ENABLED: "1", MAINTENANCE_RETRY_AFTER_SECONDS: "90" },
    });
    expect(await run()).toEqual({
      outcome: "deny",
      status: 503,
      body: { statusCode: 503, message: MAINTENANCE_MESSAGE, code: "MAINTENANCE", retry_after_seconds: 90, path: "/admin/home-layout" },
      headers: { "retry-after": "90" },
    });
    expect(reads).toEqual([]);
  });

  it("given maintenance on and a read > then the request carries on to the token checks", async () => {
    expect(await request({ authorization: null, env: { MAINTENANCE_MODE_ENABLED: "1" } }).run()).toEqual(deny(401, ADMIN_TOKEN_NOT_FOUND));
  });

  it("given a bad bearer > then the token 401s, and the admin row is never read", async () => {
    const cases: [string | null, string][] = [
      [null, ADMIN_TOKEN_NOT_FOUND],
      ["Basic abc", ADMIN_TOKEN_NOT_FOUND],
      ["Bearer not-a-jwt", ADMIN_EXPIRED],
      [bearer({}, "another-secret"), ADMIN_EXPIRED],
      [bearer({ exp: NOW_S }), ADMIN_EXPIRED],
      [bearer({ typ: "admin_refresh" }), ADMIN_INVALID],
      [bearer({ sub: "not-an-object-id" }), ADMIN_INVALID],
      [bearer({ session_channel: "native", session_generation: "native-1" }), ADMIN_NATIVE_OFF],
      [bearer({ session_channel: "mcp", session_generation: "mcp-1" }), ADMIN_MCP_OFF],
    ];
    for (const [authorization, message] of cases) {
      const { run, reads } = request({ authorization });
      expect(await run(), String(authorization)).toEqual(deny(401, message));
      expect(reads).toEqual([]);
    }
    expect(await request({ authorization: bearer({ session_channel: "mcp", session_generation: "mcp-0" }), env: SESSIONS_ON }).run()).toEqual(
      deny(401, ADMIN_MCP_OFF),
    );
  });

  it("given the admin read fails > then 503, ahead of the version and every later check", async () => {
    const { run, reads } = request({ authorization: bearer({ sub: ADMIN.toUpperCase(), session_version: -1 }), row: "error" });
    expect(await run()).toEqual(deny(503, ADMIN_SESSION_UNAVAILABLE));
    expect(reads).toEqual([ADMIN]);
  });

  it("given no row or a version mismatch > then 401 no longer valid", async () => {
    expect(await request({ row: null }).run()).toEqual(deny(401, ADMIN_INVALID));
    expect(await request({ authorization: bearer({ session_version: 1 }) }).run()).toEqual(deny(401, ADMIN_INVALID));
    expect(await request({ row: { _id: ADMIN, role: "superadmin", session_version: 2 } }).run()).toEqual(deny(401, ADMIN_INVALID));
  });

  it("given a channel the op does not allow > then 403 before RolesGuard", async () => {
    const native = bearer({ session_channel: "native", session_generation: "native-1" });
    const mcp = bearer({ session_channel: "mcp", session_generation: "mcp-1" });
    const viewerRow = { _id: ADMIN, role: "viewer" };
    // A viewer would fail RolesGuard too; the channel refusal comes first.
    expect(await request({ method: "PUT", authorization: native, op: OPS.putHomeLayout, env: SESSIONS_ON, row: viewerRow }).run()).toEqual(
      deny(403, ADMIN_NATIVE_WRITES_DISABLED),
    );
    expect(
      await request({
        method: "PUT",
        authorization: native,
        op: OPS.putHomeLayout,
        env: { ...SESSIONS_ON, ADMIN_NATIVE_WRITES_ENABLED: "true", ADMIN_NATIVE_WRITE_CAPABILITIES: "market.home_layout" },
      }).run(),
    ).toEqual(deny(403, ADMIN_NATIVE_WRITE_NOT_APPROVED));
    expect(await request({ authorization: mcp, env: SESSIONS_ON, row: viewerRow }).run()).toEqual(deny(403, ADMIN_MCP_READ_NOT_ALLOWLISTED));
    expect(await request({ method: "PUT", authorization: mcp, op: OPS.putTopBrands, env: SESSIONS_ON }).run()).toEqual(deny(403, ADMIN_MCP_WRITES_DISABLED));
    // Allowlisted MCP read and write pass on to RolesGuard.
    expect((await request({ authorization: mcp, op: OPS.getMarketAvailability, env: SESSIONS_ON }).run()).outcome).toBe("allow");
    expect(
      (await request({ method: "PUT", authorization: mcp, op: OPS.putTopBrands, env: { ...SESSIONS_ON, ADMIN_MCP_WRITES_ENABLED: "true" } }).run()).outcome,
    ).toBe("allow");
    expect((await request({ authorization: native, env: SESSIONS_ON }).run()).outcome).toBe("allow");
  });

  it("given the role from the database > then RolesGuard decides with it, not with the token's role claim", async () => {
    const put = { method: "PUT", op: OPS.putHomeLayout } as const;
    expect(await request({ ...put, authorization: bearer({ role: "superadmin" }), row: { _id: ADMIN, role: "approver" } }).run()).toEqual(
      deny(403, ADMIN_FORBIDDEN),
    );
    expect((await request({ ...put, authorization: bearer({ role: "viewer" }), row: { _id: ADMIN, role: "super_admin" } }).run()).outcome).toBe("allow");
    expect((await request({ row: { _id: ADMIN } }).run()).outcome).toBe("allow");
    expect(await request({ row: { _id: ADMIN, role: "custom-ops" } }).run()).toEqual(deny(403, ADMIN_FORBIDDEN));
  });

  it("given a custom role > then admin_roles decides where AdminRoleService is injected, and a token permissions claim replaces it", async () => {
    const custom = { row: { _id: ADMIN, role: "custom-ops" }, customRoles: { "custom-ops": ["banner:manage"] } };
    const injected = request({ ...custom, method: "PUT", op: OPS.putPopups });
    expect((await injected.run()).outcome).toBe("allow");
    expect(injected.roleReads).toEqual(["custom-ops"]);
    expect(await request({ ...custom, op: OPS.getFlashSales }).run()).toEqual(deny(403, ADMIN_FORBIDDEN));
    expect(await request({ ...custom, method: "PUT", op: OPS.putPopups, authorization: bearer({ permissions: ["banner:view"] }) }).run()).toEqual(
      deny(403, ADMIN_FORBIDDEN),
    );
    const claimOnly = request({ row: { _id: ADMIN, role: "custom-none" }, op: OPS.getFlashSales, authorization: bearer({ permissions: ["banner:view"] }) });
    expect((await claimOnly.run()).outcome).toBe("allow");
    expect(claimOnly.roleReads).toEqual([]);
  });

  it("given the custom role read fails > then the API's 500", async () => {
    const { run } = request({
      method: "PUT",
      op: OPS.putPopups,
      row: { _id: ADMIN, role: "custom-ops" },
      readCustomRole: async () => {
        throw new Error("admin_roles unavailable");
      },
    });
    expect(await run()).toEqual(deny(500, "Internal server error"));
  });

  it("given a pass > then request.user, JSON-serialised: the token's claims with identity, role and scope from the row", async () => {
    const result = await request({
      authorization: bearer({ sub: ` ${ADMIN.toUpperCase()} `, email: "token@example.test", role: "viewer", permissions: ["banner:view"], session_version: 4 }),
      row: { _id: ADMIN, username: "ops", role: "editor", session_version: 4, scope: { kind: "country", countryCodes: ["TH"] } },
    }).run();
    expect(result).toEqual({
      outcome: "allow",
      user: {
        iat: NOW_S - 60,
        exp: NOW_S + 900,
        typ: "admin_access",
        session_channel: "web",
        sub: ADMIN,
        role: "editor",
        permissions: ["banner:view"],
        session_version: 4,
        username: "ops",
        scope: { kind: "country", countryCodes: ["TH"] },
      },
    });
  });

  it("given a refused request with a query string > then the body's path carries names only", async () => {
    expect(await request({ url: "/admin/flash-sales?market=TH&token=abc", authorization: null }).run()).toEqual(
      deny(401, ADMIN_TOKEN_NOT_FOUND, "/admin/flash-sales?market=[redacted]&token=[redacted]"),
    );
  });

  it("given an op whose Nest guards or decorators the port does not model > then 500 for a superadmin, never an allow", async () => {
    const unmodelled: [string, Partial<AdminOpMeta>][] = [
      ["@MoneyApproval on the route", { moneyApproval: "route" }],
      ["@MoneyApproval on the handler", { moneyApproval: "handler" }],
      ["an extra guard", { guards: ["AuthAdminGuard", "RolesGuard", "PolicyQaFailureInjectionGuard"] }],
      ["a rate limit ahead of auth", { guards: ["RateLimitGuard", "AuthAdminGuard", "RolesGuard"] }],
      ["@Public()", { isPublic: true }],
      ["no RolesGuard", { guards: ["AuthAdminGuard"] }],
      ["no guards", { guards: [] }],
    ];
    for (const [name, change] of unmodelled) {
      const { run } = request({ row: { _id: ADMIN, role: "superadmin" }, op: { ...OPS.getHomeLayout, ...change } });
      expect(await run(), name).toEqual(deny(500, "Internal server error"));
    }
    expect((await request({ row: { _id: ADMIN, role: "superadmin" } }).run()).outcome).toBe("allow");
  });

  it("given a clock that is not epoch milliseconds > then 500, so no token's expiry is skipped", async () => {
    const expired = bearer({ exp: NOW_S - 1 });
    for (const nowMs of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, NOW_S]) {
      expect(await request({ authorization: expired, nowMs }).run(), String(nowMs)).toEqual(deny(500, "Internal server error"));
    }
    expect(await request({ authorization: expired }).run()).toEqual(deny(401, ADMIN_EXPIRED));
  });

  it("given a timestamp > then the body carries it before path, in the filter's key order", async () => {
    const result = await request({ authorization: null, timestamp: "2026-10-10T00:00:00.000Z" }).run();
    if (result.outcome !== "deny") throw new Error("expected a refusal");
    expect(Object.keys(result.body)).toEqual(["statusCode", "message", "timestamp", "path"]);
    expect(result.body.timestamp).toBe("2026-10-10T00:00:00.000Z");
  });

  it("given a stored role object > then the API's cast refuses it: 500, and the custom role is never read", async () => {
    const { run, roleReads } = request({
      method: "PUT",
      op: OPS.putPopups,
      row: { _id: ADMIN, role: { _id: "ops_custom", $ne: null } },
      customRoles: { ops_custom: ["banner:manage"] },
    });
    expect(await run()).toEqual(deny(500, "Internal server error"));
    expect(roleReads).toEqual([]);
  });
});

describe("isModelledAdminOp", () => {
  it("given AuthAdminGuard first and RolesGuard after it, with the repeated AuthAdminGuard the W1 controllers carry > then modelled", () => {
    expect(isModelledAdminOp(OPS.getHomeLayout)).toBe(true);
    expect(isModelledAdminOp({ ...OPS.getHomeLayout, guards: ["AuthAdminGuard", "RolesGuard", "AuthAdminGuard", "RolesGuard"] })).toBe(true);
  });

  it("given a guard order or guard set the port does not run > then not modelled, whatever the decorators", () => {
    const shapes: readonly (readonly string[])[] = [
      ["RolesGuard", "AuthAdminGuard"],
      ["AuthAdminGuard", "RateLimitGuard", "RolesGuard"],
      ["AuthAdminGuard", "RolesGuard", "RateLimitGuard"],
      ["AuthAdminGuard"],
      ["RolesGuard"],
      [],
    ];
    for (const guards of shapes) {
      expect(isModelledAdminOp({ ...OPS.getHomeLayout, guards }), guards.join(">")).toBe(false);
    }
  });
});

describe("authorizeAdminRequest: a Worker's afterSession check", () => {
  const stale = () => {
    throw serviceUnavailableException(ADMIN_SESSION_UNAVAILABLE);
  };

  it("given the row checks pass > then afterSession runs once with request.user, before assertOperationAllowed and RolesGuard", async () => {
    const seen: unknown[] = [];
    expect((await request({ afterSession: (user) => void seen.push(user.sub) }).run()).outcome).toBe("allow");
    expect(seen).toEqual([ADMIN]);
    // Each would be a 403 without the check: an MCP read the allowlist refuses, and a role RolesGuard refuses.
    const mcp = bearer({ session_channel: "mcp", session_generation: "mcp-1" });
    expect(await request({ authorization: mcp, env: SESSIONS_ON }).run()).toMatchObject({ outcome: "deny", status: 403 });
    expect(await request({ authorization: mcp, env: SESSIONS_ON, afterSession: stale }).run()).toEqual(deny(503, ADMIN_SESSION_UNAVAILABLE));
    expect(await request({ row: { _id: ADMIN, role: "ghost-role" } }).run()).toMatchObject({ outcome: "deny", status: 403 });
    expect(await request({ row: { _id: ADMIN, role: "ghost-role" }, afterSession: stale }).run()).toEqual(deny(503, ADMIN_SESSION_UNAVAILABLE));
  });

  it("given an async afterSession > then it is awaited: a rejection refuses as the same throw does, never an allow", async () => {
    const staleLater = async () => {
      throw serviceUnavailableException(ADMIN_SESSION_UNAVAILABLE);
    };
    const failsLater = async () => {
      throw new Error("freshness check failed");
    };
    const fails = () => {
      throw new Error("freshness check failed");
    };
    expect(await request({ afterSession: staleLater }).run()).toEqual(deny(503, ADMIN_SESSION_UNAVAILABLE));
    expect(await request({ afterSession: failsLater }).run()).toEqual(deny(500, "Internal server error"));
    expect(await request({ afterSession: stale }).run()).toEqual(deny(503, ADMIN_SESSION_UNAVAILABLE));
    expect(await request({ afterSession: fails }).run()).toEqual(deny(500, "Internal server error"));
    // A hook that resolves has finished before the answer.
    let finished = false;
    const slow = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      finished = true;
    };
    expect((await request({ afterSession: slow }).run()).outcome).toBe("allow");
    expect(finished).toBe(true);
  });

  it("given maintenance, a refused token, a failed read, a missing row or another session_version > then afterSession never runs", async () => {
    let calls = 0;
    const count = () => {
      calls += 1;
    };
    const refusals: Partial<AuthorizeAdminRequestInput & { row: AdminRow | null | "error" }>[] = [
      { method: "PUT", op: OPS.putHomeLayout, env: { MAINTENANCE_MODE_ENABLED: "1" } },
      { authorization: null },
      { row: "error" },
      { row: null },
      { authorization: bearer({ session_version: 2 }) },
    ];
    for (const overrides of refusals) {
      expect((await request({ ...overrides, afterSession: count }).run()).outcome).toBe("deny");
    }
    expect(calls).toBe(0);
  });
});
