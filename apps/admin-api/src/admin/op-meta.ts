// An op's AuthAdminGuard and RolesGuard facts, read from route manifest v2:
// never a hand table. packages/workers-kernel/test/admin-authz-matrix-cases.ts
// maps the same fields for the golden matrix replay.
import manifestJson from "../../../../packages/api-contract/route-manifest.json" with { type: "json" };
import { parseRouteManifestV2 } from "../../../../packages/api-contract/src/manifest.ts";
import type { AdminOpMeta } from "../../../../packages/workers-kernel/src/index.ts";

const MANIFEST = parseRouteManifestV2(manifestJson);

/** authorizeAdminRequest's op input for `op`; throws for an op that is not role-gated by AuthAdminGuard and RolesGuard. */
export function adminOpMeta(op: string): AdminOpMeta {
  const route = MANIFEST.routes.find((row) => row.op === op);
  if (!route) throw new Error(`${op} is not in the route manifest`);
  const { admin } = route;
  if (!admin || admin.role_service === null) throw new Error(`${op} is not guarded by AuthAdminGuard and RolesGuard`);
  return {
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
    isPublic: route.classification === "public",
  };
}
