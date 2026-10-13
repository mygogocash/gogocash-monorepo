import { readFileSync } from "node:fs";

import { expect } from "vitest";

// By path, as test/admin/nest-source.ts reaches the API: the kernel takes no package dependency on api-contract for a test.
import { parseRouteManifestV2, type RouteManifestRowV2 } from "../../api-contract/src/manifest.ts";
import type { AdminRow } from "../src/admin/admin-session.ts";
import type { AdminAuthzEnv, AdminAuthzResult, AdminOpMeta, AuthorizeAdminRequestInput } from "../src/admin/authorize.ts";
import type { CustomAdminRole } from "../src/admin/roles.ts";

/**
 * The golden authorization matrix (test/fixtures/admin-authz-matrix.json), recorded from Nest's real guards by
 * apps/api/src/admin/admin-authz-matrix.ts, and the authorizeAdminRequest input that replays each case. Shared by the
 * replay (admin-authz-matrix.spec.ts) and the mutation proofs (admin-authz-mutations.spec.ts), so both replay the same
 * inputs. Each op's metadata comes from route-manifest.json v2, never from a hand table. Only types are imported from
 * src/, so a spec that mocks a src module gets this file unchanged.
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

export const matrix = readJson("./fixtures/admin-authz-matrix.json") as { readonly schema: string; readonly cases: readonly MatrixCase[] };
const manifest = parseRouteManifestV2(readJson("../../api-contract/route-manifest.json"));
const waves = readJson("../../api-contract/waves.json") as { readonly waves: Record<string, { readonly ops: readonly string[] }> };

const w1Ops = new Set(waves.waves.W1?.ops ?? []);
export const roleGated = manifest.routes.filter((route) => w1Ops.has(route.op) && route.classification === "role-gated");
export const routeByIndex = new Map(roleGated.map((route) => [route.registration_index, route]));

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

/** The authorizeAdminRequest input that replays `entry`: its request and environment, its op's manifest metadata, and its rows. */
export function replayInput(entry: MatrixCase): AuthorizeAdminRequestInput {
  const route = routeByIndex.get(entry.op.index);
  if (!route) throw new Error(`no manifest row for ${entry.id}`);
  return {
    method: entry.request.method,
    url: entry.op.path,
    authorization: entry.request.authorization,
    op: opMeta(route),
    env: entry.env,
    adminSecret: MATRIX_SECRET,
    nowMs: MATRIX_NOW_S * 1000,
    readAdmin: readAdminFor(entry),
    readCustomRole: readCustomRoleFor(entry),
  };
}

/**
 * The replay's check for one case: the answer equals Nest's recorded answer under toStrictEqual, and a refusal's body
 * serialises to the same bytes, key order included. The replay spec and the mutation proofs both judge an answer by
 * this function, so a proof's verdict is the replay's verdict. Throws (vitest's assertion) on a mismatch.
 */
export function expectNestAnswer(actual: AdminAuthzResult, expected: AdminAuthzResult): void {
  expect(actual).toStrictEqual(expected);
  // The client receives the body's bytes: key order matters too.
  if (actual.outcome === "deny") expect(JSON.stringify(actual.body)).toBe(JSON.stringify(expected.outcome === "deny" ? expected.body : null));
}
