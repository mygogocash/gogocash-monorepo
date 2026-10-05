/**
 * The draft ledger entry `sync-bridge clear-halt` prints after it has cleared
 * a halt (#3020 S4; plan §2.2 and §7 errors, D4 runbook section 12: resuming
 * needs the founder).
 *
 * Same front matter as docs/migration/ledger/TEMPLATE.md (#3043), in the same
 * order, plus `applied_at` right after `run_id`, as apps/ops-run's draft does.
 * The bridge fills what it witnessed: the step, the environment, the
 * operator, the time and the outcome. The founder fills the approval fields
 * and the run id (the bridge cannot know its Railway deployment id), saves the
 * file under ledger/entries/ and signs it. A draft is never evidence on its
 * own.
 *
 * Every field is checked against its shape, and the rendered text against
 * `validateEntry` itself (scripts/check-migration-ledger.mjs, imported, never
 * copied), so a draft cannot carry an email, a URI, a hostname or a 24-hex id
 * into git. main() runs the same check on the planned values before it
 * connects (`clearHaltDraftProblems`), because a draft rejected after the
 * clear is too late. This mirrors apps/ops-run/src/ledger-draft.ts without
 * importing it: the workspaces never import each other.
 *
 * `reverse-clear-halt` (#3016; src/reverse/service.ts) prints the same kind of
 * draft for a reverse mirror halt, under its own step id, with the cleared
 * reason, namespace and halt kind and what its rolled-back re-plan showed
 * (founder decision of 2026-10-04: a production reverse clear needs the
 * founder's plan digest and a ledger draft).
 */
import { validateEntry } from "../../../scripts/check-migration-ledger.mjs";

import type { Environment } from "./config.ts";
import type { ReverseHaltKind } from "./reverse/classify.ts";
import type { HaltKind } from "./state/store.ts";

export const CLEAR_HALT_STEP_ID = "d4-clear-halt";
export const REVERSE_CLEAR_HALT_STEP_ID = "reverse-clear-halt";

/**
 * What reverse-clear-halt's rolled-back re-plan showed: every kept document
 * planned and every read-only Mongo check passed; planned, but the halt's
 * Mongo rule could not be evaluated read-only (the approved plan says which);
 * or no kept row, which only a transient or unexpected halt allows.
 */
export type ReverseProbeOutcome = "planned" | "planned-unchecked" | "no-rows";

export interface ReverseClearHaltDraftInput {
  readonly environment: Environment;
  readonly operator: string;
  /** The cleared halt's reason: its code, or its code, a dot and its detail. */
  readonly reason: string;
  /** The cleared halt's namespace, or null when it had none. */
  readonly ns: string | null;
  /** Null only in the planned draft main() checks before it reads the row. */
  readonly haltKind: ReverseHaltKind | null;
  readonly probe: ReverseProbeOutcome;
  /** When the clear committed, from `formatAppliedAt`. */
  readonly appliedAt: string;
  /** The confirmed plan digest, or null when the clear needed none. */
  readonly planDigest: string | null;
}

export interface ClearHaltDraftInput {
  readonly environment: Environment;
  readonly operator: string;
  /** The halt code that was cleared. */
  readonly reason: string;
  readonly haltKind: HaltKind | null;
  /** What the rolled-back probe showed, or `skipped` for a pre-open halt. */
  readonly probe: "applied" | "no-group" | "skipped";
  /** The resume point was inside both windows but under the 24 h margin. */
  readonly marginLow: boolean;
  /** When the clear committed, from `formatAppliedAt`: `YYYY-MM-DDTHH:MM:SSZ`. */
  readonly appliedAt: string;
  /** The confirmed plan digest (16 hex), or null when the clear needed none. */
  readonly planDigest: string | null;
}

const ENVIRONMENTS: readonly string[] = ["preview", "production"];
const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HALT_KINDS: readonly string[] = ["pre-open", "server", "capture", "apply", "unexpected"];
const PROBES: readonly string[] = ["applied", "no-group", "skipped"];
const APPLIED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const PLAN_DIGEST = /^[0-9a-f]{16}$/;
const CHECKER = "scripts/check-migration-ledger.mjs";
/** A reverse halt's reason, the shape src/reverse/state.ts stores. */
const REVERSE_REASON = /^[a-z][a-z0-9-]{0,63}(?:\.[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/;
const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;
const REVERSE_HALT_KINDS: readonly string[] = ["rejection", "refusal", "transient", "unexpected"];
const REVERSE_PROBES: readonly string[] = ["planned", "planned-unchecked", "no-rows"];

/**
 * `date` in UTC as `YYYY-MM-DDTHH:MM:SSZ`, rounded UP to the whole second, so
 * the time is never earlier than the moment the clear committed.
 */
export function formatAppliedAt(date: Date): string {
  const ms = date instanceof Date ? date.getTime() : Number.NaN;
  if (!Number.isFinite(ms)) throw new TypeError("applied_at: not a valid date");
  return `${new Date(Math.ceil(ms / 1000) * 1000).toISOString().slice(0, 19)}Z`;
}

function isAppliedAt(value: unknown): boolean {
  if (typeof value !== "string" || !APPLIED_AT.test(value)) return false;
  const ms = new Date(value).getTime();
  // A real calendar time: 2026-02-30 would round-trip to March.
  return Number.isFinite(ms) && formatAppliedAt(new Date(ms)) === value;
}

/** Fields whose shape is wrong, by name. */
function shapeProblems(input: ClearHaltDraftInput): string[] {
  const checks: Array<[string, boolean]> = [
    ["environment", ENVIRONMENTS.includes(input.environment)],
    ["operator", typeof input.operator === "string" && OPERATOR.test(input.operator)],
    ["reason", typeof input.reason === "string" && CODE.test(input.reason)],
    ["halt kind", input.haltKind === null || HALT_KINDS.includes(input.haltKind)],
    ["probe", PROBES.includes(input.probe)],
    ["margin", typeof input.marginLow === "boolean"],
    ["applied_at", isAppliedAt(input.appliedAt)],
    ["plan_digest", input.planDigest === null || (typeof input.planDigest === "string" && PLAN_DIGEST.test(input.planDigest))],
  ];
  return checks.filter(([, ok]) => !ok).map(([field]) => field);
}

/** Rule names `validateEntry` reports, never values. */
function ledgerViolations(text: string): string[] {
  return validateEntry(text).map(String);
}

/**
 * Why a draft built from `input` would be refused, value-free: wrong-shape
 * fields by name, or the ledger checker's rule names. Empty when it renders.
 */
export function clearHaltDraftProblems(input: ClearHaltDraftInput): string[] {
  const shape = shapeProblems(input);
  if (shape.length > 0) return shape.map((field) => `${field}: wrong shape`);
  const rules = ledgerViolations(draftText(input));
  return rules.length > 0 ? [`${CHECKER}: ${rules.join(", ")}`] : [];
}

export function renderClearHaltDraft(input: ClearHaltDraftInput): string {
  const problems = clearHaltDraftProblems(input);
  if (problems.length > 0) throw new TypeError(`ledger draft: ${problems.join("; ")}`);
  return draftText(input);
}

const PROBE_TEXT: Readonly<Record<ClearHaltDraftInput["probe"], string>> = {
  applied: "applied one group and rolled it back",
  "no-group": "closed no group, which this halt kind allows",
  skipped: "did not run, because the halt came from the pre-open check",
};

function draftText(input: ClearHaltDraftInput): string {
  const margin = input.marginLow ? ", under the 24 h margin, so the resume point was paged as margin-low" : "";
  return `---
step_id: ${CLEAR_HALT_STEP_ID}
environment: ${input.environment}
plan_digest: ${input.planDigest ?? "none"}
operator: ${input.operator}
approver: <founder fills: who approved>
approval_quote: "<founder fills: the approval, quoted exactly>"
approved_at: <founder fills: ISO 8601 UTC timestamp of the approval>
pre_counts: none
post_counts: none
run_id: <founder fills: the Railway deployment id of the sync-bridge service>
applied_at: ${input.appliedAt}
result: PASS
---

sync-bridge clear-halt on ${input.environment} cleared a HALTED store whose reason was ${input.reason} (halt kind ${input.haltKind ?? "not recorded"}). The read-only pre-open check of the resume point passed${margin}; the rolled-back probe ${PROBE_TEXT[input.probe]}. The store is STREAMING again, and the next run resumes from the stored checkpoint.
`;
}

/** The reverse draft's wrong-shape fields, by name. */
function reverseShapeProblems(input: ReverseClearHaltDraftInput): string[] {
  const checks: Array<[string, boolean]> = [
    ["environment", ENVIRONMENTS.includes(input.environment)],
    ["operator", typeof input.operator === "string" && OPERATOR.test(input.operator)],
    ["reason", typeof input.reason === "string" && REVERSE_REASON.test(input.reason)],
    ["namespace", input.ns === null || (typeof input.ns === "string" && NAMESPACE.test(input.ns))],
    ["halt kind", input.haltKind === null || REVERSE_HALT_KINDS.includes(input.haltKind)],
    ["probe", REVERSE_PROBES.includes(input.probe)],
    ["applied_at", isAppliedAt(input.appliedAt)],
    ["plan_digest", input.planDigest === null || (typeof input.planDigest === "string" && PLAN_DIGEST.test(input.planDigest))],
  ];
  return checks.filter(([, ok]) => !ok).map(([field]) => field);
}

/** Why a reverse draft built from `input` would be refused, value-free; empty when it renders. */
export function reverseClearHaltDraftProblems(input: ReverseClearHaltDraftInput): string[] {
  const shape = reverseShapeProblems(input);
  if (shape.length > 0) return shape.map((field) => `${field}: wrong shape`);
  const rules = ledgerViolations(reverseDraftText(input));
  return rules.length > 0 ? [`${CHECKER}: ${rules.join(", ")}`] : [];
}

export function renderReverseClearHaltDraft(input: ReverseClearHaltDraftInput): string {
  const problems = reverseClearHaltDraftProblems(input);
  if (problems.length > 0) throw new TypeError(`ledger draft: ${problems.join("; ")}`);
  return reverseDraftText(input);
}

const REVERSE_PROBE_TEXT: Readonly<Record<ReverseProbeOutcome, string>> = {
  planned: "planned every kept document, and the read-only Mongo checks passed",
  "planned-unchecked":
    "planned every kept document; the read-only Mongo checks passed, but could not evaluate this halt's own rule, as the approved plan states",
  "no-rows": "found no kept row, which this halt kind allows",
};

function reverseDraftText(input: ReverseClearHaltDraftInput): string {
  return `---
step_id: ${REVERSE_CLEAR_HALT_STEP_ID}
environment: ${input.environment}
plan_digest: ${input.planDigest ?? "none"}
operator: ${input.operator}
approver: <founder fills: who approved>
approval_quote: "<founder fills: the approval, quoted exactly>"
approved_at: <founder fills: ISO 8601 UTC timestamp of the approval>
pre_counts: none
post_counts: none
run_id: <founder fills: the Railway deployment id of the reverse mirror service>
applied_at: ${input.appliedAt}
result: PASS
---

sync-bridge reverse-clear-halt on ${input.environment} cleared a HALTED reverse mirror whose reason was ${input.reason}${input.ns === null ? "" : ` in ${input.ns}`} (halt kind ${input.haltKind ?? "not recorded"}). The rolled-back re-plan of the kept outbox batch ${REVERSE_PROBE_TEXT[input.probe]}. No outbox row was skipped or deleted: the reverse mirror is RUNNING again, and the next reverse-run mirrors the kept rows in order.
`;
}
