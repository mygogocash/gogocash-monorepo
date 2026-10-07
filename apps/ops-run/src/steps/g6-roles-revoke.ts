/**
 * Digest-gated revoke of the G6 plan roles (#3042, #3015): dropRole for each
 * plan role that still exists in admin. The plan is the same g6-roles/v1 plan
 * g6-roles-drift checks — the image's plan lock plus ops-run manifests,
 * through planFromLock for the database OPS_RUN_MONGO_URI names.
 *
 * Only plan roles are dropped; unplanned custom roles (gogocash_ops_ddl, a
 * viewRole operator role, …) are counted nowhere and never named or touched.
 * Dry-run by default: one rolesInfoRead, no write. Apply recomputes the plan,
 * confirms the digest, then sends one dropRole per listed role. A second
 * apply's plan is empty. The report names plan role names and counts only.
 * Needs a principal that can dropRole on admin (today the break-glass
 * administrator). Dropping a role that users still hold removes their
 * privileges from that role; end those sessions too (g6-identities.md).
 */

import lockJson from "../../../../docs/migration/g6-plan.lock.json" with { type: "json" };
import { opsRunGrants } from "../../../../scripts/migration/lib/g6-ops-grants.mjs";
import type { Counts, Step, StepContext, VerifyResult } from "../types.ts";
import {
  compareCodeUnits,
  defaultG6PlanSource,
  loadG6Plan,
  lockOf,
  readLiveRoles,
  type G6PlanSource,
} from "./g6-roles-common.ts";

const STEP_ID = "g6-roles-revoke";
const HALT = `the ${STEP_ID} step halts.`;

export interface G6RolesRevokePlan {
  /** The database OPS_RUN_MONGO_URI names, which the plan is generated for. */
  target: string;
  plan_schema: string;
  /** The digest of the plan for the target at this commit. */
  plan_digest: string;
  lock_database: string;
  lock_plan_digest: string;
  /** Roles in the g6-roles/v1 plan. */
  plan_roles: number;
  /** Plan roles currently defined in admin, sorted by role name. */
  roles_to_drop: string[];
}

class G6RolesRevokeError extends Error {
  readonly codeName: string;

  constructor(codeName: string, message: string) {
    super(message);
    this.name = "G6RolesRevokeRefusal";
    this.codeName = codeName;
  }
}

const applied = new WeakMap<G6RolesRevokePlan, { dropped: number }>();

export function createG6RolesRevoke(source: G6PlanSource = defaultG6PlanSource): Step<G6RolesRevokePlan> {
  return {
    id: STEP_ID,
    version: 1,
    summary:
      "Drop the g6-roles/v1 plan roles from admin (dropRole per plan role that is present; dry-run by default; needs dropRole on admin). Unplanned custom roles are never touched.",

    async plan(ctx: StepContext): Promise<G6RolesRevokePlan> {
      const plan = loadG6Plan(source, ctx.database);
      const lock = lockOf(source);
      const live = await readLiveRoles(ctx.db, HALT);
      const roles_to_drop = plan.roles.map(({ role }) => role).filter((role) => live.has(role)).sort(compareCodeUnits);
      return {
        target: ctx.database,
        plan_schema: plan.schema,
        plan_digest: plan.digest,
        lock_database: lock.database,
        lock_plan_digest: lock.plan_digest,
        plan_roles: plan.roles.length,
        roles_to_drop,
      };
    },

    async apply(ctx: StepContext, stepPlan: G6RolesRevokePlan): Promise<void> {
      const plan = loadG6Plan(source, ctx.database);
      if (plan.digest !== stepPlan.plan_digest) {
        throw new G6RolesRevokeError("PlanMoved", "the plan digest changed between plan and apply");
      }
      const planned = new Set(plan.roles.map(({ role }) => role));
      let dropped = 0;
      for (const role of stepPlan.roles_to_drop) {
        if (!planned.has(role)) {
          throw new G6RolesRevokeError("UnplannedRole", "a role outside the plan reached dropRole");
        }
        await ctx.db.command("admin", { dropRole: role });
        dropped += 1;
      }
      applied.set(stepPlan, { dropped });
    },

    async verify(ctx: StepContext, stepPlan: G6RolesRevokePlan): Promise<VerifyResult> {
      const plan = loadG6Plan(source, ctx.database);
      const live = await readLiveRoles(ctx.db, HALT);
      const reasons: string[] = [];
      for (const { role } of plan.roles) {
        if (live.has(role)) reasons.push(`${role} is still defined in admin after revoke.`);
      }
      for (const role of stepPlan.roles_to_drop) {
        if (live.has(role) && !reasons.some((reason) => reason.startsWith(role))) {
          reasons.push(`${role} was not dropped.`);
        }
      }
      return { ok: reasons.length === 0, reasons };
    },

    counts(stepPlan: G6RolesRevokePlan): Counts {
      return {
        plan_roles: stepPlan.plan_roles,
        roles_to_drop: stepPlan.roles_to_drop.length,
      };
    },

    appliedCounts(stepPlan: G6RolesRevokePlan): Counts {
      const record = applied.get(stepPlan) ?? { dropped: 0 };
      return { roles_dropped: record.dropped };
    },
  };
}

export const g6RolesRevoke = createG6RolesRevoke({ lock: lockJson, opsGrants: opsRunGrants });
