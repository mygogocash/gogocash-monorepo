import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// By path, as test/admin/nest-source.ts reaches the API: the kernel takes no package dependency on api-contract for a test.
import { parseRouteManifestV2, type RouteManifestRowV2 } from "../../api-contract/src/manifest.ts";
import type { AdminRow } from "../src/admin/admin-session.ts";
import { authorizeAdminRequest, type AdminAuthzEnv, type AdminAuthzResult, type AdminOpMeta } from "../src/admin/authorize.ts";
import type { CustomAdminRole } from "../src/admin/roles.ts";

/**
 * The golden authorization matrix (test/fixtures/admin-authz-matrix.json), recorded from Nest's
 * real guards by apps/api/src/admin/admin-authz-matrix.ts, replayed through authorizeAdminRequest.
 * Every case must get Nest's answer: the same status, body (key order included) and headers on a
 * refusal, the same request.user on a pass. Each op's metadata comes from route-manifest.json v2,
 * never from a hand table, so the replay also checks the harness's module wiring against the
 * role_service Nest's own container reported.
 *
 * A mismatch is a bug in the port. Never edit the fixture: only Nest regenerates it.
 */

const MATRIX_SECRET = "test-admin-secret-do-not-use";
const MATRIX_NOW_S = 1_790_000_000;

interface MatrixCase {
  readonly id: string;
  readonly op: { readonly method: string; readonly path: string; readonly index: number };
  readonly request: { readonly method: string; readonly authorization: string | null };
  readonly env: AdminAuthzEnv;
  readonly db: {
    readonly useradmin: "missing" | "read-error" | AdminRow;
    /** "read-error": the admin_roles read rejects. */
    readonly adminRoles: "read-error" | readonly { readonly roleId: string; readonly system: boolean; readonly permissions: readonly string[] }[];
  };
  readonly expect: AdminAuthzResult;
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

const matrix = readJson("./fixtures/admin-authz-matrix.json") as { readonly schema: string; readonly cases: readonly MatrixCase[] };
const manifest = parseRouteManifestV2(readJson("../../api-contract/route-manifest.json"));
const waves = readJson("../../api-contract/waves.json") as { readonly waves: Record<string, { readonly ops: readonly string[] }> };

const w1Ops = new Set(waves.waves.W1?.ops ?? []);
const roleGated = manifest.routes.filter((route) => w1Ops.has(route.op) && route.classification === "role-gated");
const routeByIndex = new Map(roleGated.map((route) => [route.registration_index, route]));

/** The manifest row's AuthAdminGuard / RolesGuard facts, as the pipeline takes them. */
function opMeta(route: RouteManifestRowV2): AdminOpMeta {
  const { admin } = route;
  if (!admin || admin.role_service === null) throw new Error(`${route.op}: the manifest has no admin facts`);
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

/**
 * useradmins.findOne({_id}): the case's row when the ids match (hex compares case-blind, as ObjectIds do); "read-error" rejects.
 * The port looks up the lowercase id, so any other spelling is a port bug and throws.
 */
const readAdminFor =
  (entry: MatrixCase) =>
  async (adminId: string): Promise<AdminRow | null> => {
    if (adminId !== adminId.toLowerCase()) throw new Error(`matrix: the port looked up ${adminId}, not its lowercase id`);
    const row = entry.db.useradmin;
    if (row === "read-error") throw new Error("matrix: simulated useradmins read failure");
    if (row === "missing") return null;
    return row._id.toLowerCase() === adminId ? { ...row } : null;
  };

/** admin_roles.findOne({roleId, system: false}) for the id the port already cast: exact equality, as the database compares. */
const readCustomRoleFor =
  (entry: MatrixCase) =>
  async (roleId: string): Promise<CustomAdminRole | null> => {
    if (entry.db.adminRoles === "read-error") throw new Error("matrix: simulated admin_roles read failure");
    const row = entry.db.adminRoles.find((candidate) => candidate.roleId === roleId && candidate.system === false);
    return row ? { system: row.system, permissions: [...row.permissions] } : null;
  };

describe("admin authorization golden matrix (recorded from Nest, replayed through authorizeAdminRequest)", () => {
  it("given the fixture > then it covers exactly the 30 role-gated W1 ops, each with passes and refusals, under unique ids", () => {
    expect(matrix.schema).toBe("gogocash.admin-authz-matrix.v1");
    expect(roleGated).toHaveLength(30);
    expect(new Set(matrix.cases.map((entry) => entry.op.index))).toEqual(new Set(routeByIndex.keys()));
    expect(new Set(matrix.cases.map((entry) => entry.id)).size).toBe(matrix.cases.length);
    for (const route of roleGated) {
      const outcomes = new Set(matrix.cases.filter((entry) => entry.op.index === route.registration_index).map((entry) => entry.expect.outcome));
      expect(outcomes, route.op).toEqual(new Set(["allow", "deny"]));
    }
  });

  it("given the manifest > then every op runs only the guards the port models, and each case names its op's path and method (HEAD only on a GET)", () => {
    for (const route of roleGated) {
      expect(route.guards.slice(0, 2), route.op).toEqual(["AuthAdminGuard", "RolesGuard"]);
      expect(new Set(route.guards), route.op).toEqual(new Set(["AuthAdminGuard", "RolesGuard"]));
      expect(route.admin?.money_approval, route.op).toBeNull();
    }
    for (const entry of matrix.cases) {
      const route = routeByIndex.get(entry.op.index);
      // Express sends HEAD to a GET handler; no other method is replayed for a route.
      const method = entry.request.method === "HEAD" && entry.op.method === "GET" ? "GET" : entry.request.method;
      expect([route?.method, route?.path, method], entry.id).toEqual([entry.op.method, entry.op.path, entry.op.method]);
    }
  });

  for (const entry of matrix.cases) {
    it(entry.id, async () => {
      const route = routeByIndex.get(entry.op.index);
      if (!route) throw new Error(`no manifest row for ${entry.id}`);
      const actual = await authorizeAdminRequest({
        method: entry.request.method,
        url: entry.op.path,
        authorization: entry.request.authorization,
        op: opMeta(route),
        env: entry.env,
        adminSecret: MATRIX_SECRET,
        nowMs: MATRIX_NOW_S * 1000,
        readAdmin: readAdminFor(entry),
        readCustomRole: readCustomRoleFor(entry),
      });
      expect(actual).toStrictEqual(entry.expect);
      // The client receives the body's bytes: key order matters too.
      if (actual.outcome === "deny") expect(JSON.stringify(actual.body)).toBe(JSON.stringify(entry.expect.outcome === "deny" ? entry.expect.body : null));
    });
  }
});
