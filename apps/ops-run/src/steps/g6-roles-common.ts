/**
 * Shared plan loading and live-role comparison for the G6 ops-run steps
 * (g6-roles-drift, g6-roles-create, g6-roles-revoke). The plan comes from the
 * image's plan lock and ops-run manifests through planFromLock, the same
 * source the drift check uses (#3015, #3042).
 */

import lockJson from "../../../../docs/migration/g6-plan.lock.json" with { type: "json" };
import { opsRunGrants } from "../../../../scripts/migration/lib/g6-ops-grants.mjs";
import { planFromLock } from "../../../../scripts/migration/lib/g6-roles.mjs";
import { rolesInfoRead } from "../commands.ts";
import type { OpsDb } from "../types.ts";

export interface G6PlanPrivilege {
  resource: { db: string; collection: string };
  actions: string[];
}

export interface G6PlanRole {
  role: string;
  privileges: G6PlanPrivilege[];
}

export interface G6Plan {
  schema: string;
  database: string;
  digest: string;
  roles: G6PlanRole[];
}

export interface G6Lock {
  database: string;
  plan_digest: string;
  collections: string[];
}

/** Where a step reads its plan from; the registered steps use the image's lock and manifests. */
export interface G6PlanSource {
  lock: unknown;
  /** The gogocash_ops_rw grants, as opsRunGrants() reads them from the manifests. */
  opsGrants: () => readonly unknown[];
}

export const defaultG6PlanSource: G6PlanSource = {
  lock: lockJson,
  opsGrants: opsRunGrants,
};

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Code-unit order, never locale order: the plan is hashed into the digest. */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * A resource as a comparable key: a collection of the target database by
 * name, any other database literally, and the cluster, anyResource or an
 * unknown shape as fixed keys, which no plan privilege holds.
 */
export function resourceKey(resource: Record<string, unknown>, target: string): string {
  if (resource.anyResource === true) return JSON.stringify(["anyResource"]);
  if (resource.cluster === true) return JSON.stringify(["cluster"]);
  const { db, collection } = resource;
  if (typeof db !== "string" || typeof collection !== "string") return JSON.stringify(["other", Object.keys(resource).sort()]);
  return db === target ? JSON.stringify(["target", collection]) : JSON.stringify(["db", db, collection]);
}

export const pairKey = (resource: string, action: string): string => `${resource}\u0000${action}`;

/** The privileges of a live role as resource-action pairs. Halts on a shape it cannot read. */
export function livePairs(privileges: unknown, target: string, halt: string): Set<string> {
  if (!Array.isArray(privileges)) throw new Error(`rolesInfo returned a role without a privileges array; ${halt}`);
  const pairs = new Set<string>();
  for (const raw of privileges) {
    const resource = asRecord(asRecord(raw)?.resource);
    const actions = asRecord(raw)?.actions;
    if (resource === undefined || !Array.isArray(actions) || !actions.every((action) => typeof action === "string")) {
      throw new Error(`rolesInfo returned a privilege without a resource document and an actions list; ${halt}`);
    }
    const key = resourceKey(resource, target);
    for (const action of actions as string[]) pairs.add(pairKey(key, action));
  }
  return pairs;
}

/** The custom roles of admin by name. Halts on a reply it cannot read. */
export function liveRoles(reply: Record<string, unknown>, halt: string): Map<string, Record<string, unknown>> {
  const roles = reply.roles;
  if (!Array.isArray(roles)) throw new Error(`rolesInfo returned no roles array; ${halt}`);
  const byName = new Map<string, Record<string, unknown>>();
  for (const raw of roles) {
    const role = asRecord(raw);
    if (role === undefined || typeof role.role !== "string" || typeof role.db !== "string") {
      throw new Error(`rolesInfo returned an entry without a role and db name; ${halt}`);
    }
    if (role.db !== "admin" || role.isBuiltin === true) continue;
    if (byName.has(role.role)) throw new Error(`rolesInfo returned a role twice; ${halt}`);
    byName.set(role.role, role);
  }
  return byName;
}

export interface G6RoleMatch {
  /** False when admin defines no custom role of this name. */
  present: boolean;
  /** True when present and the live privileges and inherited roles match the plan exactly. */
  matches: boolean;
  missing_privileges: number;
  extra_privileges: number;
  inherited_roles: number;
}

/** Compare one plan role with the live role of the same name. */
export function matchRole(planned: G6PlanRole, live: Record<string, unknown> | undefined, target: string, halt: string): G6RoleMatch {
  const plannedPairs = new Set<string>();
  for (const { resource, actions } of planned.privileges) {
    const key = resourceKey(resource, target);
    for (const action of actions) plannedPairs.add(pairKey(key, action));
  }
  if (live === undefined) {
    return {
      present: false,
      matches: false,
      missing_privileges: plannedPairs.size,
      extra_privileges: 0,
      inherited_roles: 0,
    };
  }
  const pairs = livePairs(live.privileges, target, halt);
  if (!Array.isArray(live.roles)) throw new Error(`rolesInfo returned a role without a roles array; ${halt}`);
  const missing = [...plannedPairs].filter((pair) => !pairs.has(pair)).length;
  const extra = [...pairs].filter((pair) => !plannedPairs.has(pair)).length;
  const inherited = live.roles.length;
  return {
    present: true,
    matches: missing === 0 && extra === 0 && inherited === 0,
    missing_privileges: missing,
    extra_privileges: extra,
    inherited_roles: inherited,
  };
}

/** The g6-roles/v1 plan for the target database from the image's lock. */
export function loadG6Plan(source: G6PlanSource, database: string): G6Plan {
  return planFromLock(source.lock, { database, opsGrants: source.opsGrants() }) as unknown as G6Plan;
}

export function lockOf(source: G6PlanSource): G6Lock {
  return source.lock as G6Lock;
}

/** One rolesInfoRead on admin, as every G6 step's live read. */
export async function readLiveRoles(db: OpsDb, halt: string): Promise<Map<string, Record<string, unknown>>> {
  return liveRoles(await db.command("admin", rolesInfoRead()), halt);
}

/** True when listDatabases names the target (the mongosh script's refuse-before-write check). */
export async function targetDatabaseListed(db: OpsDb, database: string, halt: string): Promise<boolean> {
  const reply = await db.command("admin", { listDatabases: 1, nameOnly: true });
  const listed = reply.databases;
  if (!Array.isArray(listed)) throw new Error(`listDatabases returned no databases array; ${halt}`);
  return listed.some((entry) => asRecord(entry)?.name === database);
}
