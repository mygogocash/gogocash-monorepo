import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { LoadReport } from "../src/load.ts";
import {
  RunbookError,
  renderRehearsalRecord,
  type RehearsalRecord,
} from "../src/runbook.ts";
import { run as runbookCommand } from "../src/runbook-command.ts";
import type { VerifyReport } from "../src/verify.ts";

const MINUTE = 60_000;
const BUDGET_LINE = "T_etl + T_verify ≤ 1/3 of the freeze window";

function loadReport(timings: Partial<LoadReport["timings"]> = {}): LoadReport {
  return {
    version: 1,
    result: "PASS",
    relation: "v1",
    archive: { server_version: "8.0.28", tool_version: "100.17.0", namespaces: 3 },
    t0: null,
    t0_source: "empty-oplog",
    namespaces: [
      {
        ns: "gogocash.users",
        kind: "contract",
        disposition: "keep",
        archive_documents: 4,
        rows: { "identity.users": 4, "identity.mycashback_link_owner": 3 },
      },
      {
        ns: "gogocash.census_edges",
        kind: "raw-only",
        disposition: null,
        archive_documents: 2,
        rows: { "raw__gogocash.census_edges": 2 },
      },
      {
        ns: "admin.system.version",
        kind: "system",
        disposition: null,
        archive_documents: 1,
        rows: {},
      },
    ],
    constraints: [
      { kind: "index", name: "idx_users_email", table: "identity.users", result: "PASS", sqlstate: null, reason: null },
      { kind: "unique", name: "uniq_user_referral_code", table: "identity.users", result: "PASS", sqlstate: null, reason: null },
      { kind: "unique", name: "uniq_still_deferred", table: "identity.users", result: "SKIPPED", sqlstate: null, reason: "[unique-not-live]" },
      { kind: "write-rules", name: "write_rules", table: null, result: "SKIPPED", sqlstate: null, reason: "tables absent" },
    ],
    deferred_to_flip: { required: 12, enum: 3, ref: 2 },
    failure: null,
    timings: {
      t_etl_ms: 6 * MINUTE,
      read_transform_ms: 2 * MINUTE,
      copy_ms: 3 * MINUTE,
      post_load_ms: MINUTE,
      ...timings,
    },
  } as unknown as LoadReport;
}

function verifyReport(t_verify_ms: unknown = 4 * MINUTE): VerifyReport {
  return {
    version: 1,
    relation: "v1",
    result: "PASS",
    documents: 6,
    checked: 6,
    checks: [
      { id: "I1", result: "PASS", reason: null, failures: 0, sample: [] },
      { id: "I2", result: "PASS", reason: null, failures: 0, sample: [] },
      { id: "I3", result: "PASS", reason: null, failures: 0, sample: [] },
      { id: "I6", result: "PASS", reason: null, failures: 0, sample: [] },
      { id: "I7", result: "PASS", reason: null, failures: 0, sample: [] },
      { id: "orphans", result: "PASS", reason: null, failures: 0, sample: [] },
      { id: "anomalies", result: "PASS", reason: null, failures: 0, sample: [] },
      { id: "frozen-counts", result: "PASS", reason: null, failures: 0, sample: [] },
      { id: "media", result: "PASS", reason: null, failures: 0, gating: false, sample: [] },
    ],
    timings: { t_verify_ms },
  } as unknown as VerifyReport;
}

function record(overrides: Partial<RehearsalRecord> = {}): RehearsalRecord {
  return {
    rehearsal: 1,
    target_kind: "ephemeral-postgres-17",
    archive_key: "mongo/2026-12-01T000000Z.archive.gz",
    load: loadReport(),
    verify: verifyReport(),
    freeze_window_ms: 30 * MINUTE,
    branch_create_ms: null,
    ...overrides,
  };
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof RunbookError, "a RunbookError");
    return error.code;
  }
  assert.fail("expected a RunbookError");
}

test("the record refuses to render without T_etl", () => {
  const bad: readonly unknown[] = [undefined, null, NaN, Infinity, -1, "360000"];
  for (const value of bad) {
    const load = loadReport({ t_etl_ms: value as number });
    assert.equal(codeOf(() => renderRehearsalRecord(record({ load }))), "timings-missing");
  }
  const noTimings = { ...loadReport(), timings: undefined } as unknown as LoadReport;
  assert.equal(codeOf(() => renderRehearsalRecord(record({ load: noTimings }))), "timings-missing");
});

test("the record refuses to render without T_verify", () => {
  for (const value of [undefined, null, NaN, -Infinity, -5, "1"]) {
    // Set after the helper runs: its default parameter would replace undefined.
    const verify = { ...verifyReport(), timings: { t_verify_ms: value } } as unknown as VerifyReport;
    assert.equal(codeOf(() => renderRehearsalRecord(record({ verify }))), "timings-missing");
  }
  const noTimings = { ...verifyReport(), timings: undefined } as unknown as VerifyReport;
  assert.equal(codeOf(() => renderRehearsalRecord(record({ verify: noTimings }))), "timings-missing");
});

test("a report of another shape is refused as report-invalid", () => {
  const wrongVersion = { ...loadReport(), version: 2 } as unknown as LoadReport;
  assert.equal(codeOf(() => renderRehearsalRecord(record({ load: wrongVersion }))), "report-invalid");
  const wrongRelation = { ...verifyReport(), relation: "v2" } as unknown as VerifyReport;
  assert.equal(codeOf(() => renderRehearsalRecord(record({ verify: wrongRelation }))), "report-invalid");
  assert.equal(
    codeOf(() => renderRehearsalRecord(record({ rehearsal: 4 as unknown as 1 }))),
    "report-invalid",
  );
  assert.equal(
    codeOf(() => renderRehearsalRecord(record({ target_kind: "neon" as unknown as "pglite-synthetic" }))),
    "report-invalid",
  );
  assert.equal(
    codeOf(() => renderRehearsalRecord(record({ freeze_window_ms: 0 }))),
    "report-invalid",
  );
  assert.equal(
    codeOf(() => renderRehearsalRecord(record({ archive_key: "a`b\nc" }))),
    "report-invalid",
  );
  assert.equal(
    codeOf(() => renderRehearsalRecord(record({ branch_create_ms: NaN }))),
    "report-invalid",
  );
});

test("the record carries the timings, the budget line, the results and the constraint counts", () => {
  const text = renderRehearsalRecord(record());
  assert.match(text, /^# D3 rehearsal record: rehearsal 1$/m);
  assert.match(text, /^## Timing record$/m);
  assert.match(text, /\| T_etl \| 360000 ms \(6 min 0\.000 s\) \|/);
  assert.match(text, /\| T_verify \| 240000 ms \(4 min 0\.000 s\) \|/);
  assert.match(text, /\| Budget \(1\/3 of the freeze window\) \| 600000 ms \(10 min 0\.000 s\) \|/);
  assert.ok(text.includes(`- ${BUDGET_LINE}: **PASS** (600000 ms of 600000 ms)`));
  assert.match(text, /\| Branch creation time \(S5\) \| not measured \|/);
  assert.match(text, /\| Load result \| PASS \|/);
  assert.match(text, /\| Verify result \| PASS \|/);
  assert.match(text, /\| Archive key \| `mongo\/2026-12-01T000000Z\.archive\.gz` \|/);
  assert.match(text, /\| Constraint steps PASS \| 2 \|/);
  assert.match(text, /\| Constraint steps FAIL \| 0 \|/);
  assert.match(text, /\| Constraint steps SKIPPED \| 2 \|/);
  assert.match(text, /\| Recipes deferred to the flip \| 17 \|/);
  assert.match(text, /^\| Check \| Result \| Failures \| Gating \| Reason \|$/m);
  assert.match(text, /^\| `I2` \| PASS \| 0 \| yes \|  \|$/m);
  assert.match(text, /^\| `frozen-counts` \| PASS \| 0 \| yes \|  \|$/m);
  assert.match(text, /^\| `media` \| PASS \| 0 \| no \|  \|$/m);
  assert.match(text, /\| `gogocash\.users` \| contract \| keep \| 4 \| `identity\.mycashback_link_owner` 3, `identity\.users` 4 \|/);
  // With frozen counts and the media report in, no check is SKIPPED: clean.
  assert.match(text, /^- Clean rehearsal: \*\*yes\*\*$/m);
  assert.match(text, /^- Non-gating `media`: \*\*PASS\*\* \(not part of the clean decision\)$/m);
  assert.ok(text.endsWith("\n"));
});

test("a non-gating media FAIL is shown and never flips the clean decision; a gating FAIL or SKIPPED check does", () => {
  const withCheck = (id: string, change: Record<string, unknown>): VerifyReport => {
    const full = verifyReport();
    return {
      ...full,
      checks: full.checks.map((check) => (check.id === id ? { ...check, ...change } : check)),
    } as unknown as VerifyReport;
  };
  const mediaFail = renderRehearsalRecord(record({ verify: withCheck("media", { result: "FAIL", failures: 2 }) }));
  assert.match(mediaFail, /^\| `media` \| FAIL \| 2 \| no \|  \|$/m);
  assert.match(mediaFail, /^- Clean rehearsal: \*\*yes\*\*$/m);
  assert.match(mediaFail, /^- Non-gating `media`: \*\*FAIL\*\* \(2 failures; not part of the clean decision\)$/m);

  // A gating check that failed is never clean, even when an edited report
  // says PASS or marks that check gating:false: only media is non-gating.
  const edited = renderRehearsalRecord(record({ verify: withCheck("I2", { result: "FAIL", failures: 1 }) }));
  assert.match(edited, /^- Clean rehearsal: \*\*no\*\* \(verify FAIL\)$/m);
  const relabelled = renderRehearsalRecord(record({ verify: withCheck("I2", { result: "FAIL", failures: 1, gating: false }) }));
  assert.match(relabelled, /^\| `I2` \| FAIL \| 1 \| yes \|  \|$/m);
  assert.match(relabelled, /^- Clean rehearsal: \*\*no\*\* \(verify FAIL\)$/m);
  // A report from before frozen counts and the media report landed: not clean.
  const skipped = { result: "SKIPPED", reason: "follow-up: needs the restored mongod or the D0 census (#3022)" };
  const older = withCheck("frozen-counts", skipped);
  const olderMedia = {
    ...older,
    checks: older.checks.map((check) => (check.id === "media" ? { ...check, ...skipped, gating: undefined } : check)),
  } as unknown as VerifyReport;
  assert.match(
    renderRehearsalRecord(record({ verify: olderMedia })),
    /^- Clean rehearsal: \*\*no\*\* \(2 verify checks SKIPPED: frozen-counts, media\)$/m,
  );
});

test("a rehearsal is clean only when the load, every constraint and every verify check pass", () => {
  const full = verifyReport();
  const allPass = {
    ...full,
    checks: full.checks.map((check) => ({ ...check, result: "PASS", reason: null })),
  } as unknown as VerifyReport;
  const load = loadReport();
  const noSkips = {
    ...load,
    constraints: load.constraints.filter((step) => step.result === "PASS"),
  } as unknown as LoadReport;
  assert.match(
    renderRehearsalRecord(record({ load: noSkips, verify: allPass })),
    /^- Clean rehearsal: \*\*yes\*\*$/m,
  );
  const failedStep = {
    ...noSkips,
    constraints: [{ ...noSkips.constraints[0]!, result: "FAIL", sqlstate: "23505" }],
  } as unknown as LoadReport;
  assert.match(
    renderRehearsalRecord(record({ load: failedStep, verify: allPass })),
    /^- Clean rehearsal: \*\*no\*\* \(1 constraint step FAIL\)$/m,
  );
});

test("one millisecond over the budget fails the budget line, apart from the clean verdict", () => {
  const text = renderRehearsalRecord(record({ verify: verifyReport(4 * MINUTE + 1) }));
  assert.ok(text.includes(`- ${BUDGET_LINE}: **FAIL** (600001 ms of 600000 ms)`));
  // Plan section 13a lists 3 clean rehearsals and the budget as two criteria.
  assert.match(text, /^- Budget: \*\*FAIL\*\*$/m);
  assert.doesNotMatch(text, /Clean rehearsal: .*budget/);
});

test("a custom freeze window and a measured branch creation time are recorded", () => {
  const text = renderRehearsalRecord(
    record({ rehearsal: 3, target_kind: "planetscale-branch", freeze_window_ms: 45 * MINUTE, branch_create_ms: 95_250 }),
  );
  assert.match(text, /\| Freeze window \| 2700000 ms \(45 min 0\.000 s\) \|/);
  assert.match(text, /\| Branch creation time \(S5\) \| 95250 ms \(1 min 35\.250 s\) \|/);
  assert.ok(text.includes(`- ${BUDGET_LINE}: **PASS** (600000 ms of 900000 ms)`));
});

test("a load or verify FAIL is never a clean rehearsal, and the failure is named without values", () => {
  const failed = {
    ...loadReport(),
    result: "FAIL",
    failure: {
      code: "copy-failed",
      ns: "gogocash.users",
      id: "hmac:" + "ab".repeat(32),
      offset: 120,
      path: "",
      table: "identity.mycashback_link_owner",
      sqlstate: "23505",
    },
  } as unknown as LoadReport;
  const text = renderRehearsalRecord(record({ load: failed }));
  assert.match(text, /\| Load result \| FAIL \|/);
  assert.match(text, /copy-failed/);
  assert.match(text, /23505/);
  assert.match(text, /^- Clean rehearsal: \*\*no\*\* \(load FAIL\)$/m);
  const verifyFailed = renderRehearsalRecord(record({ verify: { ...verifyReport(), result: "FAIL" } as unknown as VerifyReport }));
  assert.match(verifyFailed, /^- Clean rehearsal: \*\*no\*\* \(verify FAIL\)$/m);
});

test("PGlite timings are labelled synthetic and never count as budget evidence", () => {
  const text = renderRehearsalRecord(
    record({ rehearsal: "synthetic", target_kind: "pglite-synthetic", archive_key: null }),
  );
  assert.match(text, /^# D3 rehearsal record: synthetic$/m);
  assert.match(text, /\| Archive key \| none \(synthetic\) \|/);
  // A real rehearsal without a key is not labelled synthetic.
  assert.match(
    renderRehearsalRecord(record({ archive_key: null })),
    /\| Archive key \| not recorded \|/,
  );
  assert.match(text, /\| Budget evidence \| no: pglite-synthetic timings are not evidence for the budget \|/);
  assert.match(text, /^- Clean rehearsal: \*\*not applicable\*\* \(synthetic run\)$/m);
});

test("the output is byte-stable for the same record", () => {
  const a = renderRehearsalRecord(record());
  const b = renderRehearsalRecord(structuredClone(record()));
  assert.equal(a, b);
  assert.equal(
    Buffer.from(a).toString("base64"),
    Buffer.from(renderRehearsalRecord(record())).toString("base64"),
  );
});

test("a table cell cannot break the markdown table", () => {
  const load = loadReport();
  const odd = {
    ...load,
    namespaces: [{ ...load.namespaces[0]!, ns: "gogocash.a|b" }],
  } as unknown as LoadReport;
  const text = renderRehearsalRecord(record({ load: odd }));
  assert.match(text, /`gogocash\.a\\\|b`/);
});

// ---------------------------------------------------------------- the CLI

function cli(argv: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  return runbookCommand(argv, { out: (line) => out.push(line), err: (line) => err.push(line) }).then(
    (code) => ({ code, out: out.join("\n"), err: err.join("\n") }),
  );
}

function reportFiles(load: unknown = loadReport(), verify: unknown = verifyReport()) {
  const dir = mkdtempSync(join(tmpdir(), "runbook-cli-"));
  writeFileSync(join(dir, "load-report.json"), JSON.stringify(load));
  writeFileSync(join(dir, "verify-report.json"), JSON.stringify(verify));
  return {
    dir,
    args: (...more: string[]) => [
      "--load-report", join(dir, "load-report.json"),
      "--verify-report", join(dir, "verify-report.json"),
      ...more,
    ],
  };
}

test("runbook writes the record to a new file, mode 600, and prints the budget line", async () => {
  const { dir, args } = reportFiles();
  try {
    const target = join(dir, "out", "rehearsal-record.md");
    const result = await cli(args("--rehearsal", "2", "--target-kind", "ephemeral-postgres-17", "--archive-key", "mongo/railway-2026-12-01T000000Z.archive.gz", "--out", target));
    assert.equal(result.code, 0, result.err);
    const text = readFileSync(target, "utf8");
    assert.match(text, /^# D3 rehearsal record: rehearsal 2$/m);
    assert.match(text, /\| Freeze window \| 1800000 ms \(30 min 0\.000 s\) \|/);
    assert.equal(statSync(target).mode & 0o777, 0o600);
    assert.match(result.out, /T_etl \+ T_verify ≤ 1\/3 of the freeze window: PASS/);
    // Never over an existing file.
    const again = await cli(args("--rehearsal", "2", "--target-kind", "ephemeral-postgres-17", "--out", target));
    assert.equal(again.code, 2);
    assert.equal(readFileSync(target, "utf8"), text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runbook takes the freeze window in minutes and the S5 branch time", async () => {
  const { dir, args } = reportFiles();
  try {
    const target = join(dir, "record.md");
    const result = await cli(args("--rehearsal", "3", "--target-kind", "planetscale-branch", "--freeze-window-minutes", "45", "--branch-create-ms", "95250", "--out", target));
    assert.equal(result.code, 0, result.err);
    const text = readFileSync(target, "utf8");
    assert.match(text, /\| Freeze window \| 2700000 ms/);
    assert.match(text, /\| Branch creation time \(S5\) \| 95250 ms/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runbook refuses bad arguments with exit 2 and missing timings with exit 1", async () => {
  const noTimings = { ...verifyReport(), timings: {} };
  const { dir, args } = reportFiles(loadReport(), noTimings);
  try {
    const out = join(dir, "r.md");
    const usage: readonly string[][] = [
      args("--target-kind", "ephemeral-postgres-17", "--out", out),
      args("--rehearsal", "4", "--target-kind", "ephemeral-postgres-17", "--out", out),
      args("--rehearsal", "1", "--target-kind", "neon", "--out", out),
      args("--rehearsal", "1", "--target-kind", "ephemeral-postgres-17", "--freeze-window-minutes", "0", "--out", out),
      args("--rehearsal", "1", "--target-kind", "ephemeral-postgres-17", "--branch-create-ms", "-1", "--out", out),
      args("--rehearsal", "1", "--target-kind", "ephemeral-postgres-17"),
      args("--rehearsal", "1", "--target-kind", "ephemeral-postgres-17", "--out", out, "--surprise"),
      ["--rehearsal", "1", "--target-kind", "ephemeral-postgres-17", "--out", out],
    ];
    for (const argv of usage) {
      assert.equal((await cli(argv)).code, 2, argv.join(" "));
    }
    const missing = await cli(args("--rehearsal", "1", "--target-kind", "ephemeral-postgres-17", "--out", out));
    assert.equal(missing.code, 1);
    assert.match(missing.err, /timings-missing/);
    assert.throws(() => statSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runbook refuses an --out inside the repository", async () => {
  const { dir, args } = reportFiles();
  try {
    const inside = join(import.meta.dirname, "..", "rehearsal-record.md");
    const result = await cli(args("--rehearsal", "1", "--target-kind", "ephemeral-postgres-17", "--out", inside));
    assert.equal(result.code, 2);
    assert.throws(() => statSync(inside));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
