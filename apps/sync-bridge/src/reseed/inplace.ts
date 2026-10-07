// In-place per-group re-seed after a flip (plan §7.3; #3020): load Mongo-owned
// groups into staging tables on the live branch, stream and verify, then swap
// in one transaction. Never promotes a branch over PG-owned tables. Digest-
// gated like the flip planner; dry-run is the default.
//
// Steps:
//   1. Read ownership; refuse any PG-owned group in scope (or when none are
//      Mongo-owned).
//   2. Create staging (LIKE live) and copy live rows.
//   3. fillStaging hook: load the archive / stream into staging for
//      Mongo-owned groups only (the caller owns Mongo I/O).
//   4. Optional verify hook.
//   5. Swap Mongo-owned columns and children; completeReseed.
//   6. Drop staging.
//
// Nothing here prints a value, a document id, a resume token or a URL.

import { createHash } from "node:crypto";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { Environment } from "../config.ts";
import type { OwnershipRow } from "../flip/grants.ts";
import {
  checkConfirmation,
  confirmationRefusal,
  PlanError,
  shaped,
  type PlanStep,
} from "../flip/plan.ts";
import type { MirrorSpec } from "../reverse/enqueue-trigger.ts";
import type { SqlClient } from "../sql/client.ts";
import { createCheckpointStore, type StartMode } from "../state/store.ts";
import { mongoOwnedGroups, ReseedOwnedError, type MongoOwnedGroup } from "./owned.ts";
import {
  createStaging,
  dropStaging,
  stagingPresent,
  stagingSpecOf,
  StagingError,
  STAGING_SCHEMA,
} from "./staging.ts";
import { swapStaging, SwapError, type SwapResult } from "./swap.ts";

const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const FINGERPRINT = /^[0-9a-f]{16}$/;

export interface InPlaceReseedInput {
  readonly environment: Environment;
  readonly pgFingerprint: string;
  readonly operator: string;
  readonly specs: readonly MirrorSpec[];
  /** Fresh archive-derived bounds written by completeReseed after the swap. */
  readonly startAt: OplogTs;
  readonly t0: OplogTs;
  readonly mode?: StartMode;
  /**
   * Groups to re-seed; default every Mongo-owned group. A PG-owned entry is
   * refused.
   */
  readonly scope?: readonly { readonly ns: string; readonly group: string }[];
}

/** Staging context the fill and verify hooks receive. */
export interface StagingContext {
  readonly sql: SqlClient;
  readonly owned: readonly MongoOwnedGroup[];
  /** Live specs remapped onto the staging schema. */
  readonly stagingSpecs: readonly MirrorSpec[];
  readonly stagingSchema: typeof STAGING_SCHEMA;
}

export interface InPlaceReseedHooks {
  /**
   * After staging is created and live is copied: load Mongo-owned groups from
   * the fresh archive into staging and stream per §6.1. Required on apply.
   */
  readonly fillStaging: (ctx: StagingContext) => Promise<void>;
  /** Exact verify of staging against Mongo before the swap. */
  readonly verify?: (ctx: StagingContext) => Promise<void>;
}

export interface InPlaceReseedOptions {
  readonly apply?: boolean;
  readonly confirmPlanDigest?: string;
  readonly hooks?: InPlaceReseedHooks;
}

export interface InPlaceReseedPlan {
  readonly digest: string;
  readonly owned: readonly MongoOwnedGroup[];
  readonly steps: readonly PlanStep[];
  readonly refusal: string | null;
  /** True when the store is RESEED_REQUIRED. */
  readonly reseedRequired: boolean;
}

export interface InPlaceReseedResult {
  readonly plan: InPlaceReseedPlan;
  readonly result: "dry-run" | "applied" | "refused" | "stopped";
  readonly code: string | null;
  readonly detail: string | null;
  readonly steps: readonly PlanStep[];
  readonly swap: SwapResult | null;
}

function checkInput(input: InPlaceReseedInput): void {
  if (input.environment !== "preview" && input.environment !== "production") {
    throw new PlanError("environment");
  }
  if (shaped(input.pgFingerprint, FINGERPRINT) === null) throw new PlanError("pg-fingerprint");
  if (shaped(input.operator, OPERATOR) === null) throw new PlanError("operator");
  if (!Array.isArray(input.specs) || input.specs.length === 0) throw new PlanError("specs");
}

async function readOwnership(sql: SqlClient): Promise<readonly OwnershipRow[]> {
  const { rows } = await sql.query<{ ns: string; field_group: string; owner: string }>(
    "SELECT ns, field_group, owner FROM sync.ownership ORDER BY ns, field_group",
  );
  return rows.map((row) => ({
    ns: row.ns,
    fieldGroup: row.field_group,
    owner: row.owner as "mongo" | "pg",
  }));
}

function planDigestOf(facts: Record<string, unknown>): string {
  const json = JSON.stringify(facts, (_, value) => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return value;
  });
  return createHash("sha256").update(json).digest("hex").slice(0, 16);
}

function stepsOf(done: ReadonlySet<string>, notes: Readonly<Record<string, string>> = {}): PlanStep[] {
  const step = (id: string, what: string, owner = "sync-bridge"): PlanStep => ({
    id,
    what,
    owner,
    status: done.has(id) ? "DONE" : "TODO",
    note: notes[id] ?? null,
  });
  return [
    step("1", "read Mongo-owned groups; refuse any PG-owned group in scope"),
    step("2", "create staging tables (LIKE live) and copy live rows"),
    step("3", "load archive and stream into staging for Mongo-owned groups"),
    step("4", "exact verify of staging against Mongo"),
    step("5", "swap Mongo-owned columns and children; completeReseed"),
    step("6", "drop staging schema"),
  ];
}

/**
 * Plans or applies an in-place per-group re-seed. Dry-run writes nothing.
 * Production apply needs the plan digest confirmed.
 */
export async function runInPlaceReseed(
  sql: SqlClient,
  input: InPlaceReseedInput,
  options: InPlaceReseedOptions = {},
): Promise<InPlaceReseedResult> {
  try {
    checkInput(input);
  } catch (error) {
    if (error instanceof PlanError) {
      return refused(emptyPlan(), error.code, error.message);
    }
    throw error;
  }

  const apply = options.apply === true;
  const ownership = await readOwnership(sql);
  let owned: readonly MongoOwnedGroup[];
  try {
    owned = mongoOwnedGroups(input.specs, ownership, input.scope);
  } catch (error) {
    if (error instanceof ReseedOwnedError) {
      return refused(emptyPlan(), error.code, error.message);
    }
    throw error;
  }

  const state = await createCheckpointStore(sql).load();
  const reseedRequired = state?.state === "RESEED_REQUIRED";
  const facts = {
    environment: input.environment,
    pg_fingerprint: input.pgFingerprint,
    operator: input.operator,
    owned: owned.map((group) => `${group.ns}.${group.group}`).sort(),
    start_at: `${input.startAt.t}:${input.startAt.i}`,
    t0: `${input.t0.t}:${input.t0.i}`,
    mode: input.mode ?? "archive-oplog",
    reseed_required: reseedRequired,
  };
  const digest = planDigestOf(facts);
  const note1 = `${owned.length} mongo-owned groups`;
  const plan: InPlaceReseedPlan = {
    digest,
    owned,
    steps: stepsOf(new Set(["1"]), { "1": note1 }),
    refusal: null,
    reseedRequired,
  };

  if (!apply) {
    return { plan, result: "dry-run", code: null, detail: null, steps: plan.steps, swap: null };
  }

  if (!reseedRequired) {
    return refused(plan, "not-reseed-required", "the store is not RESEED_REQUIRED");
  }

  try {
    checkConfirmation(options.confirmPlanDigest);
  } catch (error) {
    if (error instanceof PlanError) return refused(plan, error.code, error.message);
    throw error;
  }
  const confirmation = confirmationRefusal(input.environment, digest, options.confirmPlanDigest);
  if (confirmation !== null) {
    return refused(plan, confirmation, confirmation);
  }

  const hooks = options.hooks;
  if (hooks === undefined) {
    return refused(plan, "fill-hook-missing", "apply needs fillStaging");
  }

  const done = new Set<string>(["1"]);
  const notes: Record<string, string> = { "1": note1 };

  try {
    if (await stagingPresent(sql)) await dropStaging(sql);
    await createStaging(sql, input.specs, owned);
    done.add("2");

    const ctx: StagingContext = {
      sql,
      owned,
      stagingSpecs: input.specs.map(stagingSpecOf),
      stagingSchema: STAGING_SCHEMA,
    };
    await hooks.fillStaging(ctx);
    done.add("3");

    if (hooks.verify !== undefined) {
      await hooks.verify(ctx);
    } else {
      notes["4"] = "skipped: no verify hook";
    }
    done.add("4");

    const swap = await swapStaging(sql, input.specs, owned, {
      startAt: input.startAt,
      t0: input.t0,
      ...(input.mode === undefined ? {} : { mode: input.mode }),
      operator: input.operator,
    });
    done.add("5");
    notes["5"] = `updated=${swap.updated},inserted=${swap.inserted},cleared=${swap.cleared}`;

    await dropStaging(sql);
    done.add("6");

    const steps = stepsOf(done, notes);
    return {
      plan: { ...plan, steps },
      result: "applied",
      code: null,
      detail: null,
      steps,
      swap,
    };
  } catch (error) {
    await dropStaging(sql).catch(() => undefined);
    if (error instanceof StagingError || error instanceof SwapError || error instanceof ReseedOwnedError) {
      const steps = stepsOf(done, notes);
      return {
        plan: { ...plan, steps },
        result: "stopped",
        code: error.code,
        detail: error.message,
        steps,
        swap: null,
      };
    }
    throw error;
  }
}

function emptyPlan(): InPlaceReseedPlan {
  return {
    digest: "0".repeat(16),
    owned: [],
    steps: stepsOf(new Set()),
    refusal: null,
    reseedRequired: false,
  };
}

function refused(plan: InPlaceReseedPlan, code: string, detail: string): InPlaceReseedResult {
  return {
    plan: { ...plan, refusal: code },
    result: "refused",
    code,
    detail,
    steps: plan.steps,
    swap: null,
  };
}
