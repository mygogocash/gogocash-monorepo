// Erasure-ledger replay (I9; #3390; plan §8 step 9, §11.2, §12).
// Ops-run pattern: dry-run default, digest-gated --apply, value-free evidence.
// Takes a restore point (or T_rb wall time), applies every ledger entry newer
// than it to Postgres, then runs the dual-store presence scan. PASS only when
// erased_subjects_present = 0. Idempotent.

import type { Db } from "mongodb";

import { validateEntry } from "../../../../scripts/check-migration-ledger.mjs";

import type { Environment } from "../config.ts";
import {
  checkConfirmation,
  confirmationRefusal,
  PlanError,
  planDigestOf,
  shaped,
  type PlanFacts,
  type PlanStep,
} from "../flip/plan.ts";
import { formatAppliedAt } from "../ledger-draft.ts";
import type { SqlClient } from "../sql/client.ts";
import { applyErasureToPostgres } from "./apply-pg.ts";
import { erasurePlanFacts, listErasureEntriesNewerThan, type ErasureLedgerEntry } from "./ledger.ts";
import { listMongoErasureEntriesNewerThan, syncMongoLedgerIntoPostgres } from "./mongo-ledger.ts";
import { scanErasedSubjects, type ErasureScanResult } from "./scan.ts";

export const ERASURE_REPLAY_STEP_ID = "erasure-ledger-replay";

const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const FINGERPRINT = /^[0-9a-f]{16}$/;

export interface ErasureReplayInput {
  readonly environment: Environment;
  readonly pgFingerprint: string;
  readonly operator: string;
  /** Restore point / T_rb wall time: entries with erased_at > this are replayed. */
  readonly restorePoint: Date;
}

export interface ErasureReplayOptions {
  readonly apply?: boolean;
  readonly confirmPlanDigest?: string;
  /** Optional Mongo for the dual-store half of the scan. */
  readonly mongo?: Db;
  /**
   * When set, load Mongo erasure_ledger rows newer than the restore point
   * into sync.erasure_ledger before planning (survives a Postgres restore).
   */
  readonly mongoLedger?: Db;
  /** Test seam: override the entry list (still value-free in the plan). */
  readonly entries?: readonly ErasureLedgerEntry[];
  /** Test seam: fixed "now" for anonymize timestamps. */
  readonly now?: Date;
}

export interface ErasureReplayPlan {
  readonly digest: string;
  readonly facts: PlanFacts;
  readonly steps: readonly PlanStep[];
  readonly refusal: string | null;
  readonly entryCount: number;
}

export interface ErasureReplayResult {
  readonly plan: ErasureReplayPlan;
  readonly result: "dry-run" | "applied" | "refused" | "stopped" | "already-applied";
  readonly code: string | null;
  readonly detail: string | null;
  readonly scan: ErasureScanResult | null;
  readonly applied: number;
  readonly ledgerDraft: string | null;
}

function checkInput(input: ErasureReplayInput): void {
  if (input.environment !== "preview" && input.environment !== "production") {
    throw new PlanError("environment");
  }
  if (shaped(input.pgFingerprint, FINGERPRINT) === null) throw new PlanError("pg-fingerprint");
  if (shaped(input.operator, OPERATOR) === null) throw new PlanError("operator");
  if (!(input.restorePoint instanceof Date) || Number.isNaN(input.restorePoint.getTime())) {
    throw new PlanError("specs", "restore-point");
  }
}

function stepsOf(
  done: ReadonlySet<string>,
  notes: Readonly<Record<string, string>> = {},
): PlanStep[] {
  const step = (id: string, what: string, owner: string): PlanStep => ({
    id,
    what,
    owner,
    status: done.has(id) ? "DONE" : "TODO",
    note: notes[id] ?? null,
  });
  return [
    step("1", "load erasure-ledger entries newer than the restore point", "sync-bridge"),
    step("2", "apply each entry to Postgres (anonymise typed users; clear raw.docs)", "erasure_orchestrator"),
    step("3", "dual-store presence scan; PASS when erased_subjects_present = 0", "sync-bridge"),
  ];
}

function draftOf(
  input: ErasureReplayInput,
  digest: string,
  facts: ReturnType<typeof erasurePlanFacts>,
  scan: ErasureScanResult,
  appliedAt: string,
): string {
  const text = `---
step_id: ${ERASURE_REPLAY_STEP_ID}
environment: ${input.environment}
plan_digest: ${digest}
operator: ${input.operator}
approver: <founder fills: who approved>
approval_quote: "<founder fills: the approval, quoted exactly>"
approved_at: <founder fills: ISO 8601 UTC timestamp of the approval>
pre_counts: entries=${facts.entry_count}, already_postgres=${facts.already_postgres}
post_counts: erased_subjects_present=${scan.erasedSubjectsPresent}, scanned=${scan.scanned}, postgres_present=${scan.postgresPresent}
run_id: <founder fills: the run id of the replay>
applied_at: ${appliedAt}
result: PASS
---

sync-bridge erasure-ledger replay (I9) on ${input.environment}: ${facts.entry_count} ledger entries newer than the restore point; scan erased_subjects_present=${scan.erasedSubjectsPresent}.
`;
  const rules = validateEntry(text).map(String);
  if (rules.length > 0) {
    throw new TypeError(`ledger draft: scripts/check-migration-ledger.mjs: ${rules.join(", ")}`);
  }
  return text;
}

/**
 * Plan or apply I9 erasure-ledger replay. Dry-run writes nothing.
 * Production apply needs --confirm-plan-digest matching the dry-run.
 */
export async function runErasureReplay(
  sql: SqlClient,
  input: ErasureReplayInput,
  options: ErasureReplayOptions = {},
): Promise<ErasureReplayResult> {
  try {
    checkInput(input);
  } catch (error) {
    if (error instanceof PlanError) {
      return refused(
        {
          digest: "0".repeat(16),
          facts: { step: ERASURE_REPLAY_STEP_ID, version: "1" },
          steps: stepsOf(new Set()),
          refusal: error.code,
          entryCount: 0,
        },
        error.code,
        error.message,
      );
    }
    throw error;
  }

  // Dry-run reads Mongo for the plan without writing Postgres. Apply syncs
  // Mongo → sync.erasure_ledger first so a restored Postgres still sees every
  // erasure recorded during the migration window.
  let entries: readonly ErasureLedgerEntry[];
  if (options.entries !== undefined) {
    entries = options.entries;
  } else if (options.apply === true && options.mongoLedger !== undefined) {
    ({ entries } = await syncMongoLedgerIntoPostgres(sql, options.mongoLedger, input.restorePoint));
    entries = await listErasureEntriesNewerThan(sql, input.restorePoint);
  } else if (options.mongoLedger !== undefined) {
    entries = await listMongoErasureEntriesNewerThan(options.mongoLedger, input.restorePoint);
  } else {
    entries = await listErasureEntriesNewerThan(sql, input.restorePoint);
  }
  const entryFacts = erasurePlanFacts(entries);
  const facts: PlanFacts = {
    step: ERASURE_REPLAY_STEP_ID,
    version: "1",
    environment: input.environment,
    pg: input.pgFingerprint,
    operator: input.operator,
    restore_point: input.restorePoint.toISOString(),
    entry_count: String(entryFacts.entry_count),
    with_email_hmac: String(entryFacts.with_email_hmac),
    with_phone_hmac: String(entryFacts.with_phone_hmac),
    already_postgres: String(entryFacts.already_postgres),
    entries_sha256: entryFacts.entries_sha256,
    mongo_scan: options.mongo === undefined ? "postgres-only" : "dual-store",
  };
  const digest = planDigestOf(facts);
  const plan: ErasureReplayPlan = {
    digest,
    facts,
    steps: stepsOf(new Set(["1"]), {
      "1": `entries=${entryFacts.entry_count}`,
    }),
    refusal: null,
    entryCount: entries.length,
  };

  if (options.apply !== true) {
    return {
      plan,
      result: "dry-run",
      code: null,
      detail: null,
      scan: null,
      applied: 0,
      ledgerDraft: null,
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

  // Already fully applied: every entry already has postgres and the scan is 0.
  if (
    entries.length > 0 &&
    entries.every((e) => e.storesCompleted.includes("postgres"))
  ) {
    const scan = await scanErasedSubjects(sql, entries, options.mongo);
    if (scan.erasedSubjectsPresent === 0) {
      return {
        plan: {
          ...plan,
          steps: stepsOf(new Set(["1", "2", "3"]), {
            "1": `entries=${entries.length}`,
            "2": "already-applied",
            "3": `erased_subjects_present=0`,
          }),
        },
        result: "already-applied",
        code: null,
        detail: null,
        scan,
        applied: 0,
        ledgerDraft: null,
      };
    }
  }

  let applied = 0;
  const now = options.now ?? new Date();
  try {
    await sql.transaction(async (tx) => {
      for (const entry of entries) {
        await applyErasureToPostgres(tx, entry, now);
        applied += 1;
      }
    });
  } catch (error) {
    const code =
      error instanceof Error && /^[a-z0-9_-]{1,64}$/i.test(error.name)
        ? error.name
        : "apply-failed";
    return {
      plan: {
        ...plan,
        steps: stepsOf(new Set(["1"]), { "1": `entries=${entries.length}` }),
      },
      result: "stopped",
      code,
      detail: "erasure apply failed",
      scan: null,
      applied,
      ledgerDraft: null,
    };
  }

  // Re-read so stores_completed reflects the apply before the scan.
  const after = await listErasureEntriesNewerThan(sql, input.restorePoint);
  const scan = await scanErasedSubjects(sql, after, options.mongo);
  const done = new Set(["1", "2", "3"]);
  const notes = {
    "1": `entries=${after.length}`,
    "2": `applied=${applied}`,
    "3": `erased_subjects_present=${scan.erasedSubjectsPresent}`,
  };

  if (scan.erasedSubjectsPresent !== 0) {
    return {
      plan: { ...plan, steps: stepsOf(done, notes) },
      result: "stopped",
      code: "scan-not-zero",
      detail: `erased_subjects_present=${scan.erasedSubjectsPresent}`,
      scan,
      applied,
      ledgerDraft: null,
    };
  }

  const appliedAt = formatAppliedAt(now);
  return {
    plan: { ...plan, steps: stepsOf(done, notes) },
    result: "applied",
    code: null,
    detail: null,
    scan,
    applied,
    ledgerDraft: draftOf(input, digest, entryFacts, scan, appliedAt),
  };
}

function refused(plan: ErasureReplayPlan, code: string, detail: string): ErasureReplayResult {
  return {
    plan: { ...plan, refusal: code },
    result: "refused",
    code,
    detail,
    scan: null,
    applied: 0,
    ledgerDraft: null,
  };
}
