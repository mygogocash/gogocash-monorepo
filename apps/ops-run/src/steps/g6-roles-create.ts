/**
 * Digest-gated apply of the G6 role plan (#3042, #3015): createRole for a
 * plan role admin lacks, updateRole (which replaces the privileges) for one
 * it holds with drift. The plan is the same g6-roles/v1 plan
 * g6-roles-drift checks — the image's plan lock plus ops-run manifests,
 * through planFromLock for the database OPS_RUN_MONGO_URI names.
 *
 * Dry-run by default: one rolesInfoRead and one listDatabases, no write.
 * Apply recomputes the plan, confirms the digest, then sends exactly the
 * createRole / updateRole documents roleCommands builds. Roles that already
 * match the plan are skipped, so a second apply's plan is empty. The report
 * names plan role names and counts only — never privileges, credentials or
 * connection strings. Needs a principal that can createRole / updateRole on
 * admin (today the break-glass administrator; see apps/ops-run/README.md
 * decision 3).
 */

import lockJson from "../../../../docs/migration/g6-plan.lock.json" with { type: "json" };
import { opsRunGrants } from "../../../../scripts/migration/lib/g6-ops-grants.mjs";
import { roleCommands } from "../../../../scripts/migration/lib/g6-roles.mjs";
import type { Counts, Step, StepContext, VerifyResult } from "../types.ts";
import {
  compareCodeUnits,
  defaultG6PlanSource,
  loadG6Plan,
  lockOf,
  matchRole,
  readLiveRoles,
  targetDatabaseListed,
  type G6PlanSource,
} from "./g6-roles-common.ts";

const STEP_ID = "g6-roles-create";
const HALT = `the ${STEP_ID} step halts.`;

export type G6RolesCreateAction = "create" | "update";

export interface G6RolesCreateChange {
  /** A plan role name. */
  role: string;
  /** createRole when admin lacks it; updateRole when it is present with drift. */
  action: G6RolesCreateAction;
}

export interface G6RolesCreatePlan {
  /** The database OPS_RUN_MONGO_URI names, which the plan is generated for. */
  target: string;
  /** listDatabases names the target; apply refuses otherwise. */
  target_listed: boolean;
  plan_schema: string;
  /** The digest of the plan for the target at this commit. */
  plan_digest: string;
  lock_database: string;
  lock_plan_digest: string;
  /** Roles in the g6-roles/v1 plan. */
  plan_roles: number;
  /** Plan roles whose live definition is missing or drifted, sorted by role name. */
  changes: G6RolesCreateChange[];
}

/**
 * A refusal before any write. main() prints the error by name and code name
 * only, so both are fixed identifiers and the message is never printed.
 */
class G6RolesCreateError extends Error {
  readonly codeName: string;

  constructor(codeName: string, message: string) {
    super(message);
    this.name = "G6RolesCreateRefusal";
    this.codeName = codeName;
  }
}

/** The outcomes recorded for appliedCounts, keyed by the plan object. */
const applied = new WeakMap<G6RolesCreatePlan, { created: number; updated: number }>();

export function createG6RolesCreate(source: G6PlanSource = defaultG6PlanSource): Step<G6RolesCreatePlan> {
  return {
    id: STEP_ID,
    version: 1,
    summary:
      "Create or update the g6-roles/v1 plan roles in admin from this image's plan lock (createRole / updateRole; dry-run by default; needs createRole and updateRole on admin).",

    async plan(ctx: StepContext): Promise<G6RolesCreatePlan> {
      const plan = loadG6Plan(source, ctx.database);
      const lock = lockOf(source);
      const [live, listed] = await Promise.all([readLiveRoles(ctx.db, HALT), targetDatabaseListed(ctx.db, ctx.database, HALT)]);
      const changes: G6RolesCreateChange[] = [];
      for (const role of plan.roles) {
        const match = matchRole(role, live.get(role.role), ctx.database, HALT);
        if (match.matches) continue;
        changes.push({ role: role.role, action: match.present ? "update" : "create" });
      }
      return {
        target: ctx.database,
        target_listed: listed,
        plan_schema: plan.schema,
        plan_digest: plan.digest,
        lock_database: lock.database,
        lock_plan_digest: lock.plan_digest,
        plan_roles: plan.roles.length,
        changes: changes.sort((a, b) => compareCodeUnits(a.role, b.role)),
      };
    },

    async apply(ctx: StepContext, stepPlan: G6RolesCreatePlan): Promise<void> {
      if (stepPlan.changes.length > 0 && !stepPlan.target_listed) {
        throw new G6RolesCreateError("TargetMissing", "the plan database is absent from listDatabases");
      }
      const plan = loadG6Plan(source, ctx.database);
      if (plan.digest !== stepPlan.plan_digest) {
        throw new G6RolesCreateError("PlanMoved", "the plan digest changed between plan and apply");
      }
      const wanted = new Map(stepPlan.changes.map((change) => [change.role, change.action]));
      const existing = new Set(
        [...wanted.entries()].filter(([, action]) => action === "update").map(([role]) => role),
      );
      // roleCommands walks every plan role; only send the ones this plan listed.
      let created = 0;
      let updated = 0;
      for (const command of roleCommands(plan, existing) as Array<Record<string, unknown>>) {
        const role =
          typeof command.createRole === "string"
            ? command.createRole
            : typeof command.updateRole === "string"
              ? command.updateRole
              : null;
        if (role === null || !wanted.has(role)) continue;
        const expected = wanted.get(role);
        if (expected === "create" && !("createRole" in command)) {
          throw new G6RolesCreateError("ActionMismatch", "a planned create reached updateRole");
        }
        if (expected === "update" && !("updateRole" in command)) {
          throw new G6RolesCreateError("ActionMismatch", "a planned update reached createRole");
        }
        await ctx.db.command("admin", command);
        if ("createRole" in command) created += 1;
        else updated += 1;
      }
      applied.set(stepPlan, { created, updated });
    },

    async verify(ctx: StepContext, stepPlan: G6RolesCreatePlan): Promise<VerifyResult> {
      const plan = loadG6Plan(source, ctx.database);
      const live = await readLiveRoles(ctx.db, HALT);
      const reasons: string[] = [];
      for (const role of plan.roles) {
        const match = matchRole(role, live.get(role.role), ctx.database, HALT);
        if (!match.present) {
          reasons.push(`${role.role} is not defined in admin after apply.`);
          continue;
        }
        if (!match.matches) {
          reasons.push(`${role.role} still drifts from the plan after apply.`);
        }
      }
      // Every change this apply listed must now match.
      for (const change of stepPlan.changes) {
        const match = matchRole(
          plan.roles.find((role) => role.role === change.role)!,
          live.get(change.role),
          ctx.database,
          HALT,
        );
        if (!match.matches) {
          // Already covered above when the role is in the plan; keep the list non-empty on a partial apply.
          if (!reasons.some((reason) => reason.startsWith(change.role))) {
            reasons.push(`${change.role} was not left matching the plan.`);
          }
        }
      }
      return { ok: reasons.length === 0, reasons };
    },

    counts(stepPlan: G6RolesCreatePlan): Counts {
      return {
        plan_roles: stepPlan.plan_roles,
        roles_to_create: stepPlan.changes.filter((change) => change.action === "create").length,
        roles_to_update: stepPlan.changes.filter((change) => change.action === "update").length,
      };
    },

    appliedCounts(stepPlan: G6RolesCreatePlan): Counts {
      const record = applied.get(stepPlan) ?? { created: 0, updated: 0 };
      return { roles_created: record.created, roles_updated: record.updated };
    },
  };
}

export const g6RolesCreate = createG6RolesCreate({ lock: lockJson, opsGrants: opsRunGrants });
