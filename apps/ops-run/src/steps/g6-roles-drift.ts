/**
 * G6 step 5 (#3015, plan §2.1 G6): a read-only check that the custom roles
 * in admin still match the g6-roles/v1 plan of the commit this image was
 * built from.
 *
 * The plan comes from the image itself: the committed plan lock
 * (docs/migration/g6-plan.lock.json, the interim map's collection names) and
 * the ops-run manifests, through the generator's own planFromLock
 * (scripts/migration/lib/g6-roles.mjs), for the database OPS_RUN_MONGO_URI
 * names. planFromLock first requires the lock to reproduce from those
 * manifests and rules, which the lock test in test:migration-scripts proves
 * on every commit, so a check never runs against a plan the commit's own
 * contracts would not give.
 *
 * The check sends exactly one command, `rolesInfoRead()` on admin, which the
 * guard pins byte for byte. It needs `viewRole` on admin: no G6 role holds
 * that action today, so granting it to the operator who runs this check is a
 * G6 plan change for the founder (apps/ops-run/README.md).
 *
 * Each plan role is compared with the live role of the same name per
 * resource and action: privileges the plan holds and the live role lacks are
 * missing, privileges the live role holds beyond the plan are extra, and any
 * inherited role is drift, because the plan's roles inherit none. Resources
 * on the target database are compared by collection whatever the lock's own
 * database label is. The report names plan roles and plan collections only,
 * which are committed code; a live-only role or collection is counted and
 * never named. PASS needs every plan role present with no missing or extra
 * privilege and no inherited role.
 */

import lockJson from "../../../../docs/migration/g6-plan.lock.json" with { type: "json" };
import { opsRunGrants } from "../../../../scripts/migration/lib/g6-ops-grants.mjs";
import { G6_LOCK_STEP5, planFromLock } from "../../../../scripts/migration/lib/g6-roles.mjs";
import { rolesInfoRead } from "../commands.ts";
import type { CheckContext, CheckStep, CheckVerdict, Counts } from "../types.ts";

const STEP_ID = "g6-roles-drift";
const HALT = `the ${STEP_ID} check halts.`;

export interface G6RolesDriftRole {
  /** A plan role name. */
  role: string;
  /** False when admin defines no custom role of this name. */
  present: boolean;
  /** Plan privileges, one resource and one action each, that the live role lacks. */
  missing_privileges: number;
  /** Live privileges, one resource and one action each, beyond the plan. */
  extra_privileges: number;
  /** Plan collections of the target database on which the live role lacks a planned action, in code-unit order. */
  missing_collections: string[];
  /** Roles the live role inherits; the plan's roles inherit none. */
  inherited_roles: number;
}

export interface G6RolesDriftReport {
  /** The database OPS_RUN_MONGO_URI names, which the plan is generated for. */
  target: string;
  plan_schema: string;
  /** The digest of the plan for the target, as `g6-roles.mjs --database <target>` prints it at this commit. */
  plan_digest: string;
  /** The database label the committed lock's digest is for. */
  lock_database: string;
  lock_plan_digest: string;
  /** Collections in the plan's writer map. */
  plan_collections: number;
  /** Custom (not built-in) roles defined in admin. */
  live_custom_roles: number;
  /** Custom roles in admin that the plan does not define, such as gogocash_ops_ddl. Counted, never named. */
  unplanned_roles: number;
  /** One entry per plan role, in plan order. */
  roles: G6RolesDriftRole[];
}

interface PlanPrivilege {
  resource: { db: string; collection: string };
  actions: string[];
}

interface Plan {
  schema: string;
  database: string;
  digest: string;
  roles: Array<{ role: string; privileges: PlanPrivilege[] }>;
}

interface Lock {
  database: string;
  plan_digest: string;
  collections: string[];
}

/** Where the check reads its plan from; the registered check uses the image's lock and manifests. */
export interface G6PlanSource {
  lock: unknown;
  /** The gogocash_ops_rw grants, as opsRunGrants() reads them from the manifests. */
  opsGrants: () => readonly unknown[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Code-unit order, never locale order: the report is hashed into the digest. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * A resource as a comparable key: a collection of the target database by
 * name, any other database literally, and the cluster, anyResource or an
 * unknown shape as fixed keys, which no plan privilege holds.
 */
function resourceKey(resource: Record<string, unknown>, target: string): string {
  if (resource.anyResource === true) return JSON.stringify(["anyResource"]);
  if (resource.cluster === true) return JSON.stringify(["cluster"]);
  const { db, collection } = resource;
  if (typeof db !== "string" || typeof collection !== "string") return JSON.stringify(["other", Object.keys(resource).sort()]);
  return db === target ? JSON.stringify(["target", collection]) : JSON.stringify(["db", db, collection]);
}

const pairKey = (resource: string, action: string): string => `${resource}\u0000${action}`;

/** The privileges of a live role as resource-action pairs. Halts on a shape it cannot read. */
function livePairs(privileges: unknown, target: string): Set<string> {
  if (!Array.isArray(privileges)) throw new Error(`rolesInfo returned a role without a privileges array; ${HALT}`);
  const pairs = new Set<string>();
  for (const raw of privileges) {
    const resource = asRecord(asRecord(raw)?.resource);
    const actions = asRecord(raw)?.actions;
    if (resource === undefined || !Array.isArray(actions) || !actions.every((action) => typeof action === "string")) {
      throw new Error(`rolesInfo returned a privilege without a resource document and an actions list; ${HALT}`);
    }
    const key = resourceKey(resource, target);
    for (const action of actions as string[]) pairs.add(pairKey(key, action));
  }
  return pairs;
}

/** The custom roles of admin by name. Halts on a reply it cannot read. */
function liveRoles(reply: Record<string, unknown>): Map<string, Record<string, unknown>> {
  const roles = reply.roles;
  if (!Array.isArray(roles)) throw new Error(`rolesInfo returned no roles array; ${HALT}`);
  const byName = new Map<string, Record<string, unknown>>();
  for (const raw of roles) {
    const role = asRecord(raw);
    if (role === undefined || typeof role.role !== "string" || typeof role.db !== "string") {
      throw new Error(`rolesInfo returned an entry without a role and db name; ${HALT}`);
    }
    if (role.db !== "admin" || role.isBuiltin === true) continue;
    if (byName.has(role.role)) throw new Error(`rolesInfo returned a role twice; ${HALT}`);
    byName.set(role.role, role);
  }
  return byName;
}

function compareRole(planned: Plan["roles"][number], live: Record<string, unknown> | undefined, target: string): G6RolesDriftRole {
  const plannedPairs = new Map<string, string | null>();
  for (const { resource, actions } of planned.privileges) {
    const key = resourceKey(resource, target);
    // Only a named collection of the target database is reported by name.
    const collection = resource.db === target && resource.collection !== "" ? resource.collection : null;
    for (const action of actions) plannedPairs.set(pairKey(key, action), collection);
  }
  if (live === undefined) {
    const collections = [...new Set([...plannedPairs.values()].filter((name): name is string => name !== null))];
    return {
      role: planned.role,
      present: false,
      missing_privileges: plannedPairs.size,
      extra_privileges: 0,
      missing_collections: collections.sort(compareCodeUnits),
      inherited_roles: 0,
    };
  }
  const pairs = livePairs(live.privileges, target);
  if (!Array.isArray(live.roles)) throw new Error(`rolesInfo returned a role without a roles array; ${HALT}`);
  const missing = [...plannedPairs.keys()].filter((pair) => !pairs.has(pair));
  const collections = new Set(missing.map((pair) => plannedPairs.get(pair)).filter((name): name is string => typeof name === "string"));
  return {
    role: planned.role,
    present: true,
    missing_privileges: missing.length,
    extra_privileges: [...pairs].filter((pair) => !plannedPairs.has(pair)).length,
    missing_collections: [...collections].sort(compareCodeUnits),
    inherited_roles: live.roles.length,
  };
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The check over `source`; `g6RolesDrift` below is the one the registry holds. */
export function createG6RolesDrift(source: G6PlanSource): CheckStep<G6RolesDriftReport> {
  return {
    kind: "check",
    id: STEP_ID,
    version: 1,
    summary:
      "G6 step 5 check, read-only: the custom roles in admin match the g6-roles/v1 plan this image generates from its plan lock and ops-run manifests for the target database (one rolesInfo with showPrivileges on admin; the connected user needs viewRole on admin).",

    async plan(ctx: CheckContext): Promise<G6RolesDriftReport> {
      // The plan is known, and the lock proven, before anything is read.
      const plan = planFromLock(source.lock, { database: ctx.database, opsGrants: source.opsGrants() }) as unknown as Plan;
      const lock = source.lock as Lock;
      const live = liveRoles(await ctx.db.command("admin", rolesInfoRead()));
      const planned = new Set(plan.roles.map(({ role }) => role));
      return {
        target: ctx.database,
        plan_schema: plan.schema,
        plan_digest: plan.digest,
        lock_database: lock.database,
        lock_plan_digest: lock.plan_digest,
        plan_collections: lock.collections.length,
        live_custom_roles: live.size,
        unplanned_roles: [...live.keys()].filter((name) => !planned.has(name)).length,
        roles: plan.roles.map((role) => compareRole(role, live.get(role.role), ctx.database)),
      };
    },

    evaluate(report: G6RolesDriftReport): CheckVerdict {
      const reasons: string[] = [];
      for (const role of report.roles) {
        if (!role.present) {
          reasons.push(`${role.role} is not defined in admin.`);
          continue;
        }
        if (role.inherited_roles > 0) {
          reasons.push(`${role.role} inherits ${plural(role.inherited_roles, "role")}; the plan's roles inherit none.`);
        }
        if (role.missing_privileges > 0) {
          const on =
            role.missing_collections.length > 0
              ? `, on ${plural(role.missing_collections.length, "collection")}: ${role.missing_collections.join(", ")}`
              : "";
          reasons.push(`${role.role} lacks ${plural(role.missing_privileges, "planned privilege")}${on}.`);
        }
        if (role.extra_privileges > 0) {
          reasons.push(`${role.role} holds ${plural(role.extra_privileges, "privilege")} beyond the plan.`);
        }
      }
      const notes: string[] = [];
      if (report.unplanned_roles > 0) {
        notes.push(
          `${plural(report.unplanned_roles, "custom role")} in admin ${report.unplanned_roles === 1 ? "is" : "are"} outside the g6-roles/v1 plan (for example gogocash_ops_ddl or the operator's viewRole role); they are counted, never named or judged.`,
        );
      }
      if (reasons.length > 0) {
        notes.push(
          `${G6_LOCK_STEP5}: run ops-run g6-roles-create for ${report.target} at this image's commit (plan digest ${report.plan_digest}) as the break-glass administrator, or generate the mongosh script (docs/migration/g6-identities.md, founder steps 2 and 7).`,
        );
      }
      return { ok: reasons.length === 0, reasons, notes };
    },

    counts(report: G6RolesDriftReport): Counts {
      const sum = (pick: (role: G6RolesDriftRole) => number) => report.roles.reduce((total, role) => total + pick(role), 0);
      return {
        plan_roles: report.roles.length,
        roles_absent: report.roles.filter((role) => !role.present).length,
        missing_privileges: sum((role) => role.missing_privileges),
        extra_privileges: sum((role) => role.extra_privileges),
        missing_collections: sum((role) => role.missing_collections.length),
        inherited_roles: sum((role) => role.inherited_roles),
        unplanned_roles: report.unplanned_roles,
      };
    },
  };
}

export const g6RolesDrift = createG6RolesDrift({ lock: lockJson, opsGrants: opsRunGrants });
