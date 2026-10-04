// Contract for report.mjs (#3045, plan §14.2-A evidence).
//
// The report turns probe results into the docs/migration/phase0-evidence.md
// table and the Depot step summary. Its one hard rule: a cell holds a result,
// a variant enum, a count, an image digest or a run id, never a document
// value or an id. Every fixture is synthetic; the canaries below must never
// reach any output, including error messages.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  BEGIN,
  END,
  SCHEMA,
  assertValueFree,
  renderTable,
  replaceRegion,
  validateResults,
} from "./report.mjs";

const script = fileURLToPath(new URL("./report.mjs", import.meta.url));
const IMAGE =
  "mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd";

const results = (overrides = {}) => ({
  schema: SCHEMA,
  run: {
    id: "18001-1",
    target: IMAGE,
    serverVersion: "8.0.28",
    build: "linux-x86_64",
    driver: "7.5.0",
  },
  probes: [
    {
      probe: 1,
      name: "txn-contiguity",
      status: "PASS",
      variant: "shared-clustertime",
      control: "oplog-entries=3; shuffled-copy=flagged",
    },
    {
      probe: 4,
      name: "split-large-event",
      status: "FAIL",
      variant: "fragments=2",
      control: "unsplit=BSONObjectTooLarge(10334); claim-shape=unsplit",
    },
  ],
  ...overrides,
});

test("one row per probe and target, with result, variant, control and run id", () => {
  const local = results({
    run: {
      id: "local-a1b2c3",
      target: "local-binary-macos-aarch64",
      serverVersion: "8.0.28",
      build: "macos-aarch64",
      driver: "7.5.0",
    },
  });
  const table = renderTable([results(), local]);
  const rows = table.split("\n").filter((line) => line.startsWith("| ") && !/^\| -/.test(line));
  assert.match(rows[0], /^\| Probe \| Assumption \| Target \| Build \| Server \| Result \| Observed variant \| Negative control \| Run \|$/);
  const body = rows.slice(1);
  assert.equal(body.length, 4);
  // Sorted by probe, then target, so two runs of one image stay adjacent.
  // The build column is buildInfo's target_os-target_arch, so two platform
  // builds of one server version are told apart.
  assert.match(body[0], /^\| 1 \| txn-contiguity \| `local-binary-macos-aarch64` \| macos-aarch64 \| 8\.0\.28 \| PASS \| `shared-clustertime` \|/);
  assert.match(body[1], new RegExp(`^\\| 1 \\| txn-contiguity \\| \`${IMAGE.replaceAll(".", "\\.")}\` \\| linux-x86_64 \\| 8\\.0\\.28 \\| PASS \\|`));
  assert.match(body[2], /^\| 4 \| split-large-event \| `local-binary-macos-aarch64` \|/);
  assert.match(body[3], /\| FAIL \| `fragments=2` \| unsplit=BSONObjectTooLarge\(10334\); claim-shape=unsplit \| 18001-1 \|$/);
});

const CANARIES = [
  ["object id", "650f1c2e9b1e8a0012345678"],
  ["uuid", "123e4567-e89b-42d3-a456-426614174000"],
  ["bare digest", "a".repeat(64)],
  ["base64 payload", "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo="],
  ["id assignment", "_id=42"],
  ["lsid assignment", "lsid:abc"],
  ["document fragment", '{"status":"queued"}'],
  ["uri", "mongodb://127.0.0.1:27017"],
  ["email", "canary@example.invalid"],
  ["timestamp", "1790000000:7"],
];

for (const [label, canary] of CANARIES) {
  test(`refuses a cell holding: ${label}, without echoing it`, () => {
    for (const field of ["variant", "control", "name"]) {
      const bad = results();
      bad.probes[0][field] = `x ${canary}`;
      assert.throws(
        () => validateResults(bad),
        (error) => {
          assert.ok(!error.message.includes(canary), "the error must not echo the value");
          assert.match(error.message, new RegExp(`probes\\[0\\]\\.${field}`));
          return true;
        },
      );
    }
  });
}

/** A probe-6 row as the dump-under-load probe writes it on PASS. */
const probe6Pass = () => ({
  probe: 6,
  name: "dump-under-load",
  status: "PASS",
  variant: "missing-before-first=0, scanned-after-last=0, replay=exact, tools=mongodump 100.12.2",
  control: "in-window-missing=7; after-last=2002; tightened-bound=flagged; scan-count=match; oplog-entries=72",
  observed: {
    seedDocs: 20000,
    writers: 4,
    writesEachSide: 500,
    dumpAttempts: 1,
    archiveBytes: 12582912,
    dumpMs: 840,
    oplogEntries: 72,
    archiveDocs: 22042,
    scannedDocs: 22042,
    restoredDocs: 22049,
    sourceDocs: 24049,
    writes: 24049,
    inWindowMissing: 7,
    inWindowScanned: 65,
    afterLast: 2002,
    maxRssMiB: 340.7,
  },
});

test("a probe-6 row validates and renders: counts and a tools version only", () => {
  const doc = results({ probes: [probe6Pass()] });
  assert.doesNotThrow(() => validateResults(doc));
  assert.match(
    renderTable([doc]),
    /\| 6 \| dump-under-load \| `mongo:8\.0\.28@sha256:[0-9a-f]{64}` \| linux-x86_64 \| 8\.0\.28 \| PASS \| `missing-before-first=0, scanned-after-last=0, replay=exact, tools=mongodump 100\.12\.2` \| in-window-missing=7; after-last=2002;/,
  );
});

test("a probe-6 row carrying an oplog ts or an id assignment is refused, without echoing it", () => {
  for (const [rule, leak] of [
    ["timestamp", "first=1790000000:3"],
    ["timestamp", "earliest-missing 1790000001:12"],
    ["id-assignment", "id=p6-w0-17"],
    ["id-assignment", "key=p6-s-3"],
  ]) {
    const doc = results({ probes: [probe6Pass()] });
    doc.probes[0].control = `${doc.probes[0].control}; ${leak}`;
    assert.throws(
      () => validateResults(doc),
      (error) => {
        assert.match(error.message, new RegExp(`probes\\[0\\]\\.control: refused \\(rule ${rule}\\)`));
        assert.ok(!error.message.includes(leak), "the error must not echo the value");
        return true;
      },
      leak,
    );
  }
  // A ts in observed is an object, which only counts and flags may be.
  const ts = results({ probes: [probe6Pass()] });
  ts.probes[0].observed.firstTs = { t: 1790000000, i: 3 };
  assert.throws(() => validateResults(ts), /probes\[0\]\.observed\.firstTs/);
});

test("long option and field names in a variant are not mistaken for base64", () => {
  for (const cell of [
    "implicit-create=emitted, drop-operationDescription=absent, modify-events=2",
    "images-option=on; changeStreamPreAndPostImages=enabled; showExpandedEvents=true",
    "no-split-stage=BSONObjectTooLarge(10334)",
    "first-entry=all, middle-entry=all, commit=all, commit+1=none",
  ]) {
    assert.doesNotThrow(() => assertValueFree(cell, "text"), cell);
  }
});

test("the target is an image pinned by digest, a local binary label or an existing replica set", () => {
  assert.doesNotThrow(() => assertValueFree(IMAGE, "target"));
  assert.doesNotThrow(() => assertValueFree("local-binary-macos-aarch64", "target"));
  assert.doesNotThrow(() => assertValueFree("existing-replica-set", "target"));
  for (const target of ["mongo:8.0.28", "mongo:latest", "mongodb://127.0.0.1:27017/?replicaSet=rs0"]) {
    assert.throws(() => assertValueFree(target, "target"), /target/);
  }
  // A digest is only an image reference in the target column.
  assert.throws(() => assertValueFree(`sha256:${"b".repeat(64)}`, "control"), /control/);
});

test("results with an unknown schema, status or probe number are refused", () => {
  assert.throws(() => validateResults(results({ schema: "capture-probes/v0" })), /schema/);
  const status = results();
  status.probes[0].status = "GREEN";
  assert.throws(() => validateResults(status), /status/);
  const probe = results();
  probe.probes[0].probe = 9;
  assert.throws(() => validateResults(probe), /probe/);
  const run = results();
  run.run.id = "run id with spaces";
  assert.throws(() => validateResults(run), /run\.id/);
  assert.doesNotThrow(() => validateResults(results()));
});

test("observed metrics are plain-keyed numbers or booleans, never strings or objects", () => {
  const good = results();
  good.probes[0].observed = { events: 36, groups: 9, sharedClusterTime: true, maxRssMiB: 210.5 };
  assert.doesNotThrow(() => validateResults(good));
  for (const [key, value] of [
    ["events", "650f1c2e9b1e8a0012345678"],
    ["lsids", ["a"]],
    ["first", { t: 1, i: 2 }],
    ["documentKey.x", 1],
    ["ratio", Number.NaN],
  ]) {
    const bad = results();
    bad.probes[0].observed = { [key]: value };
    assert.throws(
      () => validateResults(bad),
      (error) => {
        assert.match(error.message, /probes\[0\]\.observed/);
        assert.ok(!error.message.includes("650f1c2e"));
        return true;
      },
    );
  }
});

test("the evidence doc keeps its prose: only the marked region is replaced", () => {
  const doc = `# Evidence\n\nIntro prose.\n\n${BEGIN}\nold table\n${END}\n\nTrailing prose.\n`;
  const next = replaceRegion(doc, "| new |");
  assert.equal(next, `# Evidence\n\nIntro prose.\n\n${BEGIN}\n| new |\n${END}\n\nTrailing prose.\n`);
  assert.throws(() => replaceRegion("# No markers\n", "| new |"), /markers/);
  assert.throws(() => replaceRegion(`${BEGIN}\n${BEGIN}\n${END}\n`, "| new |"), /markers/);
});

test("the CLI writes the region, prints a summary, and leaves the doc untouched on bad input", () => {
  const dir = mkdtempSync(join(tmpdir(), "capture-probes-report-"));
  try {
    const good = join(dir, "good.json");
    const bad = join(dir, "bad.json");
    const doc = join(dir, "evidence.md");
    writeFileSync(good, JSON.stringify(results()));
    const tainted = results();
    tainted.probes[1].control = "leaked 650f1c2e9b1e8a0012345678";
    writeFileSync(bad, JSON.stringify(tainted));
    const original = `# Evidence\n\n${BEGIN}\n_none yet_\n${END}\n`;
    writeFileSync(doc, original);

    const summary = spawnSync(process.execPath, [script, "--in", good], { encoding: "utf8" });
    assert.equal(summary.status, 0, summary.stderr);
    assert.match(summary.stdout, /\| 4 \| split-large-event \|/);
    assert.match(summary.stdout, /1 PASS, 1 FAIL/);

    const refused = spawnSync(process.execPath, [script, "--in", bad, "--out", doc], {
      encoding: "utf8",
    });
    assert.equal(refused.status, 1);
    assert.ok(!`${refused.stdout}${refused.stderr}`.includes("650f1c2e9b1e8a0012345678"));
    assert.equal(readFileSync(doc, "utf8"), original);

    const written = spawnSync(process.execPath, [script, "--in", good, "--out", doc], {
      encoding: "utf8",
    });
    assert.equal(written.status, 0, written.stderr);
    const body = readFileSync(doc, "utf8");
    assert.ok(body.startsWith(`# Evidence\n\n${BEGIN}\n`));
    assert.match(body, /\| 1 \| txn-contiguity \|/);
    assert.ok(body.endsWith(`${END}\n`));

    const usage = spawnSync(process.execPath, [script], { encoding: "utf8" });
    assert.equal(usage.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const LOCAL_RUN = {
  id: "local-a1b2c3",
  target: "local-binary-macos-arm64",
  serverVersion: "8.0.28",
  build: "macos-arm64",
  driver: "7.5.0",
};

test("one --in takes several files, so a regenerate keeps every target's rows", () => {
  const dir = mkdtempSync(join(tmpdir(), "capture-probes-report-"));
  try {
    const linux = join(dir, "linux.json");
    const local = join(dir, "local.json");
    writeFileSync(linux, JSON.stringify(results()));
    writeFileSync(local, JSON.stringify(results({ run: LOCAL_RUN })));
    const both = spawnSync(process.execPath, [script, "--in", linux, local], { encoding: "utf8" });
    assert.equal(both.status, 0, both.stderr);
    assert.match(both.stdout, /\| 1 \| txn-contiguity \| `local-binary-macos-arm64` \| macos-arm64 \|/);
    assert.match(both.stdout, /\| 1 \| txn-contiguity \| `mongo:8\.0\.28@sha256:[0-9a-f]{64}` \| linux-x86_64 \|/);
    assert.match(both.stdout, /2 PASS, 2 FAIL/);
    // Repeated --in flags still work, and a flag after the files ends the list.
    const repeated = spawnSync(process.execPath, [script, "--in", linux, "--in", local], { encoding: "utf8" });
    assert.equal(repeated.stdout, both.stdout);
    assert.equal(spawnSync(process.execPath, [script, "--in"], { encoding: "utf8" }).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--json-details appends each validated input as collapsed JSON that --in reads back", () => {
  const dir = mkdtempSync(join(tmpdir(), "capture-probes-report-"));
  try {
    const input = join(dir, "in.json");
    const doc = results();
    // A key outside the schema is not validated, so it must not be echoed.
    doc.extra = "650f1c2e9b1e8a0012345678";
    doc.probes[0].note = "canary@example.invalid";
    doc.probes[0].observed = { events: 36, sharedClusterTime: true };
    writeFileSync(input, JSON.stringify(doc));
    const out = spawnSync(process.execPath, [script, "--in", input, "--json-details"], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    assert.ok(!out.stdout.includes("650f1c2e9b1e8a0012345678"));
    assert.ok(!out.stdout.includes("canary@example.invalid"));
    const block = /<details>\n<summary>Results JSON[^<]*<\/summary>\n\n```json\n([\s\S]*?)\n```\n\n<\/details>/.exec(out.stdout);
    assert.ok(block, "a collapsed JSON block follows the table");
    const echoed = JSON.parse(block[1]);
    assert.doesNotThrow(() => validateResults(echoed));
    assert.deepEqual(Object.keys(echoed), ["schema", "run", "probes"]);
    assert.deepEqual(echoed.probes[0].observed, { events: 36, sharedClusterTime: true });
    assert.ok(!("note" in echoed.probes[0]));
    // Fed back through --in, it renders the same table.
    const again = join(dir, "again.json");
    writeFileSync(again, block[1]);
    const plain = spawnSync(process.execPath, [script, "--in", input], { encoding: "utf8" });
    const roundTrip = spawnSync(process.execPath, [script, "--in", again], { encoding: "utf8" });
    assert.equal(roundTrip.status, 0, roundTrip.stderr);
    assert.equal(roundTrip.stdout, plain.stdout);
    // Without the flag there is no JSON block.
    assert.ok(!plain.stdout.includes("<details>"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a local-binary target label may carry an underscore arch such as x86_64", () => {
  assert.doesNotThrow(() => assertValueFree("local-binary-linux-x86_64", "target"));
});
