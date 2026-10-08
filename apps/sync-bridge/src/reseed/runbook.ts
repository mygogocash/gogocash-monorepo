// Pre-flip re-seed automation (plan §7.3 before any flip; d4-production-
// runbook.md section 12; registry ops.reseed-runbooks): fresh archive → load
// into a new database or branch → stream per §6.1 → exact verify → Hyperdrive
// switch. The Hyperdrive switch is PENDING for the founder unless a test hook
// records it; this module never calls Cloudflare or Hyperdrive itself.
//
// The post-flip path is ./inplace.ts (staging tables on the live branch).
// Nothing here prints a value, a document id, a resume token or a URL.

import { createHash } from "node:crypto";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { Environment } from "../config.ts";
import {
  checkConfirmation,
  confirmationRefusal,
  PlanError,
  shaped,
  type PlanStep,
} from "../flip/plan.ts";
import type { SqlClient } from "../sql/client.ts";

const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const FINGERPRINT = /^[0-9a-f]{16}$/;
const ARCHIVE_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/;

export interface ReseedRunbookInput {
  readonly environment: Environment;
  readonly pgFingerprint: string;
  readonly operator: string;
  /** Archive object key (a name, never a credential). */
  readonly archiveKey: string;
  /** Fingerprint of the old target kept until the new one verifies. */
  readonly oldTargetFingerprint: string;
  /** Fingerprint of the new database or branch the load writes. */
  readonly newTargetFingerprint: string;
}

export interface ReseedRunbookBounds {
  readonly startAt: OplogTs;
  readonly t0: OplogTs;
}

export interface ReseedRunbookHooks {
  /** Load the archive into the new target; returns the archive-derived bounds. */
  readonly loadArchive: (target: SqlClient) => Promise<ReseedRunbookBounds>;
  /** Stream from the archive start onto the new target per §6.1. */
  readonly stream: (target: SqlClient, bounds: ReseedRunbookBounds) => Promise<void>;
  /** Exact verify; must report diffs === 0 to continue. */
  readonly verify: (target: SqlClient) => Promise<{ readonly diffs: number }>;
  /**
   * Hyperdrive switch. When omitted the step stays PENDING for the founder
   * (no live Cloudflare or Hyperdrive call). Tests may supply a recorder.
   */
  readonly switchHyperdrive?: (input: {
    readonly fromFingerprint: string;
    readonly toFingerprint: string;
  }) => Promise<void>;
}

export interface ReseedRunbookOptions {
  readonly apply?: boolean;
  readonly confirmPlanDigest?: string;
  readonly hooks?: ReseedRunbookHooks;
}

export interface ReseedRunbookPlan {
  readonly digest: string;
  readonly steps: readonly PlanStep[];
  readonly refusal: string | null;
}

export interface ReseedRunbookResult {
  readonly plan: ReseedRunbookPlan;
  readonly result: "dry-run" | "applied" | "refused" | "stopped";
  readonly code: string | null;
  readonly detail: string | null;
  readonly steps: readonly PlanStep[];
  readonly bounds: ReseedRunbookBounds | null;
  readonly diffs: number | null;
  /** True when the Hyperdrive step stayed PENDING for the founder. */
  readonly hyperdrivePending: boolean;
}

function checkInput(input: ReseedRunbookInput): void {
  if (input.environment !== "preview" && input.environment !== "production") {
    throw new PlanError("environment");
  }
  if (shaped(input.pgFingerprint, FINGERPRINT) === null) throw new PlanError("pg-fingerprint");
  if (shaped(input.operator, OPERATOR) === null) throw new PlanError("operator");
  if (shaped(input.archiveKey, ARCHIVE_KEY) === null) throw new PlanError("specs", "archive-key");
  if (shaped(input.oldTargetFingerprint, FINGERPRINT) === null) {
    throw new PlanError("pg-fingerprint", "old-target");
  }
  if (shaped(input.newTargetFingerprint, FINGERPRINT) === null) {
    throw new PlanError("pg-fingerprint", "new-target");
  }
  if (input.oldTargetFingerprint === input.newTargetFingerprint) {
    throw new PlanError("pg-fingerprint", "same-target");
  }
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

function stepsOf(
  done: ReadonlySet<string>,
  pending: ReadonlySet<string>,
  notes: Readonly<Record<string, string>> = {},
): PlanStep[] {
  const step = (id: string, what: string, owner: string): PlanStep => ({
    id,
    what,
    owner,
    status: done.has(id) ? "DONE" : pending.has(id) ? "PENDING" : "TODO",
    note: notes[id] ?? null,
  });
  return [
    step("1", "fresh archive (section 5)", "ops"),
    step("2", "load into a new database or branch (section 6)", "migration-loader"),
    step("3", "stream per §6.1 (sections 7 and 8)", "sync-bridge"),
    step("4", "lag 0 and exact verify", "sync-bridge"),
    step("5", "switch each Hyperdrive config; keep the old target until verified", "founder"),
  ];
}

/**
 * Plans or applies the pre-flip re-seed runbook against a new target SqlClient.
 * Dry-run writes nothing. Production apply needs the plan digest confirmed.
 * The Hyperdrive switch is PENDING unless hooks.switchHyperdrive is supplied.
 */
export async function runReseedRunbook(
  target: SqlClient,
  input: ReseedRunbookInput,
  options: ReseedRunbookOptions = {},
): Promise<ReseedRunbookResult> {
  try {
    checkInput(input);
  } catch (error) {
    if (error instanceof PlanError) {
      return refused(emptyPlan(), error.code, error.message);
    }
    throw error;
  }

  const apply = options.apply === true;
  const hasSwitch = options.hooks?.switchHyperdrive !== undefined;
  const facts = {
    environment: input.environment,
    pg_fingerprint: input.pgFingerprint,
    operator: input.operator,
    archive_key: input.archiveKey,
    old_target: input.oldTargetFingerprint,
    new_target: input.newTargetFingerprint,
    hyperdrive: hasSwitch ? "hook" : "pending-founder",
  };
  const digest = planDigestOf(facts);
  const pending = hasSwitch ? new Set<string>() : new Set(["5"]);
  const plan: ReseedRunbookPlan = {
    digest,
    steps: stepsOf(new Set(), pending, {
      "1": input.archiveKey,
      "5": hasSwitch ? "test hook" : "founder: switch Hyperdrive; keep old target",
    }),
    refusal: null,
  };

  if (!apply) {
    return {
      plan,
      result: "dry-run",
      code: null,
      detail: null,
      steps: plan.steps,
      bounds: null,
      diffs: null,
      hyperdrivePending: !hasSwitch,
    };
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
    return refused(plan, "hooks-missing", "apply needs loadArchive, stream and verify");
  }

  const done = new Set<string>(["1"]);
  const notes: Record<string, string> = {
    "1": input.archiveKey,
    "5": hasSwitch ? "test hook" : "founder: switch Hyperdrive; keep old target",
  };

  try {
    const bounds = await hooks.loadArchive(target);
    done.add("2");
    notes["2"] = `start=${bounds.startAt.t}:${bounds.startAt.i}`;

    await hooks.stream(target, bounds);
    done.add("3");

    const { diffs } = await hooks.verify(target);
    done.add("4");
    notes["4"] = `diffs=${diffs}`;
    if (diffs !== 0) {
      return {
        plan: { ...plan, steps: stepsOf(done, pending, notes) },
        result: "stopped",
        code: "verify-diffs",
        detail: `exact verify reported ${diffs} diffs`,
        steps: stepsOf(done, pending, notes),
        bounds,
        diffs,
        hyperdrivePending: !hasSwitch,
      };
    }

    if (hooks.switchHyperdrive !== undefined) {
      await hooks.switchHyperdrive({
        fromFingerprint: input.oldTargetFingerprint,
        toFingerprint: input.newTargetFingerprint,
      });
      done.add("5");
      notes["5"] = "switched via hook";
    }

    const steps = stepsOf(done, hasSwitch ? new Set() : new Set(["5"]), notes);
    return {
      plan: { ...plan, steps },
      result: "applied",
      code: null,
      detail: null,
      steps,
      bounds,
      diffs: 0,
      hyperdrivePending: !hasSwitch,
    };
  } catch (error) {
    const code =
      error instanceof Error && /^[a-z0-9-]{1,64}$/.test(error.name) ? error.name : "unexpected-error";
    return {
      plan: { ...plan, steps: stepsOf(done, pending, notes) },
      result: "stopped",
      code,
      detail: "a re-seed runbook step failed",
      steps: stepsOf(done, pending, notes),
      bounds: null,
      diffs: null,
      hyperdrivePending: !hasSwitch,
    };
  }
}

function emptyPlan(): ReseedRunbookPlan {
  return { digest: "0".repeat(16), steps: stepsOf(new Set(), new Set(["5"])), refusal: null };
}

function refused(plan: ReseedRunbookPlan, code: string, detail: string): ReseedRunbookResult {
  return {
    plan: { ...plan, refusal: code },
    result: "refused",
    code,
    detail,
    steps: plan.steps,
    bounds: null,
    diffs: null,
    hyperdrivePending: true,
  };
}
