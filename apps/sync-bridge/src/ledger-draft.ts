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
 */
import { validateEntry } from "../../../scripts/check-migration-ledger.mjs";

import type { Environment } from "./config.ts";
import type { HaltKind } from "./state/store.ts";

export const CLEAR_HALT_STEP_ID = "d4-clear-halt";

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
