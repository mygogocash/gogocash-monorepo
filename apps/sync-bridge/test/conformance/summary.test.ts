// The §14.2-B run evidence (#3018): the results reporter the conformance
// tiers run under, and the per-case step summary built from its files. Both
// must stay value-free: file, test name and outcome in, case ids, counts,
// the commit and the image pins out.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import type { TestEvent } from "node:test/reporters";

import caseReporter, { type ResultRecord } from "./case-reporter.ts";
import { CASES, type ConformanceCase } from "./cases.ts";
import { PACKAGE_ROOT } from "./list-tests.ts";
import { parseResults, summarize, type RunMeta, type TierResults } from "./summary.ts";

const SUMMARY_CLI = fileURLToPath(new URL("./summary.ts", import.meta.url));

const MONGO = `mongo:8.0.28@sha256:${"5".repeat(63)}1`;
const POSTGRES = `postgres:17.11@sha256:${"d".repeat(63)}1`;
const META: RunMeta = { commit: "a".repeat(39) + "1", mongoImage: MONGO, pgImage: POSTGRES };

const at = (file: string) => `${PACKAGE_ROOT}${file}`;

async function report(events: readonly TestEvent[]): Promise<string[]> {
  async function* source() {
    yield* events;
  }
  const out: string[] = [];
  for await (const chunk of caseReporter(source())) out.push(chunk);
  return out;
}

/** A completed top-level test defined in `defined` (a harness or suite file, or the test file itself). */
function done(type: "test:pass" | "test:fail", defined: string, name: string, extra: Record<string, unknown> = {}): TestEvent {
  return {
    type,
    data: { name, nesting: 0, file: at(defined), line: 9, column: 5, testNumber: 1, details: { duration_ms: 1, type: "test" }, ...extra },
  } as TestEvent;
}

/** node:test's own top-level test for a test file, named by its path from the working directory. */
function fileTest(type: "test:dequeue" | "test:pass" | "test:fail", file: string): TestEvent {
  const name = relative(process.cwd(), at(file));
  const details = { duration_ms: 1, type: "test", error: new Error("synthetic secret value") };
  return { type, data: { name, nesting: 0, file: at(file), line: 1, column: 1, testNumber: 1, details } } as TestEvent;
}

const parsed = (lines: readonly string[]) => lines.map((line) => JSON.parse(line) as ResultRecord);

test("the reporter writes the running file, name and outcome per top-level test, and nothing else", async () => {
  const lines = await report([
    fileTest("test:dequeue", "test/rs0/x.rs0.test.ts"),
    done("test:pass", "test/rs0/harness.ts", "a"),
    done("test:pass", "test/rs0/harness.ts", "b", { skip: "no engine" }),
    done("test:pass", "test/rs0/x.rs0.test.ts", "t", { todo: true }),
    done("test:pass", "test/rs0/harness.ts", "a subtest", { nesting: 1 }),
    done("test:pass", "test/rs0/x.rs0.test.ts", "a suite", { details: { duration_ms: 1, type: "suite" } }),
    { type: "test:stdout", data: { message: "synthetic secret value", file: at("test/rs0/x.rs0.test.ts") } } as TestEvent,
    fileTest("test:pass", "test/rs0/x.rs0.test.ts"),
    fileTest("test:dequeue", "test/pg/y.pg.test.ts"),
    done("test:fail", "test/support/suite.ts", "pg: c", { details: { duration_ms: 1, type: "test", error: new Error("synthetic secret value") } }),
    fileTest("test:dequeue", "test/pg/z.pg.test.ts"),
    fileTest("test:fail", "test/pg/z.pg.test.ts"),
  ]);
  assert.ok(lines.every((line) => line.endsWith("\n")));
  assert.deepEqual(parsed(lines), [
    { file: "test/rs0/x.rs0.test.ts", name: "a", outcome: "pass" },
    { file: "test/rs0/x.rs0.test.ts", name: "b", outcome: "skip" },
    { file: "test/rs0/x.rs0.test.ts", name: "t", outcome: "todo" },
    { file: "test/pg/y.pg.test.ts", name: "pg: c", outcome: "fail" },
    // A file that failed on its own (it did not load) is kept under its path.
    { file: "test/pg/z.pg.test.ts", name: relative(process.cwd(), at("test/pg/z.pg.test.ts")), outcome: "fail" },
  ]);
  assert.doesNotMatch(lines.join(""), /secret|no engine/, "no error, skip reason or output reaches the file");
});

test("the reporter takes the running file from entryFile when node:test reports one", async () => {
  const lines = await report([
    fileTest("test:dequeue", "test/rs0/x.rs0.test.ts"),
    done("test:pass", "test/rs0/harness.ts", "a", { entryFile: at("test/e2e/w.e2e.test.ts") }),
    done("test:pass", "test/rs0/harness.ts", "b"),
  ]);
  assert.deepEqual(parsed(lines), [
    { file: "test/e2e/w.e2e.test.ts", name: "a", outcome: "pass" },
    { file: "test/rs0/x.rs0.test.ts", name: "b", outcome: "pass" },
  ]);
});

test("results parse line by line; a malformed line is counted, never guessed", () => {
  const text = [
    JSON.stringify({ file: "test/rs0/x.rs0.test.ts", name: "a", outcome: "pass" }),
    "",
    "not json",
    JSON.stringify({ file: "test/rs0/x.rs0.test.ts", name: "b", outcome: "maybe" }),
    JSON.stringify({ file: "test/rs0/x.rs0.test.ts", name: "c", outcome: "skip", extra: "value" }),
    "",
  ].join("\n");
  const { records, malformed } = parseResults(text);
  assert.deepEqual(records, [{ file: "test/rs0/x.rs0.test.ts", name: "a", outcome: "pass" }]);
  assert.equal(malformed, 3);
});

const T = (n: number) => ({ file: "test/rs0/x.rs0.test.ts", name: `synthetic test name ${n}` });
const MINI: readonly ConformanceCase[] = [
  { id: "capture-apply.all-pass", group: "capture-apply", plan: "p1", status: "covered", tests: [T(1), T(2)] },
  { id: "capture-apply.one-skip", group: "capture-apply", plan: "p2", status: "covered", tests: [T(1), T(3)] },
  { id: "capture-apply.one-fail", group: "capture-apply", plan: "p3", status: "covered", tests: [T(1), T(4)] },
  { id: "capture-apply.not-run", group: "capture-apply", plan: "p4", status: "covered", tests: [T(1), T(5)] },
  { id: "capture-apply.all-skipped", group: "capture-apply", plan: "p5", status: "covered", tests: [T(3)] },
  { id: "reverse.later", group: "reverse", plan: "p6", status: "pending", reason: "Not built (synthetic reason)." },
  { id: "ops.never", group: "ops", plan: "p7", status: "n/a", reason: "Does not apply (synthetic reason)." },
];
const rec = (n: number, outcome: ResultRecord["outcome"]): ResultRecord => ({ ...T(n), outcome });

function tiers(records: ResultRecord[], missing: readonly string[] = []): TierResults[] {
  return [
    { tier: "rs0", records: missing.includes("rs0") ? null : records, malformed: 0 },
    { tier: "pg", records: missing.includes("pg") ? null : [{ file: "test/pg/y.pg.test.ts", name: "unregistered", outcome: "pass" }], malformed: 0 },
    { tier: "e2e", records: missing.includes("e2e") ? null : [], malformed: 0 },
  ];
}

const row = (markdown: string, id: string) => markdown.split("\n").find((line) => line.startsWith(`| \`${id}\` |`)) ?? "";
const cells = (line: string) => line.split("|").slice(1, -1).map((cell) => cell.trim());

test("each covered case is PASS, FAIL, NOT RUN or SKIPPED from its tests' outcomes; pending and n/a carry their reason", () => {
  const { markdown, ok } = summarize(MINI, tiers([rec(1, "pass"), rec(2, "pass"), rec(3, "skip"), rec(4, "fail")]), META);
  assert.equal(ok, false);
  // Case | Status | Tests | PASS | SKIPPED | FAIL | NOT RUN | Verdict
  assert.deepEqual(cells(row(markdown, "capture-apply.all-pass")), ["`capture-apply.all-pass`", "covered", "2", "2", "0", "0", "0", "PASS"]);
  // One registered test skipped is enough: a case is PASS only when every test passed.
  assert.deepEqual(cells(row(markdown, "capture-apply.one-skip")), ["`capture-apply.one-skip`", "covered", "2", "1", "1", "0", "0", "SKIPPED"]);
  assert.deepEqual(cells(row(markdown, "capture-apply.one-fail")), ["`capture-apply.one-fail`", "covered", "2", "1", "0", "1", "0", "FAIL"]);
  assert.deepEqual(cells(row(markdown, "capture-apply.not-run")), ["`capture-apply.not-run`", "covered", "2", "1", "0", "0", "1", "NOT RUN"]);
  assert.deepEqual(cells(row(markdown, "capture-apply.all-skipped")), ["`capture-apply.all-skipped`", "covered", "1", "0", "1", "0", "0", "SKIPPED"]);
  assert.deepEqual(cells(row(markdown, "reverse.later")), ["`reverse.later`", "pending", "0", "", "", "", "", "PENDING"]);
  assert.deepEqual(cells(row(markdown, "ops.never")), ["`ops.never`", "n/a", "0", "", "", "", "", "N/A"]);
  assert.match(markdown, /`reverse\.later`: Not built \(synthetic reason\)\./);
  assert.match(markdown, /`ops\.never`: Does not apply \(synthetic reason\)\./);
  assert.match(markdown, /\| Verdict \| \*\*FAIL\*\* \|/);
  // Unique registered tests: 5, of which 1 not run.
  assert.match(
    markdown,
    /^cases=7 covered=5 covered_pass=1 pending=1 n\/a=1 tests=5 tests_pass=2 tests_skipped=1 tests_failed=1 tests_not_run=1$/m,
  );
  assert.match(markdown, /Tests in this run that no case names: 1 of 5\./);
  assert.doesNotMatch(markdown, /synthetic test name|unregistered/, "test names stay out of the summary");
});

test("a covered case with one registered test skipped or todo is not PASS, so the run fails closed", () => {
  const one = MINI.filter((c) => c.id === "capture-apply.all-pass");
  for (const outcome of ["skip", "todo"] as const) {
    const { markdown, ok } = summarize(one, tiers([rec(1, "pass"), rec(2, outcome)]), META);
    assert.equal(ok, false, `a ${outcome} test fails the run`);
    assert.deepEqual(cells(row(markdown, "capture-apply.all-pass")), ["`capture-apply.all-pass`", "covered", "2", "1", "1", "0", "0", "SKIPPED"]);
    assert.match(markdown, /\| Verdict \| \*\*FAIL\*\* \|/);
    assert.match(markdown, /^cases=1 covered=1 covered_pass=0 /m);
  }
});

test("the verdict is PASS only when every covered case passes and every tier wrote its file", () => {
  const covered = MINI.filter((c) => c.id === "capture-apply.all-pass" || c.status !== "covered");
  const good = summarize(covered, tiers([rec(1, "pass"), rec(2, "pass")]), META);
  assert.equal(good.ok, true);
  assert.match(good.markdown, /\| Verdict \| \*\*PASS\*\* \|/);
  assert.match(good.markdown, /^\| rs0 \| present \| 2 \| 2 \| 0 \| 0 \|$/m);
  // A green run with a pending case is not a complete §14.2-B: the ledger
  // result stays short of PASS until no case is pending (n/a cases count).
  assert.match(good.markdown, /\| Ledger result \| \*\*not PASS\*\*: 1 case pending \|/);
  const complete = summarize(covered.filter((c) => c.status !== "pending"), tiers([rec(1, "pass"), rec(2, "pass")]), META);
  assert.match(complete.markdown, /\| Ledger result \| \*\*PASS\*\* \|/);
  const failed = summarize(MINI.filter((c) => c.status === "covered"), tiers([rec(1, "pass"), rec(4, "fail")]), META);
  assert.match(failed.markdown, /\| Ledger result \| \*\*not PASS\*\*: the verdict is FAIL \|/);

  const missing = summarize(covered, tiers([rec(1, "pass"), rec(2, "pass")], ["e2e"]), META);
  assert.equal(missing.ok, false);
  assert.match(missing.markdown, /^\| e2e \| missing \| 0 \| 0 \| 0 \| 0 \|$/m);

  const malformed = tiers([rec(1, "pass"), rec(2, "pass")]);
  malformed[1] = { ...malformed[1]!, malformed: 1 };
  assert.equal(summarize(covered, malformed, META).ok, false);
});

test("the run fields print only a commit sha, an image pin and a run id; anything else is refused", () => {
  const { markdown } = summarize(MINI, tiers([]), {
    commit: "postgres://user:synthetic-password@db.example.invalid/x",
    prHead: "b".repeat(40),
    runId: "12345-1",
    mongoImage: "mongo:latest",
    pgImage: POSTGRES,
  });
  const unread = summarize(MINI, tiers([]), { ...META, pgImage: "unknown" }).markdown;
  assert.match(unread, /\| Postgres image \| unknown \|/, "a container that never started");
  assert.doesNotMatch(markdown, /synthetic-password|example\.invalid|mongo:latest/);
  assert.match(markdown, /\| Commit tested \| unrecognized \|/);
  assert.match(markdown, new RegExp(`\\| PR head \\| \`${"b".repeat(40)}\` \\|`));
  assert.match(markdown, /\| Run \| `12345-1` \|/);
  assert.match(markdown, /\| mongod image \| unrecognized \|/);
  assert.match(markdown, new RegExp(`\\| Postgres image \\| \`${POSTGRES}\` \\|`));
});

test("with every registered test passing, the real registry is PASS and counts every case", () => {
  const records = CASES.flatMap((c) => c.tests ?? []).map((t) => ({ ...t, outcome: "pass" as const }));
  const byTier = (prefix: string) => records.filter((r) => r.file.startsWith(prefix));
  const { markdown, ok } = summarize(
    CASES,
    [
      { tier: "rs0", records: byTier("test/rs0/"), malformed: 0 },
      { tier: "pg", records: byTier("test/pg/"), malformed: 0 },
      { tier: "e2e", records: byTier("test/e2e/"), malformed: 0 },
    ],
    META,
  );
  assert.equal(ok, true);
  const pending = CASES.filter((c) => c.status === "pending").length;
  assert.match(markdown, pending === 0 ? /\| Ledger result \| \*\*PASS\*\* \|/ : new RegExp(`\\| Ledger result \\| \\*\\*not PASS\\*\\*: ${pending} cases pending \\|`));
  const covered = CASES.filter((c) => c.status === "covered").length;
  assert.match(markdown, new RegExp(`^cases=${CASES.length} covered=${covered} covered_pass=${covered} `, "m"));
  for (const c of CASES) assert.ok(row(markdown, c.id) !== "", `${c.id} has a row`);
});

test("the CLI writes the summary, and exits 0 on PASS, 1 otherwise and 2 on a bad invocation", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-summary-"));
  try {
    const records = CASES.flatMap((c) => c.tests ?? []).map((t) => ({ ...t, outcome: "pass" }));
    const write = (tier: string, prefix: string) => {
      const path = join(dir, `${tier}.jsonl`);
      writeFileSync(path, records.filter((r) => r.file.startsWith(prefix)).map((r) => `${JSON.stringify(r)}\n`).join(""));
      return `${tier}=${path}`;
    };
    const args = [
      "--commit", META.commit, "--mongo-image", MONGO, "--pg-image", POSTGRES,
      "--results", write("rs0", "test/rs0/"), "--results", write("pg", "test/pg/"), "--results", write("e2e", "test/e2e/"),
    ];
    const run = (extra: string[]) => spawnSync(process.execPath, [SUMMARY_CLI, ...extra], { encoding: "utf8", timeout: 60_000 });

    const good = run(args);
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /\| Verdict \| \*\*PASS\*\* \|/);

    const absent = run(args.map((arg) => (arg.startsWith("e2e=") ? `e2e=${join(dir, "absent.jsonl")}` : arg)));
    assert.equal(absent.status, 1);
    assert.match(absent.stdout, /^\| e2e \| missing \|/m);

    const short = run(args.slice(0, -2));
    assert.equal(short.status, 2, "every tier must be named");
    assert.equal(short.stdout, "");
    assert.equal(run([...args, "--results", "unit=/dev/null"]).status, 2, "an unknown tier");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
