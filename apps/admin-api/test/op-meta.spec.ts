import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseRouteManifestV2 } from "../../../packages/api-contract/src/manifest.ts";
import { adminOpMeta } from "../src/admin/op-meta.ts";

// An op's guard facts come from route manifest v2, never from a hand table,
// field for field as the kernel's golden matrix replay maps them
// (packages/workers-kernel/test/admin-authz-matrix-cases.ts opMeta).

const manifest = parseRouteManifestV2(JSON.parse(readFileSync(new URL("../../../packages/api-contract/route-manifest.json", import.meta.url), "utf8")));
const waves = JSON.parse(readFileSync(new URL("../../../packages/api-contract/waves.json", import.meta.url), "utf8")) as { waves: Record<string, { ops: string[] }> };
const w1 = new Set(waves.waves.W1!.ops);
const roleGated = manifest.routes.filter((route) => w1.has(route.op) && route.classification === "role-gated");

describe("adminOpMeta", () => {
  it("maps every W1 role-gated op from its manifest row", () => {
    expect(roleGated).toHaveLength(30);
    for (const route of roleGated) {
      const admin = route.admin!;
      expect(adminOpMeta(route.op), route.op).toEqual({
        roles: route.roles,
        permissions: admin.permissions,
        adminRoleService: admin.role_service,
        maintenance: route.maintenance,
        adminRead: admin.read_operation,
        adminWrite: admin.write_operation,
        mcpRead: admin.mcp_read,
        mcpWrite: admin.mcp_write,
        nativeCapability: admin.native_write_capability ?? undefined,
        guards: route.guards,
        moneyApproval: admin.money_approval,
        isPublic: false,
      });
    }
  });

  it("refuses an op the API does not have, and one AuthAdminGuard and RolesGuard do not guard", () => {
    expect(() => adminOpMeta("GET /admin/no-such-op")).toThrow(/not in the route manifest/);
    expect(() => adminOpMeta("GET /countries")).toThrow(/not guarded/);
  });
});
