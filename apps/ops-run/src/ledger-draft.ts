/**
 * The draft ledger entry printed after a successful apply and verify.
 *
 * Same front matter as docs/migration/ledger/TEMPLATE.md (#3043), in the
 * same order, so `validateEntry` in scripts/check-migration-ledger.mjs
 * accepts it. ops-run fills what it witnessed; the founder fills the
 * approval fields, saves the file under ledger/entries/ and signs it. A
 * draft is never evidence on its own: an entry counts only once signed.
 *
 * Every field is checked against the shape it must have, and the rendered
 * draft against `validateEntry` itself, so a draft cannot carry an email, a
 * URI, a hostname or a 24-hex id into git. The CLI runs the same check on the
 * planned values before an apply (`ledgerDraftProblems`), because a draft
 * rejected after an irreversible apply is too late. The target fingerprint is
 * deliberately absent: its hostnames are exactly what the ledger's value
 * rules keep out.
 */
import { ENVIRONMENTS, EVIDENCE_KEY_PATTERN, IMAGE_SHA_PATTERN, OPERATOR_PATTERN, STEP_ID_PATTERN } from "./cli.ts";
import { DIGEST_PATTERN } from "./digest.ts";
import { RUN_ID_PATTERN } from "./g4.ts";
import { ledgerViolations } from "./ledger-rules.ts";
import type { Counts, Environment } from "./types.ts";

const COUNT_KEY = /^[a-z][a-z0-9_]{0,63}$/;

export interface LedgerDraftInput {
  stepId: string;
  stepVersion: number;
  environment: Environment;
  planDigest: string;
  operator: string;
  preCounts: Counts;
  postCounts: Counts;
  /** The G4 drill run that authorised this apply. */
  runId: string;
  imageSha: string;
  preApplyDump: string | null;
  result: "PASS" | "FAIL";
}

/** Sorted compact JSON (valid YAML flow), or `none` when a step reports no counts. */
export function formatCounts(counts: Counts): string {
  const keys = Object.keys(counts).sort();
  if (keys.length === 0) return "none";
  for (const key of keys) {
    const value = counts[key];
    if (!COUNT_KEY.test(key)) throw new TypeError("ledger counts: keys are lower snake case");
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`ledger counts: ${key} must be a non-negative integer`);
    }
  }
  return JSON.stringify(Object.fromEntries(keys.map((key) => [key, counts[key]])));
}

/** Fields whose shape is wrong, by name. */
function shapeProblems(input: LedgerDraftInput): string[] {
  const checks: Array<[string, boolean]> = [
    ["step_id", STEP_ID_PATTERN.test(input.stepId)],
    ["step version", Number.isSafeInteger(input.stepVersion) && input.stepVersion > 0],
    ["environment", ENVIRONMENTS.includes(input.environment)],
    ["plan_digest", DIGEST_PATTERN.test(input.planDigest)],
    ["operator", OPERATOR_PATTERN.test(input.operator)],
    ["run_id", RUN_ID_PATTERN.test(input.runId)],
    ["image", IMAGE_SHA_PATTERN.test(input.imageSha)],
    ["pre-apply dump key", input.preApplyDump === null || EVIDENCE_KEY_PATTERN.test(input.preApplyDump)],
    ["result", input.result === "PASS" || input.result === "FAIL"],
  ];
  return checks.filter(([, ok]) => !ok).map(([field]) => field);
}

const CHECKER = "scripts/check-migration-ledger.mjs";

/**
 * Why a draft built from `input` would be refused, value-free: wrong-shape
 * fields by name, or the ledger checker's rule names. Empty when it renders.
 */
export function ledgerDraftProblems(input: LedgerDraftInput): string[] {
  const shape = shapeProblems(input);
  if (shape.length > 0) return shape.map((field) => `${field}: wrong shape`);
  const rules = ledgerViolations(draftText(input));
  return rules.length > 0 ? [`${CHECKER}: ${rules.join(", ")}`] : [];
}

export function renderLedgerDraft(input: LedgerDraftInput): string {
  const [field] = shapeProblems(input);
  if (field !== undefined) throw new TypeError(`ledger draft: ${field} does not have the required shape`);
  const text = draftText(input);
  const rules = ledgerViolations(text);
  if (rules.length > 0) throw new TypeError(`ledger draft: rejected by ${CHECKER} (${rules.join(", ")})`);
  return text;
}

function draftText(input: LedgerDraftInput): string {
  const dump = input.preApplyDump === null ? "" : ` The pre-apply dump is evidence key ${input.preApplyDump}.`;
  return `---
step_id: ${input.stepId}
environment: ${input.environment}
plan_digest: ${input.planDigest}
operator: ${input.operator}
approver: <founder fills: who approved>
approval_quote: "<founder fills: the approval, quoted exactly>"
approved_at: <founder fills: ISO 8601 UTC timestamp of the approval>
pre_counts: ${formatCounts(input.preCounts)}
post_counts: ${formatCounts(input.postCounts)}
run_id: ${input.runId}
result: ${input.result}
---

ops-run ${input.stepId} v${input.stepVersion} ran on ${input.environment} from image ${input.imageSha}, authorised by G4 drill run ${input.runId}; verify ${input.result}.${dump}
`;
}
