// The D4-P workload's tracker evidence (#3014): a PASS run's observed counts
// as the d4-coverage/v1 file (environment preview, source workload) that
// d4-exit-status.mjs reads, and a pin that the workload drives exactly the
// collections the tracker's coverage criterion expects. Both derive from the
// committed code contracts, by different rules: the workload from contracts
// with code_refs (workload-plan.mjs), the tracker from every contract. Today
// they agree; the pin fails the day they do not.
//
// Nothing here needs Mongo.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import {
  COVERAGE_OPS,
  EVIDENCE_SCHEMAS,
  evaluateD4Exit,
  main as trackerMain,
  parseEvidenceFile,
  readEvidence,
} from "../d4-exit-status.mjs";
import { writeWorkloadEvidence } from "../d4p-workload.mjs";
import {
  CoverageReportError,
  EVIDENCE_FILE,
  EVIDENCE_SCHEMA,
  coverageReport,
  tallyEvents,
  workloadEvidence,
} from "../lib/workload-coverage.mjs";
import { WORKLOAD_OPS, buildWorkloadPlan, workloadTargets } from "../lib/workload-plan.mjs";
import { loadCodeContracts } from "../lib/writer-map.mjs";

const RUN = { runId: "local-test.1", serverVersion: "8.0.28", target: "existing-replica-set" };
const NOW = Date.parse("2026-10-04T00:00:00Z");

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** One { coll, op } event per expected count of every plan cell, so the report PASSes. */
function fullEvents(plan) {
  return plan.cells.flatMap(({ collection, op, expected }) =>
    Array.from({ length: expected }, () => ({ coll: collection, op })),
  );
}

function passingReport(contracts, perOp = 1) {
  const plan = buildWorkloadPlan(contracts, { perOp });
  return coverageReport(plan, tallyEvents(fullEvents(plan)), RUN);
}

const contract = (collection, refs = true) => ({
  namespace: { db: "test", collection },
  code_refs: refs ? [{ file: "apps/api/src/example.ts", symbol: "Example" }] : [],
});

// (1) The file is the tracker's schema.

test("the evidence constants are the tracker's coverage schema and ops, under a fixed printable name", () => {
  assert.equal(EVIDENCE_SCHEMA, EVIDENCE_SCHEMAS.coverage);
  assert.deepEqual([...WORKLOAD_OPS], [...COVERAGE_OPS]);
  assert.equal(EVIDENCE_FILE, "coverage-workload-preview.json");
});

test("a PASS report becomes one row per planned collection with its four op counts, preview and workload", () => {
  const contracts = [contract("orders"), contract("Brands"), contract("users"), contract("zz_no_refs", false)];
  const evidence = workloadEvidence(passingReport(contracts, 3));
  assert.deepEqual(evidence, {
    schema: "d4-coverage/v1",
    environment: "preview",
    source: "workload",
    collections: [
      // Code-unit order, as the plan's; the contract without code_refs is not driven, so it has no row.
      { collection: "Brands", insert: 3, update: 3, replace: 3, delete: 3 },
      { collection: "orders", insert: 3, update: 3, replace: 3, delete: 3 },
      { collection: "users", insert: 3, update: 3, replace: 3, delete: 3 },
    ],
  });
  const parsed = parseEvidenceFile(JSON.stringify(evidence), EVIDENCE_FILE);
  assert.equal(parsed.kind, "coverage");
  assert.deepEqual(parsed.record, evidence);
});

test("the observed counts are copied, not the expected ones", () => {
  const plan = buildWorkloadPlan([contract("users")], { perOp: 1 });
  const events = [...fullEvents(plan), { coll: "users", op: "update" }, { coll: "users", op: "update" }];
  const report = coverageReport(plan, tallyEvents(events), RUN);
  assert.equal(report.status, "PASS");
  assert.deepEqual(workloadEvidence(report).collections, [{ collection: "users", insert: 1, update: 3, replace: 1, delete: 1 }]);
});

test("a FAIL report yields no evidence: a missing cell or an unexpected event never counts toward the tracker", () => {
  const contracts = [contract("users"), contract("zz_no_refs", false)];
  const plan = buildWorkloadPlan(contracts);
  const missing = coverageReport(plan, tallyEvents(fullEvents(plan).slice(1)), RUN);
  const unexpected = coverageReport(plan, tallyEvents([...fullEvents(plan), { coll: "zz_no_refs", op: "insert" }]), RUN);
  for (const report of [missing, unexpected]) {
    assert.equal(report.status, "FAIL");
    assert.throws(() => workloadEvidence(report), (error) => {
      assert.ok(error instanceof CoverageReportError);
      assert.equal(error.message, "report.status: refused (rule not-pass)");
      return true;
    });
  }
});

// (2) The file on disk.

test("writeWorkloadEvidence writes the fixed name with mode 0600, and the tracker reads it as coverage", (t) => {
  const dir = tempDir(t, "d4p-evidence-");
  const report = passingReport([contract("users"), contract("orders")]);
  const path = writeWorkloadEvidence(dir, report);
  assert.equal(path, join(dir, EVIDENCE_FILE));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), workloadEvidence(report));

  const evidence = readEvidence({ dir });
  assert.deepEqual(evidence.ignored, []);
  assert.deepEqual(evidence.coverage, [{ file: EVIDENCE_FILE, record: workloadEvidence(report) }]);
});

test("writeWorkloadEvidence never overwrites an earlier file and refuses a FAIL report before touching the directory", (t) => {
  const dir = tempDir(t, "d4p-evidence-");
  const path = join(dir, EVIDENCE_FILE);
  writeFileSync(path, "earlier\n", { mode: 0o600 });
  const report = passingReport([contract("users")]);
  assert.throws(() => writeWorkloadEvidence(dir, report), (error) => error.code === "EEXIST");
  assert.equal(readFileSync(path, "utf8"), "earlier\n");

  const empty = tempDir(t, "d4p-evidence-");
  const plan = buildWorkloadPlan([contract("users")]);
  const failed = coverageReport(plan, tallyEvents([]), RUN);
  assert.throws(() => writeWorkloadEvidence(empty, failed), CoverageReportError);
  assert.deepEqual(readEvidence({ dir: empty }).coverage, []);
});

test("evaluateD4Exit --env preview counts the file under coverage, as preview workload counts", (t) => {
  const contracts = loadCodeContracts();
  const dir = tempDir(t, "d4p-evidence-");
  writeWorkloadEvidence(dir, passingReport(contracts, 2));
  const expectedCollections = contracts.map((entry) => entry.namespace.collection);
  const pairs = expectedCollections.length * COVERAGE_OPS.length;

  const result = evaluateD4Exit({
    environment: "preview",
    ledger: { entries: [], ignored: [], cannotVerify: false },
    evidence: readEvidence({ dir }),
    coverageMin: 2,
    expectedCollections,
    lastApply: null,
    now: NOW,
  });
  const coverage = result.criteria.find((item) => item.id === "coverage");
  assert.equal(coverage.status, "MET", coverage.detail);
  assert.equal(coverage.detail, `N 2; ${pairs} of ${pairs} pairs reached N; ${pairs} pairs reached 2 only through preview workload counts`);
  assert.deepEqual(result.ignored, []);

  // One more than the workload drove is short on every pair.
  const short = evaluateD4Exit({
    environment: "preview",
    ledger: { entries: [], ignored: [], cannotVerify: false },
    evidence: readEvidence({ dir }),
    coverageMin: 3,
    expectedCollections,
    lastApply: null,
    now: NOW,
  });
  assert.equal(short.criteria.find((item) => item.id === "coverage").reason, "pairs-short");
});

// (3) The pin: the workload's targets are the tracker's coverage set.

/**
 * Runs the real tracker CLI over `contractsDir` (the committed contracts when
 * undefined) with a PASS workload file built from the same contracts, and
 * throws unless its coverage criterion is MET with no evidence collection
 * outside the contracts. MET means every collection the tracker expects is
 * driven; no outside collection means the workload drives nothing else.
 */
function assertWorkloadTargetsMatchTracker(t, contractsDir) {
  const contracts = loadCodeContracts(contractsDir === undefined ? undefined : pathToFileURL(`${contractsDir}/`));
  const evidenceDir = tempDir(t, "d4p-pin-evidence-");
  writeWorkloadEvidence(evidenceDir, passingReport(contracts));
  const ledgerDir = tempDir(t, "d4p-pin-ledger-");
  mkdirSync(join(ledgerDir, "entries"));
  writeFileSync(join(ledgerDir, "entries", ".gitkeep"), "");

  const out = [];
  const code = trackerMain({
    argv: ["--env", "preview", "--ledger", ledgerDir, "--evidence", evidenceDir, "--coverage-min", "1", "--json"],
    out: (line) => out.push(String(line)),
    err: () => {},
    now: NOW,
    verify: () => ({ entries: 0, violations: [], cannotVerify: false }),
    contractsDir,
  });
  assert.notEqual(code, 2, "the tracker could not build its report");
  const coverage = JSON.parse(out.join("\n")).criteria.find((item) => item.id === "coverage");
  const { targets } = workloadTargets(contracts);
  assert.equal(coverage.status, "MET", `the tracker expects collections the workload does not drive: ${coverage.detail}`);
  assert.doesNotMatch(coverage.detail, /not in the code contracts/, "the workload drives a collection the tracker does not expect");
  const pairs = targets.length * COVERAGE_OPS.length;
  assert.match(coverage.detail, new RegExp(`; ${pairs} of ${pairs} pairs reached N;`));
}

test("pin: the workload's target set equals the tracker's coverage set over the committed code contracts", (t) => {
  const contracts = loadCodeContracts();
  // Derived, never hardcoded: today every contract has code_refs.
  assert.equal(workloadTargets(contracts).targets.length, contracts.length);
  assertWorkloadTargetsMatchTracker(t);
});

test("pin: a contract without code_refs is a divergence, and the pin fails on it", (t) => {
  const write = (dir, entries) => {
    for (const entry of entries) writeFileSync(join(dir, `${entry.namespace.collection}.json`), JSON.stringify(entry));
  };
  const agreeing = tempDir(t, "d4p-pin-contracts-");
  write(agreeing, [contract("orders"), contract("users")]);
  assertWorkloadTargetsMatchTracker(t, agreeing);

  const diverging = tempDir(t, "d4p-pin-contracts-");
  write(diverging, [contract("orders"), contract("users", false)]);
  assert.throws(() => assertWorkloadTargetsMatchTracker(t, diverging), (error) => {
    assert.ok(error instanceof assert.AssertionError);
    assert.match(error.message, /the tracker expects collections the workload does not drive: .*short: users\/insert, users\/update, users\/replace, users\/delete/);
    return true;
  });
});
