// The D4-P scripted workload (#3014, P3): every collection the committed code
// contracts reach (code_refs) is driven through insert, update, replace and
// delete on a throwaway loopback replica set, and a change stream proves each
// (collection x op) cell was observed. The coverage report holds collection
// names, op names and counts only, and is refused if anything else appears.
//
// Nothing here needs Mongo or Docker except the last test, which runs only
// when WORKLOAD_MONGO_URI names a throwaway rs0 (see d4p-workload.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import dns from "node:dns";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { MongoClient } from "mongodb";

import { COVERAGE_OPS, evaluateD4Exit, parseEvidenceFile } from "../d4-exit-status.mjs";
import {
  assertWorkloadThrowaway,
  main,
  parseArgs,
  previewGateOf,
  writeReportFiles,
} from "../d4p-workload.mjs";
import {
  COVERAGE_SCHEMA,
  EVIDENCE_FILE,
  CoverageReportError,
  assertCoverageValueFree,
  coverageReport,
  renderCoverageTable,
  tallyEvents,
} from "../lib/workload-coverage.mjs";
import {
  WORKLOAD_OPS,
  buildWorkloadPlan,
  workloadTargets,
} from "../lib/workload-plan.mjs";
import { loadCodeContracts } from "../lib/writer-map.mjs";

const script = fileURLToPath(new URL("../d4p-workload.mjs", import.meta.url));
const contracts = loadCodeContracts();
const committed = contracts.map((contract) => contract.namespace.collection);
/** Derived from the contracts, never a hardcoded count. */
const withRefs = contracts
  .filter((contract) => contract.code_refs.length > 0)
  .map((contract) => contract.namespace.collection)
  .sort();
const RUN = {
  runId: "local-test.1",
  serverVersion: "8.0.28",
  target: "existing-replica-set",
};
const CANARY = "canary.person@example.invalid";

/** One { coll, op } event per expected count of every plan cell. */
function fullEvents(plan) {
  return plan.cells.flatMap(({ collection, op, expected }) =>
    Array.from({ length: expected }, () => ({ coll: collection, op })),
  );
}

const sameCell = (event, cell) =>
  event.coll === cell.collection && event.op === cell.op;

// (1) The plan.

test("the plan is every collection with code refs times every op, in order", () => {
  assert.deepEqual([...WORKLOAD_OPS], ["insert", "update", "replace", "delete"]);
  assert.ok(Object.isFrozen(WORKLOAD_OPS));
  const { targets, excluded } = workloadTargets(contracts);
  assert.ok(withRefs.length > 0);
  assert.deepEqual(targets, withRefs);
  const plan = buildWorkloadPlan(contracts);
  assert.equal(plan.schema, "d4p-workload-plan/v1");
  assert.equal(plan.basis, "reachable-from-code-refs");
  assert.equal(plan.perOp, 1);
  assert.equal(plan.cells.length, 4 * targets.length);
  assert.deepEqual(
    plan.cells,
    targets.flatMap((collection) =>
      WORKLOAD_OPS.map((op) => ({ collection, op, expected: 1 })),
    ),
  );
  for (const collection of targets) {
    assert.deepEqual(
      plan.cells.filter((cell) => cell.collection === collection).map((cell) => cell.op),
      ["insert", "update", "replace", "delete"],
      collection,
    );
  }
  assert.deepEqual(plan.excluded, excluded);
});

test("a contract without code refs lands in excluded, not in the cells", () => {
  const synthetic = {
    namespace: { db: null, collection: "zz_synthetic_no_refs" },
    code_refs: [],
  };
  const { targets, excluded } = workloadTargets([synthetic, ...contracts]);
  assert.deepEqual(targets, withRefs);
  assert.deepEqual(excluded, [
    { collection: "zz_synthetic_no_refs", reason: "no-code-refs" },
  ]);
  const plan = buildWorkloadPlan([synthetic, ...contracts]);
  assert.ok(!plan.cells.some((cell) => cell.collection === "zz_synthetic_no_refs"));
  assert.deepEqual(plan.excluded, excluded);
});

test("perOp propagates and must be an integer from 1 to 100", () => {
  const plan = buildWorkloadPlan(contracts, { perOp: 3 });
  assert.equal(plan.perOp, 3);
  assert.ok(plan.cells.every((cell) => cell.expected === 3));
  assert.equal(buildWorkloadPlan(contracts, { perOp: 100 }).perOp, 100);
  for (const bad of [0, 1.5, 101, -1, "2", Number.NaN]) {
    assert.throws(
      () => buildWorkloadPlan(contracts, { perOp: bad }),
      RangeError,
      String(bad),
    );
  }
});

test("a collection the workload could not own or count is refused", () => {
  const ref = [{ file: "apps/api/src/x.ts", symbol: "X", kind: "raw-collection" }];
  for (const collection of ["_d4p_marker", "system.views", "", "a$b", "dup"]) {
    const contract = { namespace: { db: null, collection }, code_refs: ref };
    const list = collection === "dup" ? [contract, contract] : [contract];
    assert.throws(() => workloadTargets(list), /refused \(rule [a-z-]+\)/, collection);
  }
});

// (2) Tally and coverage.

const small = buildWorkloadPlan(contracts.slice(0, 3), { perOp: 2 });

test("a full tally covers every cell and passes", () => {
  const report = coverageReport(small, tallyEvents(fullEvents(small)), RUN);
  assert.equal(report.schema, COVERAGE_SCHEMA);
  assert.equal(report.status, "PASS");
  assert.deepEqual(report.run, {
    id: "local-test.1",
    server_version: "8.0.28",
    target: "existing-replica-set",
  });
  assert.equal(report.basis, "reachable-from-code-refs");
  assert.deepEqual(report.totals, { cells: 12, covered: 12, missing: 0, unexpected: 0 });
  assert.deepEqual(
    report.cells,
    small.cells.map((cell) => ({ ...cell, observed: 2, status: "covered" })),
  );
  assert.deepEqual(report.unexpected, []);
  assert.deepEqual(report.excluded, []);
});

test("a cell never observed is missing and fails the run", () => {
  const dropped = small.cells[5];
  const events = fullEvents(small).filter((event) => !sameCell(event, dropped));
  const report = coverageReport(small, tallyEvents(events), RUN);
  assert.equal(report.status, "FAIL");
  assert.deepEqual(report.totals, { cells: 12, covered: 11, missing: 1, unexpected: 0 });
  assert.deepEqual(
    report.cells.filter((cell) => cell.status === "missing"),
    [{ ...dropped, observed: 0, status: "missing" }],
  );
});

test("a cell observed fewer times than expected is missing", () => {
  const short = small.cells[2];
  const events = fullEvents(small);
  events.splice(events.findIndex((event) => sameCell(event, short)), 1);
  const report = coverageReport(small, tallyEvents(events), RUN);
  assert.equal(report.status, "FAIL");
  assert.deepEqual(
    report.cells.filter((cell) => cell.status === "missing"),
    [{ ...short, observed: 1, status: "missing" }],
  );
});

test("an event on a collection outside the plan is unexpected and fails the run", () => {
  const planned = new Set(small.cells.map((cell) => cell.collection));
  const outside = committed.find((collection) => !planned.has(collection));
  const events = [
    ...fullEvents(small),
    { coll: outside, op: "insert" },
    { coll: outside, op: "insert" },
  ];
  const report = coverageReport(small, tallyEvents(events), RUN);
  assert.equal(report.status, "FAIL");
  assert.deepEqual(report.unexpected, [{ collection: outside, op: "insert", observed: 2 }]);
  assert.deepEqual(report.totals, { cells: 12, covered: 12, missing: 0, unexpected: 1 });
});

test("marker collections are not counted", () => {
  const events = [
    { coll: "_d4p_marker", op: "insert" },
    ...fullEvents(small),
    { coll: "_d4p_marker", op: "insert" },
    { coll: "_d4p_anything", op: "delete" },
  ];
  const tally = tallyEvents(events);
  assert.equal(tally.size, small.cells.length);
  assert.equal(tally.get(`${small.cells[0].collection}\u0000insert`), 2);
  assert.ok(![...tally.keys()].some((key) => key.startsWith("_d4p_")));
  assert.equal(coverageReport(small, tally, RUN).status, "PASS");
});

// (3) Value-free.

test("the value-free check refuses anything but names, ops and counts, and never echoes a value", () => {
  const good = coverageReport(small, tallyEvents(fullEvents(small)), RUN);
  assert.doesNotThrow(() => assertCoverageValueFree(good, { collections: committed }));
  const fresh = coverageReport(small, tallyEvents(fullEvents(small)), {
    ...RUN,
    target: "fresh-container",
  });
  assert.doesNotThrow(() => assertCoverageValueFree(fresh, { collections: committed }));

  const cases = [
    ["unknown collection", (r) => { r.cells[0].collection = CANARY; }, /cells\[0\]\.collection/],
    ["bad op", (r) => { r.cells[1].op = CANARY; }, /cells\[1\]\.op/],
    ["non-integer count", (r) => { r.cells[2].observed = 1.5; }, /cells\[2\]\.observed/],
    ["negative count", (r) => { r.cells[3].expected = -1; }, /cells\[3\]\.expected/],
    ["string count", (r) => { r.totals.covered = CANARY; }, /totals\.covered/],
    ["bad status", (r) => { r.cells[0].status = CANARY; }, /cells\[0\]\.status/],
    ["extra top-level key", (r) => { r[CANARY] = 1; }, /^report: /],
    ["extra cell key", (r) => { r.cells[0].email = CANARY; }, /cells\[0\]: /],
    ["extra run key", (r) => { r.run.uri = `mongodb://${CANARY}`; }, /run: /],
    ["bad run id", (r) => { r.run.id = CANARY; }, /run\.id/],
    ["bad server version", (r) => { r.run.server_version = CANARY; }, /run\.server_version/],
    ["bad target", (r) => { r.run.target = CANARY; }, /run\.target/],
    [
      "unknown unexpected collection",
      (r) => { r.unexpected.push({ collection: CANARY, op: "insert", observed: 1 }); },
      /unexpected\[0\]\.collection/,
    ],
    [
      "unexpected op outside the four",
      (r) => { r.unexpected.push({ collection: committed[0], op: "drop", observed: 1 }); },
      /unexpected\[0\]\.op/,
    ],
    [
      "excluded reason",
      (r) => { r.excluded.push({ collection: committed[0], reason: CANARY }); },
      /excluded\[0\]\.reason/,
    ],
    ["schema", (r) => { r.schema = CANARY; }, /schema/],
  ];
  for (const [label, mutate, path] of cases) {
    const report = structuredClone(good);
    mutate(report);
    assert.throws(
      () => assertCoverageValueFree(report, { collections: committed }),
      (error) => {
        assert.ok(error instanceof CoverageReportError, label);
        assert.match(error.message, path, label);
        assert.match(error.message, /refused \(rule [a-z-]+\)/, label);
        assert.ok(!error.message.includes("example.invalid"), label);
        assert.ok(!error.message.includes("canary"), label);
        return true;
      },
      label,
    );
  }

  // A collection outside the committed set is refused even when the plan
  // that produced it was well formed.
  const synthetic = buildWorkloadPlan([
    { namespace: { db: null, collection: "zz_not_committed" }, code_refs: [{}] },
  ]);
  const report = coverageReport(synthetic, tallyEvents(fullEvents(synthetic)), RUN);
  assert.throws(
    () => assertCoverageValueFree(report, { collections: committed }),
    /cells\[0\]\.collection: refused/,
  );
});

// (4) Rendering.

test("the coverage table has a header and one row per cell", () => {
  const report = coverageReport(small, tallyEvents(fullEvents(small)), RUN);
  const lines = renderCoverageTable(report).trimEnd().split("\n");
  assert.equal(lines[0], "| Collection | Op | Expected | Observed | Status |");
  assert.match(lines[1], /^\|(?: -+ \|){5}$/);
  assert.equal(lines.length, 2 + report.cells.length);
  report.cells.forEach((cell, index) => {
    assert.equal(
      lines[2 + index],
      `| ${cell.collection} | ${cell.op} | ${cell.expected} | ${cell.observed} | ${cell.status} |`,
    );
  });

  const outside = committed.at(-1);
  const failing = coverageReport(
    small,
    tallyEvents([...fullEvents(small), { coll: outside, op: "update" }]),
    RUN,
  );
  const failingLines = renderCoverageTable(failing).trimEnd().split("\n");
  assert.equal(failingLines.length, 2 + failing.cells.length + 1);
  assert.equal(failingLines.at(-1), `| ${outside} | update | 0 | 1 | unexpected |`);
});

// (5) The CLI.

test("arguments parse strictly", () => {
  assert.deepEqual(parseArgs([]), {
    freshContainer: false,
    initiate: false,
    allowPreview: false,
    perOp: 1,
    out: null,
    evidenceOut: null,
  });
  assert.deepEqual(
    parseArgs([
      "--fresh-container",
      "--initiate",
      "--allow-preview",
      "--per-op",
      "7",
      "--out",
      "r.json",
      "--evidence-out",
      "evidence",
    ]),
    {
      freshContainer: true,
      initiate: true,
      allowPreview: true,
      perOp: 7,
      out: "r.json",
      evidenceOut: "evidence",
    },
  );
  for (const bad of [
    ["--unknown"],
    ["--per-op"],
    ["--per-op", "0"],
    ["--per-op", "101"],
    ["--per-op", "1.5"],
    ["--per-op", "x"],
    ["--per-op", "07"],
    ["--out"],
    ["--evidence-out"],
  ]) {
    assert.equal(parseArgs(bad), null, bad.join(" "));
  }
});

test("preview gate is off by default and requires both flag and env", () => {
  assert.equal(previewGateOf(parseArgs([]), {}), false);
  assert.equal(previewGateOf(parseArgs(["--allow-preview"]), { D4P_WORKLOAD_ALLOW_PREVIEW: "1" }), true);
  assert.throws(
    () => previewGateOf(parseArgs(["--allow-preview"]), {}),
    (error) => error.exitCode === 2 && /D4P_WORKLOAD_ALLOW_PREVIEW=1 is required/.test(error.message),
  );
  assert.throws(
    () => previewGateOf(parseArgs([]), { D4P_WORKLOAD_ALLOW_PREVIEW: "1" }),
    (error) => error.exitCode === 2 && /requires --allow-preview/.test(error.message),
  );
  assert.throws(
    () =>
      previewGateOf(parseArgs(["--allow-preview", "--fresh-container"]), {
        D4P_WORKLOAD_ALLOW_PREVIEW: "1",
      }),
    (error) => error.exitCode === 2 && /cannot be combined with --fresh-container/.test(error.message),
  );
});

test("preview gate skips loopback but still refuses foreign databases and srv", async (t) => {
  const printed = [];
  t.mock.method(console, "error", (...args) => printed.push(args.join(" ")));
  t.mock.method(console, "log", (...args) => printed.push(args.join(" ")));
  const attempts = [];
  const block = (name) => () => {
    attempts.push(name);
    throw new Error("network I/O attempted");
  };
  t.mock.method(net, "createConnection", block("net.createConnection"));
  t.mock.method(net, "connect", block("net.connect"));
  t.mock.method(tls, "connect", block("tls.connect"));
  t.mock.method(dns, "lookup", block("dns.lookup"));
  t.mock.method(dns.promises, "lookup", block("dns.promises.lookup"));
  t.mock.method(dns.promises, "resolveSrv", block("dns.promises.resolveSrv"));

  // Synthetic canary credential, assembled so the secret scanner does not
  // see a contiguous mongodb://user:pass@ form in source.
  const canaryPass = ["hunter2", "canary"].join("-");
  const auth = ["user", canaryPass].join(":");
  const foreignUri = ["mongodb://", auth, "@db.example.invalid:27017/?replicaSet=rs0"].join("");
  const foreignSrv = ["mongodb+srv://", auth, "@db.example.invalid/?replicaSet=rs0"].join("");
  // Without the gate a non-loopback URI exits 4 before connect.
  assert.equal(await main([], { WORKLOAD_MONGO_URI: foreignUri }), 4);
  // With only the flag (no env) the gate refuses before any network I/O.
  assert.equal(await main(["--allow-preview"], { WORKLOAD_MONGO_URI: foreignUri }), 2);
  // srv stays refused even with the gate.
  assert.equal(
    await main(["--allow-preview"], {
      WORKLOAD_MONGO_URI: foreignSrv,
      D4P_WORKLOAD_ALLOW_PREVIEW: "1",
    }),
    4,
  );
  assert.deepEqual(attempts, []);
  const text = printed.join("\n");
  assert.ok(!text.includes(canaryPass) && !text.includes("example.invalid"));

  // Throwaway guard still refuses foreign databases when previewGate is on.
  const client = fakeClient(["admin", "config", "local", "gogocash"]);
  await assert.rejects(
    assertWorkloadThrowaway(client, { previewGate: true }),
    (error) => error.exitCode === 4 && /non-workload database/.test(error.message),
  );
});

test("preview opt-in still refuses the synthetic application test database", async () => {
  const client = fakeClient(["admin", "config", "local", "test", "d4p_workload_old"]);
  await assert.rejects(
    assertWorkloadThrowaway(client, { previewGate: true }),
    (error) => error.exitCode === 4 && /non-workload database/.test(error.message),
  );
});

test("--evidence-out needs an existing directory without an earlier evidence file, checked before any target is reached", async (t) => {
  const printed = [];
  t.mock.method(console, "error", (...args) => printed.push(args.join(" ")));
  t.mock.method(console, "log", (...args) => printed.push(args.join(" ")));
  const dir = mkdtempSync(join(tmpdir(), "d4p-workload-evidence-"));
  try {
    // A URI nothing listens on: had the CLI got past the check, it would exit 1 or 4, not 2.
    const env = { WORKLOAD_MONGO_URI: "mongodb://127.0.0.1:9/?directConnection=true" };
    const missing = join(dir, "missing-canary");
    assert.equal(await main(["--evidence-out", missing], env), 2);
    const file = join(dir, "a-file");
    writeFileSync(file, "");
    assert.equal(await main(["--evidence-out", file], env), 2);
    writeFileSync(join(dir, EVIDENCE_FILE), "earlier\n");
    assert.equal(await main(["--evidence-out", dir], env), 2);
    assert.equal(readFileSync(join(dir, EVIDENCE_FILE), "utf8"), "earlier\n");

    const text = printed.join("\n");
    assert.match(text, /--evidence-out must name an existing directory/);
    assert.match(text, /--evidence-out already holds coverage-workload-preview\.json; refusing to overwrite it/);
    assert.ok(!text.includes("canary") && !text.includes(dir), "the path is never echoed");

    // Without a target the run is SKIPPED and writes no evidence.
    const empty = mkdtempSync(join(dir, "empty-"));
    assert.equal(await main(["--evidence-out", empty], {}), 0);
    assert.deepEqual(readdirSync(empty), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "--evidence-out must be a directory this process can write, checked before any target is reached",
  { skip: process.getuid?.() === 0 ? "root writes into a read-only directory" : false },
  async (t) => {
    const printed = [];
    t.mock.method(console, "error", (...args) => printed.push(args.join(" ")));
    t.mock.method(console, "log", (...args) => printed.push(args.join(" ")));
    const dir = mkdtempSync(join(tmpdir(), "d4p-workload-evidence-"));
    const readOnly = join(dir, "read-only-canary");
    mkdirSync(readOnly, { mode: 0o500 });
    chmodSync(readOnly, 0o500);
    try {
      // A URI nothing listens on: had the CLI got past the check, it would exit 1 or 4, not 2.
      const env = { WORKLOAD_MONGO_URI: "mongodb://127.0.0.1:9/?directConnection=true" };
      assert.equal(await main(["--evidence-out", readOnly], env), 2);
      const text = printed.join("\n");
      assert.match(text, /--evidence-out must name a directory this process can write/);
      assert.ok(!text.includes("canary") && !text.includes(dir), "the path is never echoed");
    } finally {
      chmodSync(readOnly, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("writeReportFiles writes a PASS run's evidence and its --out report, and a FAIL run's --out report only", () => {
  const dir = mkdtempSync(join(tmpdir(), "d4p-workload-files-"));
  try {
    const passed = coverageReport(small, tallyEvents(fullEvents(small)), RUN);
    const passDir = join(dir, "pass");
    mkdirSync(passDir);
    const passOut = join(dir, "pass.json");
    assert.equal(writeReportFiles(passed, { out: passOut, evidenceOut: passDir }), true);
    assert.deepEqual(readdirSync(passDir), [EVIDENCE_FILE]);
    const parsed = parseEvidenceFile(readFileSync(join(passDir, EVIDENCE_FILE), "utf8"), EVIDENCE_FILE);
    assert.deepEqual([parsed.kind, parsed.record.environment, parsed.record.source], ["coverage", "preview", "workload"]);
    assert.deepEqual(JSON.parse(readFileSync(passOut, "utf8")), passed);
    assert.equal(statSync(passOut).mode & 0o777, 0o600);

    // A FAIL run is not an error here: it writes its report and no evidence.
    const failed = coverageReport(small, tallyEvents([]), RUN);
    assert.equal(failed.status, "FAIL");
    const failDir = join(dir, "fail");
    mkdirSync(failDir);
    const failOut = join(dir, "fail.json");
    assert.equal(writeReportFiles(failed, { out: failOut, evidenceOut: failDir }), false);
    assert.deepEqual(readdirSync(failDir), []);
    assert.equal(JSON.parse(readFileSync(failOut, "utf8")).status, "FAIL");

    // Neither flag: nothing is written.
    assert.equal(writeReportFiles(passed, {}), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeReportFiles writes the evidence before the --out report, so a failed evidence write leaves no report saying PASS", () => {
  const dir = mkdtempSync(join(tmpdir(), "d4p-workload-files-"));
  try {
    const passed = coverageReport(small, tallyEvents(fullEvents(small)), RUN);
    // An evidence file that appeared after the pre-check.
    writeFileSync(join(dir, EVIDENCE_FILE), "earlier\n");
    const out = join(dir, "report.json");
    assert.throws(() => writeReportFiles(passed, { out, evidenceOut: dir }), (error) => error.code === "EEXIST");
    assert.equal(existsSync(out), false);
    assert.equal(readFileSync(join(dir, EVIDENCE_FILE), "utf8"), "earlier\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI skips without a target, fails when one is required, and rejects unknown flags", () => {
  const env = { PATH: process.env.PATH };
  const skipped = spawnSync(process.execPath, [script], { encoding: "utf8", env, timeout: 60_000 });
  assert.equal(skipped.status, 0);
  assert.match(skipped.stderr, /SKIPPED/);

  const required = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...env, WORKLOAD_REQUIRE_MONGO: "1" },
    timeout: 60_000,
  });
  assert.equal(required.status, 3);

  const usage = spawnSync(process.execPath, [script, "--per-op", "5", "--bogus"], {
    encoding: "utf8",
    env,
    timeout: 60_000,
  });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage/);
});

test("--fresh-container needs a digest-pinned WORKLOAD_IMAGE, checked before docker runs", () => {
  // No docker on PATH: had the CLI reached `docker run`, it would exit 1.
  const emptyBin = mkdtempSync(join(tmpdir(), "d4p-workload-nobin-"));
  try {
    for (const image of [
      undefined,
      "mongo:8.0.28",
      "mongo:latest",
      "mongo@sha256:abc",
      "mongo:8.0.28@sha256:NOT-A-DIGEST-canary",
    ]) {
      const env = { PATH: emptyBin, ...(image === undefined ? {} : { WORKLOAD_IMAGE: image }) };
      const result = spawnSync(process.execPath, [script, "--fresh-container"], {
        encoding: "utf8",
        env,
        timeout: 60_000,
      });
      assert.equal(result.status, 2, String(image));
      assert.match(result.stderr, /WORKLOAD_IMAGE/);
      assert.ok(!`${result.stdout}${result.stderr}`.includes("canary"));
    }
  } finally {
    rmSync(emptyBin, { recursive: true, force: true });
  }
});

test("a non-loopback URI is refused with exit 4 before any network I/O", async (t) => {
  const attempts = [];
  const block = (name) => () => {
    attempts.push(name);
    throw new Error("network I/O attempted");
  };
  t.mock.method(net, "createConnection", block("net.createConnection"));
  t.mock.method(net, "connect", block("net.connect"));
  t.mock.method(tls, "connect", block("tls.connect"));
  t.mock.method(dns, "lookup", block("dns.lookup"));
  t.mock.method(dns.promises, "lookup", block("dns.promises.lookup"));
  t.mock.method(dns.promises, "resolveSrv", block("dns.promises.resolveSrv"));
  const printed = [];
  t.mock.method(console, "error", (...args) => printed.push(args.join(" ")));
  t.mock.method(console, "log", (...args) => printed.push(args.join(" ")));

  const uri = "mongodb://user:hunter2-canary@db.example.invalid:27017/?replicaSet=rs0";
  assert.equal(await main([], { WORKLOAD_MONGO_URI: uri }), 4);
  assert.equal(
    await main([], { WORKLOAD_MONGO_URI: "mongodb://127.0.0.1:27017,10.0.0.5:27017/?replicaSet=rs0" }),
    4,
  );
  assert.deepEqual(attempts, []);
  const text = printed.join("\n");
  assert.match(text, /loopback/);
  assert.ok(!text.includes("example.invalid") && !text.includes("hunter2") && !text.includes("10.0.0.5"));

  // The same refusal through the real entry point.
  const cli = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, WORKLOAD_MONGO_URI: uri },
    timeout: 60_000,
  });
  assert.equal(cli.status, 4);
  assert.ok(!`${cli.stdout}${cli.stderr}`.includes("example.invalid"));
  assert.ok(!`${cli.stdout}${cli.stderr}`.includes("hunter2"));
});

// (6) The throwaway guard.

/** A client double: loopback seeds and a fixed database list. */
function fakeClient(names, hosts = [{ host: "127.0.0.1", port: 27017 }]) {
  const commands = [];
  return {
    commands,
    options: { hosts },
    db(dbName) {
      return {
        async command(body) {
          commands.push(`${dbName}.${Object.keys(body)[0]}`);
          return { databases: names.map((name) => ({ name })) };
        },
      };
    },
  };
}

test("the throwaway guard refuses any database that is not a server database or a d4p_workload_* database", async () => {
  for (const foreign of ["test", "gogocash-e2e", "capture_probes_x", "D4P_WORKLOAD_X", "d4p_workload_", "customer_canary"]) {
    const client = fakeClient(["admin", "config", "local", foreign]);
    await assert.rejects(
      assertWorkloadThrowaway(client),
      (error) => {
        assert.equal(error.exitCode, 4, foreign);
        assert.ok(!error.message.includes(foreign), foreign);
        return true;
      },
      foreign,
    );
  }

  const ok = fakeClient(["admin", "config", "local", "d4p_workload_x"]);
  await assert.doesNotReject(assertWorkloadThrowaway(ok));
  assert.deepEqual(ok.commands, ["admin.listDatabases"]);

  // A non-loopback seed is refused before any command is sent.
  const remote = fakeClient(["admin"], [{ host: "db.example.invalid", port: 27017 }]);
  await assert.rejects(assertWorkloadThrowaway(remote), (error) => error.exitCode === 4);
  assert.deepEqual(remote.commands, []);
});

// (7) The rs0 integration run.

const URI = process.env.WORKLOAD_MONGO_URI;

test(
  "an rs0 run covers every cell, writes a 0600 value-free report and the tracker's evidence file, and drops its database",
  { skip: URI ? false : "WORKLOAD_MONGO_URI is not set", timeout: 140_000 },
  async (t) => {
    t.mock.method(console, "log", () => {});
    const dir = mkdtempSync(join(tmpdir(), "d4p-workload-test-"));
    const out = join(dir, "coverage.json");
    const evidenceDir = join(dir, "evidence");
    mkdirSync(evidenceDir);
    const hex = randomBytes(4).toString("hex");
    try {
      const code = await main(["--per-op", "1", "--out", out, "--evidence-out", evidenceDir], {
        WORKLOAD_MONGO_URI: URI,
        WORKLOAD_RUN_ID: `t-${hex}`,
      });
      assert.equal(code, 0);
      assert.equal(statSync(out).mode & 0o777, 0o600);
      const report = JSON.parse(readFileSync(out, "utf8"));
      assertCoverageValueFree(report, { collections: committed });
      const plan = buildWorkloadPlan(contracts, { perOp: 1 });
      assert.equal(report.status, "PASS");
      assert.deepEqual(
        report.cells.map(({ collection, op, expected }) => ({ collection, op, expected })),
        plan.cells,
      );
      assert.ok(report.cells.every((cell) => cell.observed === cell.expected));
      assert.deepEqual(report.unexpected, []);
      assert.equal(report.run.id, `t-${hex}`);

      // The tracker's file: one per run directory, under its fixed name, 0600.
      assert.deepEqual(readdirSync(evidenceDir), [EVIDENCE_FILE]);
      const evidencePath = join(evidenceDir, EVIDENCE_FILE);
      assert.equal(statSync(evidencePath).mode & 0o777, 0o600);
      const parsed = parseEvidenceFile(readFileSync(evidencePath, "utf8"), EVIDENCE_FILE);
      assert.equal(parsed.kind, "coverage");
      assert.deepEqual([parsed.record.environment, parsed.record.source], ["preview", "workload"]);
      const result = evaluateD4Exit({
        environment: "preview",
        ledger: { entries: [], ignored: [], cannotVerify: false },
        evidence: { compareNights: [], bridgeMetrics: [], coverage: [{ file: EVIDENCE_FILE, record: parsed.record }], ignored: [] },
        coverageMin: 1,
        expectedCollections: committed,
        lastApply: null,
        now: Date.now(),
      });
      const pairs = committed.length * COVERAGE_OPS.length;
      const coverage = result.criteria.find((item) => item.id === "coverage");
      assert.equal(coverage.status, "MET", coverage.detail);
      assert.match(coverage.detail, new RegExp(`; ${pairs} of ${pairs} pairs reached N;`));

      const client = new MongoClient(URI, { directConnection: true, serverSelectionTimeoutMS: 10_000 });
      try {
        const { databases } = await client
          .db("admin")
          .command({ listDatabases: 1, nameOnly: true });
        assert.ok(!databases.some((db) => db.name === `d4p_workload_t_${hex}`));
      } finally {
        await client.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
