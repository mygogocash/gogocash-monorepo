// The §14.2-B step summary (#3018): the conformance tiers' results files
// (./case-reporter.ts) against the case registry (./cases.ts), as the
// value-free markdown the founder copies into the d4-conformance-14-2-b
// ledger entry (docs/migration/d4-production-runbook.md section 11).
//
//   node apps/sync-bridge/test/conformance/summary.ts --commit <sha> \
//     [--pr-head <sha>] [--run-id <id>] --mongo-image <ref> --pg-image <ref> \
//     --results rs0=<file> --results pg=<file> --results e2e=<file>
//
// Out: the commit, the image pins, one row per tier and one per case (ids,
// statuses and counts), the pending and n/a reasons, the ledger result
// (PASS only when the verdict is PASS and no case is pending) and a ledger
// line of counts. Test names stay out, and a run field that is not a commit
// sha, a digest-pinned image or a run id prints as "unrecognized" ("unknown"
// when the workflow could not read it, e.g. a container that never started).
//
// A covered case is PASS only when every registered test ran and passed;
// FAIL when one failed; NOT RUN when one has no result; SKIPPED when one
// skipped or is todo. Exit 0 only when every tier wrote a well-formed file and
// every covered case is PASS, 1 otherwise (after writing the summary), and 2
// on a bad invocation.

import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import type { Outcome, ResultRecord } from "./case-reporter.ts";
import { CASES, type ConformanceCase } from "./cases.ts";
import { TIERS, type TestId, type Tier } from "./list-tests.ts";

export interface RunMeta {
  readonly commit: string;
  readonly prHead?: string;
  readonly runId?: string;
  readonly mongoImage: string;
  readonly pgImage: string;
}

export interface TierResults {
  readonly tier: Tier;
  /** null: the tier wrote no results file. */
  readonly records: readonly ResultRecord[] | null;
  readonly malformed: number;
}

export interface Summary {
  readonly markdown: string;
  readonly ok: boolean;
}

type Verdict = "PASS" | "FAIL" | "NOT RUN" | "SKIPPED";

const OUTCOMES: ReadonlySet<string> = new Set<Outcome>(["pass", "fail", "skip", "todo"]);
const SHA = /^[0-9a-f]{40}$/;
const RUN_ID = /^[A-Za-z0-9._-]{1,128}$/;
// A digest-pinned reference, with or without its tag.
const MONGO_IMAGE = /^mongo(?::[0-9A-Za-z._-]+)?@sha256:[0-9a-f]{64}$/;
const PG_IMAGE = /^postgres(?::[0-9A-Za-z._-]+)?@sha256:[0-9a-f]{64}$/;

/** One record per line; a line that is not exactly {file, name, outcome} is counted, not used. */
export function parseResults(text: string): { records: ResultRecord[]; malformed: number } {
  const records: ResultRecord[] = [];
  let malformed = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      malformed += 1;
      continue;
    }
    const record = value as Record<string, unknown>;
    const wellFormed =
      typeof value === "object" &&
      value !== null &&
      Object.keys(record).sort().join(",") === "file,name,outcome" &&
      typeof record.file === "string" &&
      typeof record.name === "string" &&
      typeof record.outcome === "string" &&
      OUTCOMES.has(record.outcome);
    if (wellFormed) records.push({ file: record.file as string, name: record.name as string, outcome: record.outcome as Outcome });
    else malformed += 1;
  }
  return { records, malformed };
}

const idOf = (test: TestId) => `${test.file}\u0000${test.name}`;
const safe = (value: string | undefined, pattern: RegExp) => {
  if (value === undefined || value === "") return "none";
  if (value === "unknown") return "unknown";
  return pattern.test(value) ? `\`${value}\`` : "unrecognized";
};

interface Counts {
  pass: number;
  skipped: number;
  failed: number;
  notRun: number;
}

function countOf(outcomes: readonly Outcome[] | undefined, counts: Counts): void {
  if (outcomes === undefined || outcomes.length === 0) counts.notRun += 1;
  else if (outcomes.includes("fail")) counts.failed += 1;
  else if (outcomes.includes("pass")) counts.pass += 1;
  else counts.skipped += 1;
}

/** Fail closed: one skipped or todo test keeps a case short of PASS. */
function verdictOf(counts: Counts): Verdict {
  if (counts.failed > 0) return "FAIL";
  if (counts.notRun > 0) return "NOT RUN";
  if (counts.skipped > 0) return "SKIPPED";
  return counts.pass > 0 ? "PASS" : "SKIPPED";
}

export function summarize(cases: readonly ConformanceCase[], tiers: readonly TierResults[], meta: RunMeta): Summary {
  const outcomes = new Map<string, Outcome[]>();
  for (const { records } of tiers) {
    for (const record of records ?? []) {
      const list = outcomes.get(idOf(record)) ?? [];
      list.push(record.outcome);
      outcomes.set(idOf(record), list);
    }
  }

  const caseRows: string[] = [];
  const reasons: string[] = [];
  const registered = new Map<string, TestId>();
  let coveredPass = 0;
  let coveredOk = true;
  for (const c of cases) {
    const tests = c.tests ?? [];
    if (c.status !== "covered") {
      caseRows.push(`| \`${c.id}\` | ${c.status} | 0 |  |  |  |  | ${c.status === "pending" ? "PENDING" : "N/A"} |`);
      reasons.push(`- \`${c.id}\`: ${c.reason ?? ""}`);
      continue;
    }
    const counts: Counts = { pass: 0, skipped: 0, failed: 0, notRun: 0 };
    for (const test of tests) {
      registered.set(idOf(test), test);
      countOf(outcomes.get(idOf(test)), counts);
    }
    const verdict = verdictOf(counts);
    if (verdict === "PASS") coveredPass += 1;
    else coveredOk = false;
    caseRows.push(
      `| \`${c.id}\` | covered | ${tests.length} | ${counts.pass} | ${counts.skipped} | ${counts.failed} | ${counts.notRun} | ${verdict} |`,
    );
  }

  const totals: Counts = { pass: 0, skipped: 0, failed: 0, notRun: 0 };
  for (const key of registered.keys()) countOf(outcomes.get(key), totals);

  let tiersOk = true;
  let ran = 0;
  let unregistered = 0;
  const tierRows = TIERS.map((tier) => {
    const result = tiers.find((t) => t.tier === tier);
    const records = result?.records ?? null;
    if (records === null || (result?.malformed ?? 0) > 0) tiersOk = false;
    const list = records ?? [];
    ran += list.length;
    unregistered += list.filter((r) => !registered.has(idOf(r))).length;
    const by = (outcome: Outcome) => list.filter((r) => r.outcome === outcome).length;
    const state = records === null ? "missing" : (result?.malformed ?? 0) > 0 ? `${result!.malformed} malformed lines` : "present";
    return `| ${tier} | ${state} | ${list.length} | ${by("pass")} | ${by("skip") + by("todo")} | ${by("fail")} |`;
  });

  const ok = tiersOk && coveredOk;
  const covered = cases.filter((c) => c.status === "covered").length;
  const pending = cases.filter((c) => c.status === "pending").length;
  const na = cases.filter((c) => c.status === "n/a").length;
  // The ledger's result: a green run is a complete §14.2-B only when no case
  // is pending; an n/a case has its reason and counts as answered.
  const ledgerResult = !ok
    ? "**not PASS**: the verdict is FAIL"
    : pending > 0
      ? `**not PASS**: ${pending} ${pending === 1 ? "case" : "cases"} pending`
      : "**PASS**";
  const ledger =
    `cases=${cases.length} covered=${covered} covered_pass=${coveredPass} pending=${pending} n/a=${na} ` +
    `tests=${registered.size} tests_pass=${totals.pass} tests_skipped=${totals.skipped} tests_failed=${totals.failed} tests_not_run=${totals.notRun}`;

  const markdown = [
    "## Plan §14.2-B conformance (sync-bridge, #3018)",
    "",
    "| Field | Value |",
    "| --- | --- |",
    `| Commit tested | ${safe(meta.commit, SHA)} |`,
    `| PR head | ${safe(meta.prHead, SHA)} |`,
    `| Run | ${safe(meta.runId, RUN_ID)} |`,
    `| mongod image | ${safe(meta.mongoImage, MONGO_IMAGE)} |`,
    `| Postgres image | ${safe(meta.pgImage, PG_IMAGE)} |`,
    `| Verdict | **${ok ? "PASS" : "FAIL"}** |`,
    `| Ledger result | ${ledgerResult} |`,
    "",
    "For the `d4-conformance-14-2-b` ledger entry: `run_id` is this run's id, `result` the ledger result above (PASS only when the verdict is PASS and no case is pending), and `post_counts`:",
    "",
    "```text",
    ledger,
    "```",
    "",
    "### Tiers",
    "",
    "| Tier | Results | Tests | PASS | SKIPPED | FAIL |",
    "| --- | --- | --- | --- | --- | --- |",
    ...tierRows,
    "",
    "### Cases",
    "",
    "| Case | Status | Tests | PASS | SKIPPED | FAIL | NOT RUN | Verdict |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...caseRows,
    "",
    `Tests in this run that no case names: ${unregistered} of ${ran}.`,
    "",
    "<details><summary>Pending and n/a reasons</summary>",
    "",
    ...reasons,
    "",
    "</details>",
    "",
  ].join("\n");
  return { markdown, ok };
}

// --------------------------------------------------------------------- CLI

function main(argv: readonly string[]): number {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        commit: { type: "string" },
        "pr-head": { type: "string" },
        "run-id": { type: "string" },
        "mongo-image": { type: "string" },
        "pg-image": { type: "string" },
        results: { type: "string", multiple: true },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    process.stderr.write("summary: unknown or malformed option\n");
    return 2;
  }
  const files = new Map<string, string>();
  for (const entry of values.results ?? []) {
    const [tier, ...rest] = entry.split("=");
    if (!(TIERS as readonly string[]).includes(tier ?? "") || rest.length === 0 || files.has(tier!)) {
      process.stderr.write("summary: --results takes rs0=<file>, pg=<file> and e2e=<file>, once each\n");
      return 2;
    }
    files.set(tier!, rest.join("="));
  }
  if (files.size !== TIERS.length || values.commit === undefined || values["mongo-image"] === undefined || values["pg-image"] === undefined) {
    process.stderr.write("summary: --commit, --mongo-image, --pg-image and one --results per tier are required\n");
    return 2;
  }
  const tiers = TIERS.map((tier): TierResults => {
    const path = files.get(tier)!;
    if (!existsSync(path)) return { tier, records: null, malformed: 0 };
    return { tier, ...parseResults(readFileSync(path, "utf8")) };
  });
  const { markdown, ok } = summarize(CASES, tiers, {
    commit: values.commit,
    prHead: values["pr-head"],
    runId: values["run-id"],
    mongoImage: values["mongo-image"],
    pgImage: values["pg-image"],
  });
  process.stdout.write(markdown);
  return ok ? 0 : 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
