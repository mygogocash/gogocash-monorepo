// The D3 rehearsal record (#3022, plan section 6, steps 4 and 5): one
// deterministic markdown page per rehearsal, built from the value-free load
// and verify reports. It is the "runbook with the measured timings" that the
// D3 exit needs, so it refuses to render without T_etl and T_verify.
//
// The page holds names, counts, codes, SQLSTATEs, HMAC ids and durations
// only, because the reports it reads hold nothing else. It carries no date or
// clock reading of its own, so the same reports always give the same bytes.

import type { LoadReport } from "./load.ts";
import { budgetCheck } from "./timing.ts";
import type { VerifyReport } from "./verify.ts";

export type RunbookErrorCode = "timings-missing" | "report-invalid";

/** A record that cannot be rendered. The message is the code and a field name. */
export class RunbookError extends Error {
  readonly code: RunbookErrorCode;

  constructor(code: RunbookErrorCode, field?: string) {
    super(field === undefined ? code : `${code}: ${field}`);
    this.name = "RunbookError";
    this.code = code;
  }
}

export type RehearsalNumber = 1 | 2 | 3 | "synthetic";
export type TargetKind =
  | "ephemeral-postgres-17"
  | "planetscale-branch"
  | "pglite-synthetic";

export const REHEARSALS: readonly RehearsalNumber[] = [1, 2, 3, "synthetic"];
export const TARGET_KINDS: readonly TargetKind[] = [
  "ephemeral-postgres-17",
  "planetscale-branch",
  "pglite-synthetic",
];

export interface RehearsalRecord {
  readonly rehearsal: RehearsalNumber;
  readonly target_kind: TargetKind;
  /** The archive's object key (a name, never a value); null for synthetic runs. */
  readonly archive_key: string | null;
  readonly load: LoadReport;
  readonly verify: VerifyReport;
  readonly freeze_window_ms: number;
  /** Spike S5: how long the rehearsal branch took to create; null when not measured. */
  readonly branch_create_ms?: number | null;
}

const BUDGET_LINE = "T_etl + T_verify ≤ 1/3 of the freeze window";
/**
 * Only the media report is non-gating (founder decision on #3022,
 * 2026-10-04). Any other check marked gating:false is judged as gating, so an
 * edited report cannot hide a failure that way.
 */
const isNonGating = (check: VerifyReport["checks"][number]) =>
  check.gating === false && check.id === "media";
const RESULTS = new Set(["PASS", "FAIL"]);
const STEP_RESULTS = ["PASS", "FAIL", "SKIPPED"] as const;

const isDuration = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function invalid(field: string): never {
  throw new RunbookError("report-invalid", field);
}

/** A table cell: no line break, and a pipe cannot end the cell. */
function cell(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|");
}

const code = (text: string) => `\`${cell(text)}\``;

/** The ms as given: an integer as is, a fraction to three places. */
const msText = (ms: number) =>
  Number.isInteger(ms) ? String(ms) : ms.toFixed(3);

/** `360000 ms (6 min 0.000 s)`: the ms, then a reading aid. */
function formatMs(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const seconds = ((ms - minutes * 60_000) / 1000).toFixed(3);
  return `${msText(ms)} ms (${minutes} min ${seconds} s)`;
}

function checkRecord(record: RehearsalRecord): {
  etl: number;
  verify: number;
} {
  if (!isObject(record)) invalid("record");
  const { load, verify } = record;
  if (!isObject(load) || load.version !== 1 || load.relation !== "v1") {
    invalid("load");
  }
  if (!isObject(verify) || verify.version !== 1 || verify.relation !== "v1") {
    invalid("verify");
  }
  // The timings first: a report without them is the refusal the D3 exit needs.
  const etl = (load.timings as unknown as Record<string, unknown> | undefined)
    ?.t_etl_ms;
  const verifyMs = (
    verify.timings as unknown as Record<string, unknown> | undefined
  )?.t_verify_ms;
  if (!isDuration(etl)) throw new RunbookError("timings-missing", "t_etl_ms");
  if (!isDuration(verifyMs)) {
    throw new RunbookError("timings-missing", "t_verify_ms");
  }
  if (!RESULTS.has(load.result as string)) invalid("load.result");
  if (!RESULTS.has(verify.result as string)) invalid("verify.result");
  if (!Array.isArray(load.namespaces)) invalid("load.namespaces");
  if (!Array.isArray(load.constraints)) invalid("load.constraints");
  if (!Array.isArray(verify.checks)) invalid("verify.checks");
  if (!REHEARSALS.includes(record.rehearsal)) invalid("rehearsal");
  if (!TARGET_KINDS.includes(record.target_kind)) invalid("target_kind");
  if (
    record.archive_key !== null &&
    (typeof record.archive_key !== "string" ||
      record.archive_key === "" ||
      /[`\u0000-\u001f\u007f]/.test(record.archive_key))
  ) {
    invalid("archive_key");
  }
  if (!isDuration(record.freeze_window_ms) || record.freeze_window_ms === 0) {
    invalid("freeze_window_ms");
  }
  const branch = record.branch_create_ms;
  if (branch !== undefined && branch !== null && !isDuration(branch)) {
    invalid("branch_create_ms");
  }
  return { etl, verify: verifyMs };
}

function rowsCell(rows: Readonly<Record<string, number>>): string {
  const entries = Object.entries(rows ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (entries.length === 0) return "none";
  return entries.map(([table, count]) => `${code(table)} ${count}`).join(", ");
}

const orNone = (value: unknown) =>
  value === null || value === undefined || value === ""
    ? "none"
    : cell(String(value));

/**
 * The rehearsal record as markdown. Throws RunbookError 'timings-missing'
 * when T_etl or T_verify is absent, not finite or negative, and
 * 'report-invalid' for any other field of the wrong shape.
 */
export function renderRehearsalRecord(record: RehearsalRecord): string {
  const timings = checkRecord(record);
  const { load, verify } = record;
  const budget = budgetCheck(
    { t_etl_ms: timings.etl, t_verify_ms: timings.verify },
    record.freeze_window_ms,
  );
  const synthetic = record.target_kind === "pglite-synthetic";
  const title =
    record.rehearsal === "synthetic"
      ? "synthetic"
      : `rehearsal ${record.rehearsal}`;
  const branch = record.branch_create_ms;
  const lines: string[] = [];
  const push = (...more: string[]) => lines.push(...more);

  push(`# D3 rehearsal record: ${title}`, "");
  push(
    "Value-free: names, counts, codes, SQLSTATEs, HMAC ids and durations only.",
    "",
  );
  push("| Field | Value |", "| --- | --- |");
  push(`| Rehearsal | ${title} |`);
  push(`| Target kind | ${code(record.target_kind)} |`);
  push(
    `| Archive key | ${record.archive_key !== null ? code(record.archive_key) : record.rehearsal === "synthetic" ? "none (synthetic)" : "not recorded"} |`,
  );
  push(`| Relation | ${load.relation} |`);
  push(`| Load result | ${load.result} |`);
  push(`| Verify result | ${verify.result} |`);
  push("");

  push("## Timing record", "");
  push("| Field | Value |", "| --- | --- |");
  push(`| T_etl | ${formatMs(timings.etl)} |`);
  push(`| T_verify | ${formatMs(timings.verify)} |`);
  push(`| T_etl + T_verify | ${formatMs(budget.total_ms)} |`);
  push(`| Freeze window | ${formatMs(record.freeze_window_ms)} |`);
  push(`| Budget (1/3 of the freeze window) | ${formatMs(budget.budget_ms)} |`);
  push(
    `| Branch creation time (S5) | ${branch === undefined || branch === null ? "not measured" : formatMs(branch)} |`,
  );
  push(
    `| Budget evidence | ${synthetic ? "no: pglite-synthetic timings are not evidence for the budget" : "yes"} |`,
  );
  const phases = load.timings as unknown as Record<string, unknown>;
  for (const [name, label] of [
    ["read_transform_ms", "Load phase: read and transform"],
    ["copy_ms", "Load phase: COPY"],
    ["post_load_ms", "Load phase: post-load constraints"],
  ] as const) {
    const value = phases[name];
    if (isDuration(value)) push(`| ${label} | ${formatMs(value)} |`);
  }
  push("");
  push(
    `- ${BUDGET_LINE}: **${budget.result}** (${msText(budget.total_ms)} ms of ${budget.budget_ms} ms)`,
  );
  push("");

  push("## Load", "");
  push(
    `- T0 source: ${orNone(load.t0_source)}; T0: ${load.t0 === null || load.t0 === undefined ? "none" : `${load.t0.t}.${load.t0.i}`}`,
  );
  const failure = load.failure;
  if (failure === null || failure === undefined) {
    push("- Failure: none");
  } else {
    push(
      `- Failure: ${code(String(failure.code))} in ${code(String(failure.ns ?? ""))}; table ${orNone(failure.table)}; SQLSTATE ${orNone(failure.sqlstate)}; id ${orNone(failure.id)}; offset ${orNone(failure.offset)}; path ${orNone(failure.path)}`,
    );
  }
  push("");
  push(
    "| Namespace | Kind | Disposition | Archive documents | Rows |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const ns of load.namespaces) {
    push(
      `| ${code(ns.ns)} | ${cell(ns.kind)} | ${orNone(ns.disposition)} | ${ns.archive_documents} | ${rowsCell(ns.rows)} |`,
    );
  }
  push("");

  push("## Constraints", "");
  const counts = Object.fromEntries(STEP_RESULTS.map((r) => [r, 0])) as Record<
    (typeof STEP_RESULTS)[number],
    number
  >;
  for (const step of load.constraints) {
    if (step.result in counts) counts[step.result] += 1;
  }
  const deferred = Object.entries(load.deferred_to_flip ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const deferredTotal = deferred.reduce((sum, [, n]) => sum + n, 0);
  push("| Field | Value |", "| --- | --- |");
  for (const result of STEP_RESULTS) {
    push(`| Constraint steps ${result} | ${counts[result]} |`);
  }
  push(`| Recipes deferred to the flip | ${deferredTotal} |`);
  for (const [recipe, n] of deferred) {
    push(`| Deferred: ${code(recipe)} | ${n} |`);
  }
  push("");
  const failed = load.constraints.filter((step) => step.result === "FAIL");
  for (const step of failed) {
    push(
      `- FAIL ${cell(step.kind)} ${code(step.name)} on ${orNone(step.table)}: SQLSTATE ${orNone(step.sqlstate)}`,
    );
  }
  if (failed.length > 0) push("");

  push("## Verify", "");
  push(
    "| Check | Result | Failures | Gating | Reason |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const check of verify.checks) {
    push(
      `| ${code(check.id)} | ${check.result} | ${check.failures} | ${isNonGating(check) ? "no" : "yes"} | ${check.reason === null || check.reason === undefined ? "" : cell(check.reason)} |`,
    );
  }
  push("");
  // The non-gating media report is printed, never judged.
  const gating = verify.checks.filter((check) => !isNonGating(check));
  const nonGating = verify.checks.filter(isNonGating);

  push("## Outcome", "");
  if (synthetic || record.rehearsal === "synthetic") {
    push("- Clean rehearsal: **not applicable** (synthetic run)");
  } else {
    // Plan section 6: a clean rehearsal is a PASS load (every constraint
    // step included; a failed step fails the load in S1, and it is checked
    // here too so an edited report cannot read as clean) and a PASS verify
    // of every gating check of the step-3 suite (likewise checked one by
    // one), so a SKIPPED check is not clean. The non-gating media report is
    // left out (founder decision on #3022, 2026-10-04). Section 13a lists
    // the budget as its own criterion, so it is reported apart.
    const reasons: string[] = [];
    if (load.result !== "PASS") reasons.push("load FAIL");
    if (counts.FAIL > 0) {
      reasons.push(
        `${counts.FAIL} constraint step${counts.FAIL === 1 ? "" : "s"} FAIL`,
      );
    }
    if (
      verify.result !== "PASS" ||
      gating.some((check) => check.result === "FAIL")
    ) {
      reasons.push("verify FAIL");
    }
    const skipped = gating
      .filter((check) => check.result === "SKIPPED")
      .map((check) => cell(String(check.id)));
    if (skipped.length > 0) {
      reasons.push(
        `${skipped.length} verify check${skipped.length === 1 ? "" : "s"} SKIPPED: ${skipped.join(", ")}`,
      );
    }
    push(
      reasons.length === 0
        ? "- Clean rehearsal: **yes**"
        : `- Clean rehearsal: **no** (${reasons.join("; ")})`,
    );
  }
  for (const check of nonGating) {
    const failures =
      check.failures > 0
        ? `${check.failures} failure${check.failures === 1 ? "" : "s"}; `
        : "";
    push(
      `- Non-gating ${code(String(check.id))}: **${cell(String(check.result))}** (${failures}not part of the clean decision)`,
    );
  }
  push(`- Budget: **${budget.result}**${synthetic ? " (not evidence)" : ""}`);
  return `${lines.join("\n")}\n`;
}
