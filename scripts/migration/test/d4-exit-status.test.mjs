// The D4 exit tracker (#3012 Q1, plan §7 exit and §7.6 D4-P exit). It reads
// signed ledger entries, value-free evidence files and the committed code
// contracts, never connects to anything, and prints only criterion ids,
// statuses, counts, UTC dates and times, step ids, plain file names,
// collection names and fixed rule codes. Every case here uses synthetic
// entries and synthetic evidence in temporary directories, with a stub in
// place of the ledger's signature check.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  COVERAGE_OPS,
  CRITERIA,
  ENVIRONMENTS,
  EVIDENCE_SCHEMAS,
  METRICS_MAX_AGE_HOURS,
  PROFILES,
  STEP_IDS,
  evaluateD4Exit,
  formatReport,
  main,
  parseEvidenceFile,
  readEvidence,
  readLedger,
} from "../d4-exit-status.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 2026-10-20T08:00:00Z: "yesterday" is 2026-10-19.
const NOW = Date.UTC(2026, 9, 20, 8, 0, 0);
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const dateOf = (ms) => iso(ms).slice(0, 10);
/** The `count` calendar dates ending at `last` (YYYY-MM-DD), oldest first. */
function datesEnding(last, count) {
  const end = Date.parse(`${last}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    dateOf(end - (count - 1 - i) * DAY),
  );
}

const CANARY_EMAIL = "canary.person@example.invalid";
const CANARY_OID = "65a1b2c3d4e5f60718293a4b";
const CANARY_URI = "mongodb://canary-user:canary-pass@canary-db:27017/test";
const CANARY_HOST = "canary-mongo.railway.internal";
const CANARIES = [CANARY_EMAIL, CANARY_OID, CANARY_URI, CANARY_HOST];

const ARCHIVE_KEY = "mongo/railway-2026-09-04T120000Z.archive.gz";
const COLLECTIONS = ["orders", "users"];

// ---------------------------------------------------------------- ledger

/** A ledger entry's text; `undefined` leaves a field out. */
function entryText({
  stepId,
  environment = "production",
  appliedAt,
  approvedAt = "2026-08-01T00:00:00Z",
  result = "PASS",
  archiveKey,
  database,
  runId = "dashboard",
  extra,
  body = "Recorded.",
}) {
  return [
    "---",
    `step_id: ${stepId}`,
    `environment: ${environment}`,
    "plan_digest: none",
    "operator: founder",
    "approver: founder",
    'approval_quote: "approved"',
    ...(approvedAt === undefined ? [] : [`approved_at: ${approvedAt}`]),
    ...(appliedAt === undefined ? [] : [`applied_at: ${appliedAt}`]),
    ...(archiveKey === undefined ? [] : [`archive_key: ${archiveKey}`]),
    ...(database === undefined ? [] : [`database: ${database}`]),
    "pre_counts: none",
    "post_counts: none",
    `run_id: ${runId}`,
    `result: ${result}`,
    ...(extra === undefined
      ? []
      : Object.entries(extra).map(([key, value]) => `${key}: ${value}`)),
    "---",
    "",
    body,
    "",
  ].join("\n");
}

/** Every production prerequisite in order, plus §14.2-B and kill-and-resume. */
const PRODUCTION_ENTRIES = Object.freeze({
  "2026-09-01-d4p-exit.md": {
    stepId: STEP_IDS.d4pExit,
    environment: "preview",
    appliedAt: "2026-09-01T00:00:00Z",
  },
  "2026-09-02-decision-9-production-d4.md": {
    stepId: STEP_IDS.decision9,
    appliedAt: "2026-09-02T00:00:00Z",
  },
  "2026-09-03-oplog-retention.md": {
    stepId: STEP_IDS.g5,
    appliedAt: "2026-09-03T00:00:00Z",
  },
  "2026-09-03-g7-spend-headroom.md": {
    stepId: STEP_IDS.g7,
    appliedAt: "2026-09-03T06:00:00Z",
  },
  "2026-09-04-images-on.md": {
    stepId: STEP_IDS.collMod,
    database: "app",
    appliedAt: "2026-09-04T00:00:00Z",
  },
  "2026-09-05-d4-seed-archive.md": {
    stepId: STEP_IDS.seedArchive,
    appliedAt: "2026-09-05T00:00:00Z",
    archiveKey: ARCHIVE_KEY,
  },
  "2026-09-05-d4-seed-load.md": {
    stepId: STEP_IDS.seedLoad,
    appliedAt: "2026-09-05T06:00:00Z",
  },
  "2026-10-05-d4-stream-open.md": {
    stepId: STEP_IDS.streamOpen,
    appliedAt: "2026-10-05T00:00:00Z",
  },
  "2026-10-19-d4-conformance-14-2-b.md": {
    stepId: STEP_IDS.conformance,
    appliedAt: "2026-10-19T00:00:00Z",
  },
  "2026-10-19-d4-kill-resume.md": {
    stepId: STEP_IDS.killResume,
    appliedAt: "2026-10-19T02:00:00Z",
  },
});

/** The D4-P prerequisites, all on preview. */
const PREVIEW_ENTRIES = Object.freeze({
  "2026-09-01-g1-processor-transfer-update.md": {
    stepId: STEP_IDS.g1,
    environment: "preview",
    appliedAt: "2026-09-01T00:00:00Z",
  },
  "2026-09-01-g2-branch-protection.md": {
    stepId: STEP_IDS.g2,
    environment: "preview",
    appliedAt: "2026-09-01T01:00:00Z",
  },
  "2026-09-04-images-on.md": {
    stepId: STEP_IDS.collMod,
    environment: "preview",
    database: "app",
    appliedAt: "2026-09-04T00:00:00Z",
  },
  "2026-09-05-d4-seed-archive.md": {
    stepId: STEP_IDS.seedArchive,
    environment: "preview",
    appliedAt: "2026-09-05T00:00:00Z",
    archiveKey: "mongo/preview-2026-09-04T120000Z.archive.gz",
  },
  "2026-09-05-d4-seed-load.md": {
    stepId: STEP_IDS.seedLoad,
    environment: "preview",
    appliedAt: "2026-09-05T06:00:00Z",
  },
  "2026-10-05-d4-stream-open.md": {
    stepId: STEP_IDS.streamOpen,
    environment: "preview",
    appliedAt: "2026-10-05T00:00:00Z",
  },
});

const W1_EXTRAS = Object.freeze({
  data_class: "synthetic",
  applies_to: "preview",
  revoked_if: "real-data-detected",
});

/** Preview prerequisites met by W-1 instead of G1 and G2. */
const PREVIEW_W1_ENTRIES = Object.freeze({
  "2026-09-01-w-1-synthetic-only-preview-waiver.md": {
    stepId: STEP_IDS.w1,
    environment: "preview",
    appliedAt: "2026-09-01T00:00:00Z",
    extra: W1_EXTRAS,
  },
  "2026-09-04-images-on.md": PREVIEW_ENTRIES["2026-09-04-images-on.md"],
  "2026-09-05-d4-seed-archive.md":
    PREVIEW_ENTRIES["2026-09-05-d4-seed-archive.md"],
  "2026-09-05-d4-seed-load.md": PREVIEW_ENTRIES["2026-09-05-d4-seed-load.md"],
  "2026-10-05-d4-stream-open.md": PREVIEW_ENTRIES["2026-10-05-d4-stream-open.md"],
});

/** `base` with `overrides` merged in; an override of null removes the entry. */
function entries(base, overrides = {}) {
  const merged = { ...base, ...overrides };
  return Object.fromEntries(
    Object.entries(merged)
      .filter(([, spec]) => spec !== null)
      .map(([name, spec]) => [
        name,
        typeof spec === "string" ? spec : entryText(spec),
      ]),
  );
}

// -------------------------------------------------------------- evidence

function nightRecord(environment, night, overrides = {}) {
  return {
    schema: EVIDENCE_SCHEMAS.compareNight,
    environment,
    night,
    run_id: `compare-${night}`,
    documents_compared: 1200,
    unplanned_diffs: 0,
    canaries_planted: 3,
    canaries_found: 3,
    canary_manifest_sha256: "a".repeat(64),
    verdict: "EXACT",
    ...overrides,
  };
}

/** Compare-night files for every date in `dates`, keyed by file name. */
function nightFiles(environment, dates, overridesByDate = {}) {
  return Object.fromEntries(
    dates.map((night) => [
      `night-${environment}-${night}.json`,
      nightRecord(environment, night, overridesByDate[night] ?? {}),
    ]),
  );
}

function metricsRecord(environment, overrides = {}) {
  return {
    schema: EVIDENCE_SCHEMAS.bridgeMetrics,
    environment,
    exported_at: iso(NOW - 2 * HOUR),
    dead_letters: 0,
    namespaces_without_images: 0,
    unresolved_unmapped_events: 0,
    ...overrides,
  };
}

/** A coverage file with `count` per op for each collection, unless overridden. */
function coverageRecord(
  environment,
  source,
  count,
  overrides = {},
  collections = COLLECTIONS,
) {
  return {
    schema: EVIDENCE_SCHEMAS.coverage,
    environment,
    source,
    collections: collections.map((collection) => ({
      collection,
      insert: count,
      update: count,
      replace: count,
      delete: count,
      ...(overrides[collection] ?? {}),
    })),
  };
}

/** Evidence that meets every production criterion with N = 5. */
function productionEvidence(extra = {}) {
  return {
    ...nightFiles("production", datesEnding("2026-10-19", 14)),
    "metrics-production.json": metricsRecord("production"),
    "coverage-production.json": coverageRecord("production", "stream", 5),
    ...extra,
  };
}

function previewEvidence(extra = {}) {
  return {
    ...nightFiles("preview", datesEnding("2026-10-19", 7)),
    "coverage-preview.json": coverageRecord("preview", "workload", 5),
    ...extra,
  };
}

// --------------------------------------------------------------- harness

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A ledger root, an evidence directory and a contracts directory. Evidence
 * values that are objects are written as JSON, strings as they are; pass
 * `evidence: null` for no evidence directory.
 */
function fixture(
  t,
  { ledger = {}, evidence = {}, collections = COLLECTIONS } = {},
) {
  const ledgerDir = tempDir(t, "d4-exit-ledger-");
  mkdirSync(join(ledgerDir, "entries"));
  writeFileSync(join(ledgerDir, "entries", ".gitkeep"), "");
  for (const [name, text] of Object.entries(ledger))
    writeFileSync(join(ledgerDir, "entries", name), text);

  let evidenceDir = null;
  if (evidence !== null) {
    evidenceDir = tempDir(t, "d4-exit-evidence-");
    for (const [name, value] of Object.entries(evidence)) {
      writeFileSync(
        join(evidenceDir, name),
        typeof value === "string" ? value : JSON.stringify(value),
      );
    }
  }

  const contractsDir = tempDir(t, "d4-exit-contracts-");
  for (const collection of collections) {
    writeFileSync(
      join(contractsDir, `${collection}.json`),
      JSON.stringify({ namespace: { db: "test", collection } }),
    );
  }
  return { ledgerDir, evidenceDir, contractsDir };
}

/** A stand-in for verifyLedgerTree that reports `violations`. */
function stubVerify(violations = [], { cannotVerify = false } = {}) {
  return () => ({ entries: 0, violations, cannotVerify });
}

/**
 * Runs the CLI over a fixture. `args` are added after --env/--ledger and
 * --evidence (when there is an evidence directory).
 */
function run(
  t,
  {
    env = "production",
    args = ["--coverage-min", "5"],
    violations = [],
    now = NOW,
    json = true,
    ...spec
  } = {},
) {
  const { ledgerDir, evidenceDir, contractsDir } = fixture(t, spec);
  const out = [];
  const err = [];
  const argv = [
    "--env",
    env,
    "--ledger",
    ledgerDir,
    ...(evidenceDir === null ? [] : ["--evidence", evidenceDir]),
    ...args,
    ...(json ? ["--json"] : []),
  ];
  const code = main({
    argv,
    out: (line) => out.push(String(line)),
    err: (line) => err.push(String(line)),
    now,
    verify: stubVerify(violations),
    contractsDir,
  });
  const text = out.join("\n");
  return {
    code,
    out: text,
    err: err.join("\n"),
    result: json && code !== 2 ? JSON.parse(text) : null,
  };
}

const criterion = (result, id) => {
  const found = result.criteria.find((item) => item.id === id);
  assert.ok(found, `criterion ${id} is missing`);
  return found;
};

function assertOnlyNotMet(result, ids) {
  const notMet = result.criteria
    .filter((item) => item.gating && item.status !== "MET")
    .map((item) => item.id);
  assert.deepEqual(notMet.sort(), [...ids].sort());
}

function assertValueFree(text, values = CANARIES) {
  for (const value of values)
    assert.ok(!text.includes(value), `output echoes a value: ${value}`);
}

// ----------------------------------------------------------------- tests

test("constants > the fixed exports match the contract Q3 imports", () => {
  assert.deepEqual(ENVIRONMENTS, ["production", "preview"]);
  assert.equal(STEP_IDS.collMod, "images-on");
  assert.equal(STEP_IDS.g5, "oplog-retention");
  assert.equal(STEP_IDS.w1, "w-1-synthetic-only-preview-waiver");
  assert.equal(CRITERIA.length, 17);
  assert.deepEqual(COVERAGE_OPS, ["insert", "update", "replace", "delete"]);
  assert.equal(METRICS_MAX_AGE_HOURS, 24);
  assert.equal(PROFILES.production.nights, 14);
  assert.equal(PROFILES.preview.nights, 7);
  assert.deepEqual(PROFILES.production.coverageEnvironments, [
    "production",
    "preview",
  ]);
  assert.deepEqual(PROFILES.preview.coverageEnvironments, ["preview"]);
  const fromCompares = CRITERIA.slice(CRITERIA.indexOf("nightly-compares"));
  assert.deepEqual(
    [...PROFILES.production.gating].sort(),
    [...PROFILES.production.prerequisites, ...fromCompares].sort(),
  );
  assert.deepEqual(
    [...PROFILES.preview.gating].sort(),
    [...PROFILES.preview.prerequisites, "nightly-compares", "coverage"].sort(),
  );
  assert.ok(
    Object.isFrozen(PROFILES) && Object.isFrozen(PROFILES.production.gating),
  );
});

test("1 > production: 13 counting nights and then a night with a missed canary is NOT_MET, with the trailing streak", (t) => {
  const dates = datesEnding("2026-10-19", 14);
  const missed = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(
      nightFiles("production", dates, {
        "2026-10-19": { verdict: "DIFF", canaries_found: 2 },
      }),
    ),
  });
  assert.equal(missed.code, 1);
  assert.equal(missed.result.exit, "NOT_MET");
  const nightly = criterion(missed.result, "nightly-compares");
  assert.equal(nightly.status, "NOT_MET");
  assert.equal(nightly.reason, "streak-short");
  assert.match(nightly.detail, /streak 0 of 14\b/);
  assertOnlyNotMet(missed.result, ["nightly-compares"]);

  // Thirteen counting nights with no fourteenth: the streak is 13.
  const thirteen = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: {
      ...nightFiles("production", dates.slice(1)),
      "metrics-production.json": metricsRecord("production"),
      "coverage-production.json": coverageRecord("production", "stream", 5),
    },
  });
  assert.equal(thirteen.code, 1);
  assert.match(
    criterion(thirteen.result, "nightly-compares").detail,
    /streak 13 of 14\b/,
  );
});

test("2 > production: 14 exact nights, full coverage, ordered prerequisites, zero metrics, §14.2-B and kill-and-resume is MET", (t) => {
  const met = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(),
  });
  assert.equal(met.code, 0, met.out);
  assert.equal(met.result.environment, "production");
  assert.equal(met.result.exit, "MET");
  assertOnlyNotMet(met.result, []);
  assert.deepEqual(
    met.result.criteria.map((item) => item.id),
    [...CRITERIA],
  );
  for (const id of PROFILES.production.gating)
    assert.equal(criterion(met.result, id).status, "MET", id);
  assert.match(
    criterion(met.result, "nightly-compares").detail,
    /streak 14 of 14\b/,
  );

  const text = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(),
    json: false,
  });
  assert.equal(text.code, 0);
  assert.match(text.out, /exit MET/);
  assert.match(text.out, /nightly-compares/);
});

test("3 > a dead letter, a namespace without images or an unresolved unmapped event is NOT_MET", (t) => {
  for (const [field, id] of [
    ["dead_letters", "dead-letters"],
    ["namespaces_without_images", "namespaces-without-images"],
    ["unresolved_unmapped_events", "unmapped-events"],
  ]) {
    const { code, result } = run(t, {
      ledger: entries(PRODUCTION_ENTRIES),
      evidence: productionEvidence({
        "metrics-production.json": metricsRecord("production", { [field]: 1 }),
      }),
    });
    assert.equal(code, 1, field);
    assert.equal(criterion(result, id).status, "NOT_MET", field);
    assert.equal(criterion(result, id).reason, "nonzero", field);
    assertOnlyNotMet(result, [id]);
  }
});

test("4 > no §14.2-B entry, or a latest kill-and-resume entry of FAIL, is NOT_MET", (t) => {
  const missing = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-19-d4-conformance-14-2-b.md": null,
    }),
    evidence: productionEvidence(),
  });
  assert.equal(missing.code, 1);
  assert.equal(
    criterion(missing.result, "conformance-14-2-b").reason,
    "no-entry",
  );
  assertOnlyNotMet(missing.result, ["conformance-14-2-b"]);

  const failed = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-20-d4-kill-resume.md": {
        stepId: STEP_IDS.killResume,
        appliedAt: "2026-10-20T01:00:00Z",
        result: "FAIL",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(failed.code, 1);
  assert.equal(
    criterion(failed.result, "kill-and-resume").reason,
    "latest-not-pass",
  );
  assertOnlyNotMet(failed.result, ["kill-and-resume"]);
});

test("5 > a gap day or a night with unplanned diffs resets the streak", (t) => {
  const dates = datesEnding("2026-10-19", 14);
  const gap = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: {
      ...nightFiles(
        "production",
        dates.filter((night) => night !== "2026-10-12"),
      ),
      "metrics-production.json": metricsRecord("production"),
      "coverage-production.json": coverageRecord("production", "stream", 5),
    },
  });
  assert.equal(gap.code, 1);
  assert.equal(
    criterion(gap.result, "nightly-compares").reason,
    "streak-short",
  );
  assert.match(
    criterion(gap.result, "nightly-compares").detail,
    /streak 7 of 14\b/,
  );

  const diff = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(
      nightFiles("production", dates, {
        "2026-10-12": { verdict: "DIFF", unplanned_diffs: 2 },
      }),
    ),
  });
  assert.equal(diff.code, 1);
  assert.match(
    criterion(diff.result, "nightly-compares").detail,
    /streak 7 of 14\b/,
  );
});

test("6 > an EXACT verdict with counts that disagree, or a duplicate night, is ignored", (t) => {
  const inconsistent = nightRecord("production", "2026-10-12", {
    canaries_found: 2,
  });
  assert.equal(
    parseEvidenceFile(JSON.stringify(inconsistent), "x.json").kind,
    "ignored",
  );
  assert.equal(
    parseEvidenceFile(JSON.stringify(inconsistent), "x.json").rule,
    "inconsistent-verdict",
  );
  for (const overrides of [
    { unplanned_diffs: 1 },
    { canaries_planted: 0, canaries_found: 0 },
  ]) {
    assert.equal(
      parseEvidenceFile(
        JSON.stringify(nightRecord("production", "2026-10-12", overrides)),
        "x.json",
      ).rule,
      "inconsistent-verdict",
    );
  }

  const dates = datesEnding("2026-10-19", 14);
  const viaCli = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(
      nightFiles("production", dates, { "2026-10-12": { canaries_found: 2 } }),
    ),
  });
  assert.equal(viaCli.code, 1);
  assert.match(
    criterion(viaCli.result, "nightly-compares").detail,
    /streak 7 of 14\b/,
  );
  assert.ok(
    viaCli.result.ignored.some(
      (item) =>
        item.file === "night-production-2026-10-12.json" &&
        item.rule === "inconsistent-verdict",
    ),
  );

  const duplicate = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "night-production-2026-10-12-rerun.json": nightRecord(
        "production",
        "2026-10-12",
      ),
    }),
  });
  assert.equal(duplicate.code, 1);
  assert.match(
    criterion(duplicate.result, "nightly-compares").detail,
    /streak 7 of 14\b/,
  );
  const duplicates = duplicate.result.ignored
    .filter((item) => item.rule === "duplicate-night")
    .map((item) => item.file);
  assert.deepEqual(duplicates.sort(), [
    "night-production-2026-10-12-rerun.json",
    "night-production-2026-10-12.json",
  ]);
});

test("7 > an entry flagged unsigned is ignored, and the output names only its file and the rule", (t) => {
  const flagged = "2026-10-19-d4-kill-resume.md";
  const odd = `Kill Resume ${CANARY_HOST}.md`;
  const { code, out, err } = run(t, {
    json: false,
    ledger: entries(PRODUCTION_ENTRIES, {
      [flagged]: {
        ...PRODUCTION_ENTRIES[flagged],
        runId: CANARY_OID,
        body: `Body ${CANARY_EMAIL}`,
      },
      [odd]: { stepId: STEP_IDS.killResume, appliedAt: "2026-10-19T03:00:00Z" },
    }),
    violations: [
      { path: `entries/${flagged}`, rule: "unsigned" },
      { path: `entries/${odd}`, rule: "unsigned" },
    ],
    evidence: productionEvidence(),
  });
  assert.equal(code, 1);
  const lines = out.split("\n");
  const ignoredLine = lines.find((line) => line.includes(flagged));
  assert.ok(ignoredLine, out);
  assert.match(ignoredLine, /\bunsigned\b/);
  assert.ok(
    lines.some(
      (line) =>
        line.includes("an entry whose file name is not plain") &&
        /\bunsigned\b/.test(line),
    ),
  );
  assert.match(out, /kill-and-resume\b.*NOT_MET|NOT_MET.*kill-and-resume\b/);
  assertValueFree(`${out}\n${err}`);

  const result = readLedger({
    root: fixture(t, { ledger: entries(PRODUCTION_ENTRIES) }).ledgerDir,
    verify: stubVerify([{ path: `entries/${flagged}`, rule: "unsigned" }]),
  });
  assert.deepEqual(result.ignored, [{ file: flagged, rule: "unsigned" }]);
  assert.equal(
    result.entries.length,
    Object.keys(PRODUCTION_ENTRIES).length - 1,
  );
  assert.ok(result.entries.every((item) => item.file !== flagged));
});

test("7b > a ledger the checker cannot verify exits 2, and a key-level violation means no entry counts", (t) => {
  const { ledgerDir, evidenceDir, contractsDir } = fixture(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(),
  });
  const err = [];
  const code = main({
    argv: [
      "--env",
      "production",
      "--ledger",
      ledgerDir,
      "--evidence",
      evidenceDir,
      "--coverage-min",
      "5",
    ],
    out: () => {},
    err: (line) => err.push(line),
    now: NOW,
    verify: stubVerify([], { cannotVerify: true }),
    contractsDir,
  });
  assert.equal(code, 2);
  assert.ok(err.length > 0);

  const poisoned = readLedger({
    root: ledgerDir,
    verify: stubVerify([
      { path: "README.md", rule: "fingerprint does not match allowed_signers" },
    ]),
  });
  assert.deepEqual(poisoned.entries, []);
  assert.ok(
    poisoned.ignored.some(
      (item) => item.rule === "fingerprint does not match allowed_signers",
    ),
  );
});

test("8 > images-on production timed before oplog-retention is NOT_MET before-previous-step", (t) => {
  const { code, result } = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-04-images-on.md": {
        stepId: STEP_IDS.collMod,
        database: "app",
        appliedAt: "2026-09-02T12:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(code, 1);
  assert.equal(criterion(result, "prereq-collmod").status, "NOT_MET");
  assert.equal(
    criterion(result, "prereq-collmod").reason,
    "before-previous-step",
  );
  assert.equal(criterion(result, "prereq-g5").status, "MET");
  // Everything after an out-of-order step waits for it to be redone.
  assert.equal(
    criterion(result, "prereq-seed-archive").reason,
    "previous-step-not-met",
  );

  // G5 and G7 have no order between them.
  const g7First = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-03-g7-spend-headroom.md": {
        stepId: STEP_IDS.g7,
        appliedAt: "2026-09-02T18:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(g7First.code, 0, g7First.out);
});

test("9 > a seed archive stamped before a purge apply is NOT_MET ARCHIVE_NOT_NEWER_THAN_LAST_APPLY", (t) => {
  const purge = {
    "2026-09-04-purge-identity-documents.md": {
      stepId: "purge-identity-documents",
      appliedAt: "2026-09-04T13:00:00Z",
    },
  };
  const { code, out, result } = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, purge),
    evidence: productionEvidence(),
  });
  assert.equal(code, 1);
  assert.equal(criterion(result, "prereq-seed-archive").status, "NOT_MET");
  assert.equal(
    criterion(result, "prereq-seed-archive").reason,
    "ARCHIVE_NOT_NEWER_THAN_LAST_APPLY",
  );
  assertValueFree(out, [ARCHIVE_KEY, "railway-2026-09-04T120000Z"]);

  const beforeCollMod = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-05-d4-seed-archive.md": {
        ...PRODUCTION_ENTRIES["2026-09-05-d4-seed-archive.md"],
        archiveKey: "mongo/railway-2026-09-03T120000Z.archive.gz",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(
    criterion(beforeCollMod.result, "prereq-seed-archive").reason,
    "archive-not-newer-than-collmod",
  );

  const noKey = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-05-d4-seed-archive.md": {
        ...PRODUCTION_ENTRIES["2026-09-05-d4-seed-archive.md"],
        archiveKey: undefined,
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(
    criterion(noKey.result, "prereq-seed-archive").reason,
    "ARCHIVE_KEY_INVALID",
  );

  // A ledger the archive rule cannot read reports only the rule's code.
  const unreadable = evaluateD4Exit({
    environment: "production",
    ledger: readLedger({
      root: fixture(t, { ledger: entries(PRODUCTION_ENTRIES) }).ledgerDir,
      verify: stubVerify(),
    }),
    evidence: null,
    coverageMin: 5,
    expectedCollections: COLLECTIONS,
    lastApply: { code: "LEDGER_APPLY_TIME_MISSING" },
    now: NOW,
  });
  assert.equal(
    criterion(unreadable, "prereq-seed-archive").reason,
    "LEDGER_APPLY_TIME_MISSING",
  );
});

test("10 > coverage: N unset fails closed; production pairs topped up by preview workload counts are MET and reported", (t) => {
  const unset = run(t, {
    args: [],
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(),
  });
  assert.equal(unset.code, 1);
  assert.equal(
    criterion(unset.result, "coverage").reason,
    "coverage-min-unset",
  );
  assertOnlyNotMet(unset.result, ["coverage"]);

  const short = { orders: { delete: 2 }, users: { insert: 4 } };
  const toppedUp = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "coverage-production.json": coverageRecord(
        "production",
        "stream",
        5,
        short,
      ),
      "coverage-preview-workload.json": coverageRecord(
        "preview",
        "workload",
        0,
        { orders: { delete: 3 }, users: { insert: 1 } },
      ),
    }),
  });
  assert.equal(toppedUp.code, 0, toppedUp.out);
  const coverage = criterion(toppedUp.result, "coverage");
  assert.equal(coverage.status, "MET");
  assert.match(
    coverage.detail,
    /\b2 pairs reached 5 only through preview workload counts\b/,
  );

  const stillShort = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "coverage-production.json": coverageRecord(
        "production",
        "stream",
        5,
        short,
      ),
    }),
  });
  assert.equal(stillShort.code, 1);
  const missing = criterion(stillShort.result, "coverage");
  assert.equal(missing.reason, "pairs-short");
  assert.match(missing.detail, /orders\/delete/);
  assert.match(missing.detail, /users\/insert/);

  // At most 20 missing pairs are named.
  const many = ["c1", "c2", "c3", "c4", "c5", "c6"];
  const capped = evaluateD4Exit({
    environment: "production",
    ledger: { entries: [], ignored: [], cannotVerify: false },
    evidence: {
      compareNights: [],
      bridgeMetrics: [],
      coverage: [],
      ignored: [],
    },
    coverageMin: 1,
    expectedCollections: many,
    lastApply: null,
    now: NOW,
  });
  const cappedDetail = criterion(capped, "coverage").detail;
  assert.match(cappedDetail, /\+4 more\b/);
  assert.equal(
    cappedDetail.match(/\bc\d\/(?:insert|update|replace|delete)\b/g).length,
    20,
  );
});

test("11 > the preview profile is MET with 7 nights and no production-only prerequisites", (t) => {
  const { code, out, result } = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES),
    evidence: previewEvidence(),
  });
  assert.equal(code, 0, out);
  assert.equal(result.environment, "preview");
  assert.equal(result.exit, "MET");
  assert.match(criterion(result, "nightly-compares").detail, /streak 7 of 7\b/);
  for (const id of [
    "prereq-d4p-exit",
    "prereq-decision-9",
    "prereq-g5",
    "prereq-g7",
    "kill-and-resume",
  ]) {
    assert.equal(criterion(result, id).gating, false, id);
  }
  // Production evidence does not count for preview.
  const wrongEnv = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES),
    evidence: {
      ...nightFiles("production", datesEnding("2026-10-19", 7)),
      "coverage-preview.json": coverageRecord("preview", "workload", 5),
    },
  });
  assert.equal(wrongEnv.code, 1);
  assert.equal(
    criterion(wrongEnv.result, "nightly-compares").status,
    "NOT_MET",
  );
});

test("12 > metrics older than 24 h are NOT_MET stale-metrics", (t) => {
  const { code, result } = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "metrics-production.json": metricsRecord("production", {
        exported_at: iso(NOW - 25 * HOUR),
      }),
    }),
  });
  assert.equal(code, 1);
  for (const id of [
    "dead-letters",
    "namespaces-without-images",
    "unmapped-events",
  ]) {
    assert.equal(criterion(result, id).reason, "stale-metrics", id);
  }
  // A newer export supersedes an older one.
  const newer = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "metrics-production-old.json": metricsRecord("production", {
        exported_at: iso(NOW - 30 * HOUR),
        dead_letters: 4,
      }),
    }),
  });
  assert.equal(newer.code, 0, newer.out);
});

test("13 > canaries in an unknown evidence field, an entry body and a run_id never reach stdout or stderr", (t) => {
  const all = CANARIES.join(" ");
  const dates = datesEnding("2026-10-19", 14);
  const spec = {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-19-d4-kill-resume.md": {
        ...PRODUCTION_ENTRIES["2026-10-19-d4-kill-resume.md"],
        runId: CANARY_OID,
        body: all,
      },
      [`${CANARY_HOST}.md`]: {
        stepId: STEP_IDS.killResume,
        appliedAt: "2026-10-19T03:00:00Z",
        body: all,
      },
    }),
    violations: [{ path: `entries/${CANARY_HOST}.md`, rule: "unsigned" }],
    evidence: productionEvidence({
      ...nightFiles("production", dates, {
        "2026-10-19": { run_id: CANARY_HOST },
      }),
      "night-production-unknown-field.json": {
        ...nightRecord("production", "2026-10-18"),
        note: all,
      },
      "night-production-bad-run.json": nightRecord("production", "2026-10-17", {
        run_id: CANARY_EMAIL,
      }),
      [`${CANARY_EMAIL}.json`]: `{ not json ${all}`,
      "coverage-extra.json": coverageRecord("production", "stream", 9, {}, [
        CANARY_HOST,
      ]),
      "metrics-production.json": metricsRecord("production", {
        dead_letters: 2,
      }),
    }),
  };
  for (const json of [false, true]) {
    const { out, err, code } = run(t, { ...spec, json });
    assert.equal(code, 1);
    assertValueFree(`${out}\n${err}`);
  }
  const parsed = parseEvidenceFile(
    JSON.stringify({ ...nightRecord("production", "2026-10-18"), note: all }),
    "x.json",
  );
  assert.deepEqual(parsed, { kind: "ignored", rule: "unknown-field" });
});

test("14 > CLI: a missing or unknown --env or an unknown argument exits 2 without echo; --json matches the text report", (t) => {
  const { ledgerDir, evidenceDir, contractsDir } = fixture(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(),
  });
  const call = (argv) => {
    const out = [];
    const err = [];
    const code = main({
      argv,
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      now: NOW,
      verify: stubVerify(),
      contractsDir,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const base = [
    "--ledger",
    ledgerDir,
    "--evidence",
    evidenceDir,
    "--coverage-min",
    "5",
  ];
  for (const argv of [
    base,
    ["--env", "staging", ...base],
    ["--env", "production", ...base, `--${CANARY_HOST}`],
    ["--env", "production", ...base, CANARY_EMAIL],
    ["--env", "production", "--env", "production", ...base],
    ["--env", "production", ...base, "--json", "--json"],
    ["--env", "production", ...base.slice(0, 4), "--coverage-min", "0"],
    ["--env", "production", ...base.slice(0, 4), "--coverage-min", CANARY_OID],
    ["--env"],
  ]) {
    const { code, out, err } = call(argv);
    assert.equal(code, 2, argv.join(" "));
    assert.ok(err.length > 0);
    assertValueFree(`${out}\n${err}`, [...CANARIES, "staging"]);
  }

  const text = call(["--env", "production", ...base]);
  const json = call(["--env", "production", ...base, "--json"]);
  assert.equal(text.code, 0);
  assert.equal(json.code, 0);
  const parsed = JSON.parse(json.out);
  for (const item of parsed.criteria) {
    assert.ok(
      text.out
        .split("\n")
        .some((line) => line.includes(item.id) && line.includes(item.status)),
      item.id,
    );
  }
  assert.deepEqual(
    parsed.criteria.map((item) => item.id),
    [...CRITERIA],
  );
});

test("15 > the real repo ledger with no evidence exits 1, every prerequisite NOT_MET", () => {
  const out = [];
  const err = [];
  const code = main({
    argv: ["--env", "production", "--json"],
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    now: NOW,
  });
  assert.equal(code, 1, err.join("\n"));
  const result = JSON.parse(out.join("\n"));
  assert.equal(result.exit, "NOT_MET");
  for (const id of PROFILES.production.prerequisites) {
    assert.equal(criterion(result, id).status, "NOT_MET", id);
  }
  for (const id of [
    "nightly-compares",
    "dead-letters",
    "namespaces-without-images",
    "unmapped-events",
  ]) {
    assert.equal(criterion(result, id).reason, "no-evidence-dir", id);
  }
});

test("evidence > parsing is strict: unknown schema, missing or invalid fields, negative or unsafe counts are ignored", () => {
  const night = nightRecord("production", "2026-10-12");
  const cases = [
    ["{", "not-json"],
    ["[]", "not-an-object"],
    [
      JSON.stringify({ ...night, schema: "d4-compare-night/v2" }),
      "unknown-schema",
    ],
    [JSON.stringify({ ...night, verdict: undefined }), "missing-field"],
    [JSON.stringify({ ...night, night: "2026-02-30" }), "invalid-field"],
    [JSON.stringify({ ...night, environment: "staging" }), "invalid-field"],
    [JSON.stringify({ ...night, unplanned_diffs: -1 }), "invalid-field"],
    [
      JSON.stringify({ ...night, documents_compared: 2 ** 53 }),
      "invalid-field",
    ],
    [
      JSON.stringify({ ...night, canary_manifest_sha256: "A".repeat(64) }),
      "invalid-field",
    ],
    [
      JSON.stringify(
        metricsRecord("production", {
          exported_at: "2026-10-20T08:00:00+07:00",
        }),
      ),
      "invalid-field",
    ],
    [
      JSON.stringify(coverageRecord("production", "replay", 1)),
      "invalid-field",
    ],
    [
      JSON.stringify({
        ...coverageRecord("production", "stream", 1),
        collections: [
          {
            collection: "orders",
            insert: 1,
            update: 1,
            replace: 1,
            delete: 1,
            upsert: 1,
          },
        ],
      }),
      "unknown-field",
    ],
    [
      JSON.stringify(
        coverageRecord("production", "stream", 1, {}, ["orders", "orders"]),
      ),
      "duplicate-collection",
    ],
    [
      '{"__proto__": {"x": 1}, "schema": "d4-bridge-metrics/v1"}',
      "unknown-field",
    ],
  ];
  for (const [text, rule] of cases) {
    const parsed = parseEvidenceFile(text, "case.json");
    assert.equal(parsed.kind, "ignored", text);
    assert.equal(parsed.rule, rule, text);
  }
  assert.equal(
    parseEvidenceFile(JSON.stringify(night), "n.json").kind,
    "compareNight",
  );
  assert.equal(
    parseEvidenceFile(JSON.stringify(metricsRecord("preview")), "m.json").kind,
    "bridgeMetrics",
  );
  assert.equal(
    parseEvidenceFile(
      JSON.stringify(coverageRecord("preview", "workload", 0)),
      "c.json",
    ).kind,
    "coverage",
  );
});

test("evidence > readEvidence sorts files into kinds and lists the rest as ignored", (t) => {
  const { evidenceDir } = fixture(t, {
    evidence: {
      ...nightFiles("production", ["2026-10-18", "2026-10-19"]),
      "metrics-production.json": metricsRecord("production"),
      "coverage-production.json": coverageRecord("production", "stream", 1),
      "notes.txt": "not evidence",
      "broken.json": "{",
    },
  });
  const evidence = readEvidence({ dir: evidenceDir });
  assert.equal(evidence.compareNights.length, 2);
  assert.equal(evidence.bridgeMetrics.length, 1);
  assert.equal(evidence.coverage.length, 1);
  assert.deepEqual(evidence.ignored.map((item) => item.rule).sort(), [
    "not-json",
    "not-json-file",
  ]);
});

test("ledger > an entry with no valid time is listed no-valid-time and blocks its step as untimed-entry", (t) => {
  const { ledgerDir } = fixture(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-19-d4-conformance-14-2-b.md": {
        stepId: STEP_IDS.conformance,
        appliedAt: "2026-10-19 00:00",
      },
    }),
  });
  const ledger = readLedger({ root: ledgerDir, verify: stubVerify() });
  const result = evaluateD4Exit({
    environment: "production",
    ledger,
    evidence: null,
    coverageMin: 5,
    expectedCollections: COLLECTIONS,
    lastApply: null,
    now: NOW,
  });
  assert.equal(criterion(result, "conformance-14-2-b").reason, "untimed-entry");
  assert.ok(
    result.ignored.some(
      (item) =>
        item.file === "2026-10-19-d4-conformance-14-2-b.md" &&
        item.rule === "no-valid-time",
    ),
  );
  assert.equal(criterion(result, "prereq-g5").status, "MET");
  const lines = formatReport(result);
  assert.ok(Array.isArray(lines) && lines.length > CRITERIA.length);
  assert.ok(lines.some((line) => line.includes("no-valid-time")));
});

test("nights > only nights from the stream-open date count; a stale, future or missing stream is NOT_MET", (t) => {
  const reopened = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-05-d4-stream-open.md": {
        stepId: STEP_IDS.streamOpen,
        appliedAt: "2026-10-10T05:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(reopened.code, 1);
  assert.equal(
    criterion(reopened.result, "nightly-compares").reason,
    "streak-short",
  );
  assert.match(
    criterion(reopened.result, "nightly-compares").detail,
    /streak 10 of 14\b/,
  );

  const stale = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(),
    now: NOW + 2 * DAY,
  });
  assert.equal(criterion(stale.result, "nightly-compares").reason, "stale");

  // A night dated after today is ignored, so it cannot hide a stale run.
  const future = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(nightFiles("production", ["2026-10-21"])),
  });
  assert.equal(future.code, 0, future.out);
  assert.ok(
    future.result.ignored.some(
      (item) =>
        item.file === "night-production-2026-10-21.json" &&
        item.rule === "future-night",
    ),
  );

  const noStream = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-05-d4-stream-open.md": null,
    }),
    evidence: productionEvidence(),
  });
  assert.equal(
    criterion(noStream.result, "nightly-compares").reason,
    "no-stream-open",
  );
  assert.equal(
    criterion(noStream.result, "prereq-stream-open").reason,
    "no-entry",
  );
});

test("ledger > gate ids are read in the profile's environment, d4p-exit in preview, and the latest entry decides", (t) => {
  const wrongEnv = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-01-d4p-exit.md": {
        ...PRODUCTION_ENTRIES["2026-09-01-d4p-exit.md"],
        environment: "production",
      },
      "2026-09-03-oplog-retention.md": {
        ...PRODUCTION_ENTRIES["2026-09-03-oplog-retention.md"],
        environment: "preview",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(wrongEnv.code, 1);
  assert.equal(
    criterion(wrongEnv.result, "prereq-d4p-exit").reason,
    "no-entry",
  );
  assert.equal(criterion(wrongEnv.result, "prereq-g5").reason, "no-entry");
  assert.equal(
    criterion(wrongEnv.result, "prereq-collmod").reason,
    "previous-step-not-met",
  );

  // A later PASS supersedes an earlier FAIL.
  const retried = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-18-d4-kill-resume.md": {
        stepId: STEP_IDS.killResume,
        appliedAt: "2026-10-18T00:00:00Z",
        result: "FAIL",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(retried.code, 0, retried.out);

  // Two seed-archive entries at the same latest time are ambiguous.
  const twin = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-05-d4-seed-archive-again.md":
        PRODUCTION_ENTRIES["2026-09-05-d4-seed-archive.md"],
    }),
    evidence: productionEvidence(),
  });
  assert.equal(
    criterion(twin.result, "prereq-seed-archive").reason,
    "ambiguous-latest-entry",
  );
});

test("preview > the prerequisites are ordered from the collMod on, after G1 and G2", (t) => {
  const early = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES, {
      "2026-09-01-g2-branch-protection.md": {
        stepId: STEP_IDS.g2,
        environment: "preview",
        appliedAt: "2026-09-04T06:00:00Z",
      },
    }),
    evidence: previewEvidence(),
  });
  assert.equal(early.code, 1);
  assert.equal(
    criterion(early.result, "prereq-collmod").reason,
    "before-previous-step",
  );
  assert.equal(criterion(early.result, "prereq-g2").status, "MET");
});

test("metrics and coverage > a future export is ignored; preview coverage ignores production files", (t) => {
  const future = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "metrics-production-future.json": metricsRecord("production", {
        exported_at: iso(NOW + HOUR),
        dead_letters: 0,
      }),
      "metrics-production.json": metricsRecord("production", {
        dead_letters: 3,
      }),
    }),
  });
  assert.equal(criterion(future.result, "dead-letters").reason, "nonzero");
  assert.ok(
    future.result.ignored.some(
      (item) =>
        item.file === "metrics-production-future.json" &&
        item.rule === "future-export",
    ),
  );

  const preview = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES),
    evidence: previewEvidence({
      "coverage-preview.json": coverageRecord("preview", "workload", 1),
      "coverage-production.json": coverageRecord("production", "stream", 9),
    }),
  });
  assert.equal(preview.code, 1);
  assert.equal(criterion(preview.result, "coverage").reason, "pairs-short");
  assert.match(
    criterion(preview.result, "coverage").detail,
    /\b0 of 8 pairs reached N\b/,
  );
});

test("ledger > a ledger check with no list of violations, or a missing ledger, exits 2", (t) => {
  const { ledgerDir, evidenceDir, contractsDir } = fixture(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence(),
  });
  const call = (argv, verify) => {
    const err = [];
    const code = main({
      argv,
      out: () => {},
      err: (line) => err.push(line),
      now: NOW,
      verify,
      contractsDir,
    });
    return { code, err: err.join("\n") };
  };
  const base = ["--env", "production", "--evidence", evidenceDir];
  const noVerdict = call([...base, "--ledger", ledgerDir], () => undefined);
  assert.equal(noVerdict.code, 2);
  const missing = call(
    [...base, "--ledger", join(ledgerDir, CANARY_HOST)],
    stubVerify(),
  );
  assert.equal(missing.code, 2);
  assertValueFree(missing.err);
});

// ------------------------------------------------- re-runs and order (#3012)

test("16 > a later PASS re-run of G5 or images-on, after the open or before it, keeps the exit MET; a later FAIL does not", (t) => {
  // G5 runbook step 5: re-apply oplog-retention after an unplanned restart.
  const g5Again = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-10-oplog-retention.md": {
        stepId: STEP_IDS.g5,
        appliedAt: "2026-10-10T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(g5Again.code, 0, g5Again.out);
  assertOnlyNotMet(g5Again.result, []);

  // Plan §7.1: a collection created during D4 gets its collMod via ops-run.
  const imagesAgain = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-10-images-on.md": {
        stepId: STEP_IDS.collMod,
        database: "app",
        appliedAt: "2026-10-10T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(imagesAgain.code, 0, imagesAgain.out);
  assertOnlyNotMet(imagesAgain.result, []);

  // The runbook's PREIMAGE_EXPIRY_OFF remedy: G5 again after the load and
  // before the open. A configuration fix keeps the archive.
  const fixBeforeOpen = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-06-oplog-retention.md": {
        stepId: STEP_IDS.g5,
        appliedAt: "2026-09-06T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(fixBeforeOpen.code, 0, fixBeforeOpen.out);

  const g5Failed = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-10-oplog-retention.md": {
        stepId: STEP_IDS.g5,
        appliedAt: "2026-10-10T00:00:00Z",
        result: "FAIL",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(g5Failed.code, 1);
  assert.equal(
    criterion(g5Failed.result, "prereq-g5").reason,
    "latest-not-pass",
  );
  assert.equal(
    criterion(g5Failed.result, "prereq-collmod").reason,
    "previous-step-not-met",
  );
});

test("17 > the order still holds: images-on between the archive and the open, a newer archive without a newer load, and a step that followed only an out-of-order PASS", (t) => {
  // The runbook's section 7: an images-on before the open needs a fresh archive.
  const between = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-05-images-on.md": {
        stepId: STEP_IDS.collMod,
        database: "app",
        appliedAt: "2026-09-05T03:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(between.code, 1);
  assert.equal(criterion(between.result, "prereq-collmod").status, "MET");
  assert.equal(
    criterion(between.result, "prereq-seed-archive").reason,
    "archive-not-newer-than-collmod",
  );

  // A re-seed in progress: the newer archive is not loaded yet.
  const reseed = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-12-d4-seed-archive.md": {
        stepId: STEP_IDS.seedArchive,
        appliedAt: "2026-10-12T00:00:00Z",
        archiveKey: "mongo/railway-2026-10-11T120000Z.archive.gz",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(reseed.code, 1);
  assert.equal(criterion(reseed.result, "prereq-seed-archive").status, "MET");
  assert.equal(
    criterion(reseed.result, "prereq-seed-load").reason,
    "before-previous-step",
  );

  // An images-on after the re-seed archive, before the stream reopens, dates
  // that archive: the open it must precede has not happened yet.
  const reseedThenImages = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-12-d4-seed-archive.md": {
        stepId: STEP_IDS.seedArchive,
        appliedAt: "2026-10-12T00:00:00Z",
        archiveKey: "mongo/railway-2026-10-11T120000Z.archive.gz",
      },
      "2026-10-13-images-on.md": {
        stepId: STEP_IDS.collMod,
        database: "app",
        appliedAt: "2026-10-13T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(
    criterion(reseedThenImages.result, "prereq-seed-archive").reason,
    "archive-not-newer-than-collmod",
  );

  // The only G5 PASS before the collMod came before the D4-P exit, so the
  // collMod followed no properly ordered G5, whatever G5 did later.
  const early = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-03-oplog-retention.md": {
        stepId: STEP_IDS.g5,
        appliedAt: "2026-08-31T00:00:00Z",
      },
      "2026-10-10-oplog-retention.md": {
        stepId: STEP_IDS.g5,
        appliedAt: "2026-10-10T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(early.code, 1);
  assert.equal(criterion(early.result, "prereq-g5").status, "MET");
  assert.equal(
    criterion(early.result, "prereq-collmod").reason,
    "before-previous-step",
  );
});

// --------------------------------------------- unreadable nights (#3012)

test("18 > a compare-night file for the environment that cannot be read is NOT_MET unreadable-night, not a skipped night", (t) => {
  const inconsistent = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "night-production-2026-10-20.json": nightRecord(
        "production",
        "2026-10-20",
        { canaries_planted: 2, canaries_found: 1 },
      ),
    }),
  });
  assert.equal(inconsistent.code, 1);
  assert.equal(
    criterion(inconsistent.result, "nightly-compares").reason,
    "unreadable-night",
  );
  assertOnlyNotMet(inconsistent.result, ["nightly-compares"]);

  const unknownField = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "night-production-2026-10-20.json": {
        ...nightRecord("production", "2026-10-20", { verdict: "DIFF" }),
        diff_namespaces: 2,
      },
    }),
  });
  assert.equal(unknownField.code, 1);
  assert.equal(
    criterion(unknownField.result, "nightly-compares").reason,
    "unreadable-night",
  );

  // An environment the tracker cannot read could be either one.
  const noEnvironment = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES),
    evidence: previewEvidence({
      "night-unknown-2026-10-20.json": nightRecord("staging", "2026-10-20"),
    }),
  });
  assert.equal(noEnvironment.code, 1);
  assert.equal(
    criterion(noEnvironment.result, "nightly-compares").reason,
    "unreadable-night",
  );

  // A broken night for the other environment does not block this one.
  const otherEnvironment = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES),
    evidence: previewEvidence({
      "night-production-2026-10-20.json": {
        ...nightRecord("production", "2026-10-20"),
        note: 1,
      },
    }),
  });
  assert.equal(otherEnvironment.code, 0, otherEnvironment.out);
});

test("18 > a truncated or oversized compare-night file is NOT_MET unreadable-night, not a skipped night", (t) => {
  const truncated = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "night-production-2026-10-20.json": JSON.stringify(
        nightRecord("production", "2026-10-20", { verdict: "DIFF" }),
      ).slice(0, 60),
    }),
  });
  assert.equal(truncated.code, 1);
  assert.equal(
    criterion(truncated.result, "nightly-compares").reason,
    "unreadable-night",
  );
  assertOnlyNotMet(truncated.result, ["nightly-compares"]);

  const oversized = run(t, {
    ledger: entries(PRODUCTION_ENTRIES),
    evidence: productionEvidence({
      "night-production-2026-10-20.json": JSON.stringify({
        ...nightRecord("production", "2026-10-20", { verdict: "DIFF" }),
        padding: "x".repeat(1024 * 1024),
      }),
    }),
  });
  assert.equal(oversized.code, 1);
  assert.equal(
    criterion(oversized.result, "nightly-compares").reason,
    "unreadable-night",
  );
  assertOnlyNotMet(oversized.result, ["nightly-compares"]);
});

test("ledger > a FAIL entry with a malformed applied_at blocks its step instead of vanishing", (t) => {
  const result = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-19-oplog-retention.md": {
        stepId: STEP_IDS.g5,
        appliedAt: "2026-10-19 00:00",
        result: "FAIL",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(result.code, 1);
  assert.equal(criterion(result.result, "prereq-g5").status, "NOT_MET");
  assert.equal(criterion(result.result, "prereq-g5").reason, "untimed-entry");
});

// ------------------------------------------------ coverage sources (#3012)

test("19 > production coverage sums production stream and preview workload counts only", (t) => {
  for (const [environment, source] of [
    ["preview", "stream"],
    ["production", "workload"],
  ]) {
    const { code, result } = run(t, {
      ledger: entries(PRODUCTION_ENTRIES),
      evidence: productionEvidence({
        "coverage-production.json": coverageRecord(environment, source, 5),
      }),
    });
    assert.equal(code, 1, `${environment}/${source}`);
    const coverage = criterion(result, "coverage");
    assert.equal(coverage.reason, "pairs-short", `${environment}/${source}`);
    assert.match(coverage.detail, /\b0 of 8 pairs reached N\b/);
    assert.ok(
      result.ignored.some(
        (item) =>
          item.file === "coverage-production.json" &&
          item.rule === "source-not-counted",
      ),
      `${environment}/${source}`,
    );
  }

  // Preview counts its live stream and its scripted workload alike.
  const preview = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES),
    evidence: previewEvidence({
      "coverage-preview.json": coverageRecord("preview", "stream", 5),
    }),
  });
  assert.equal(preview.code, 0, preview.out);
});

// ------------------------------------------------- spec boundaries (#3012)

test("20 > G5 and G7 come at or after the D4-P exit and decision 9; an entry without applied_at is timed by approved_at", (t) => {
  const g5Early = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-03-oplog-retention.md": {
        stepId: STEP_IDS.g5,
        appliedAt: "2026-08-31T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(g5Early.code, 1);
  assert.equal(
    criterion(g5Early.result, "prereq-g5").reason,
    "before-previous-step",
  );

  const approvedOnly = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-02-decision-9-production-d4.md": {
        stepId: STEP_IDS.decision9,
        appliedAt: undefined,
        approvedAt: "2026-09-02T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(approvedOnly.code, 0, approvedOnly.out);
  assert.equal(
    criterion(approvedOnly.result, "prereq-decision-9").detail,
    "PASS at 2026-09-02T00:00:00Z",
  );

  const g7ApprovedEarly = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-03-g7-spend-headroom.md": {
        stepId: STEP_IDS.g7,
        appliedAt: undefined,
        approvedAt: "2026-08-30T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(
    criterion(g7ApprovedEarly.result, "prereq-g7").reason,
    "before-previous-step",
  );
});

test("21 > an archive stamped exactly at the collMod or the last apply is NOT_MET; entries tied at the latest time must all be PASS", (t) => {
  const atCollMod = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-05-d4-seed-archive.md": {
        ...PRODUCTION_ENTRIES["2026-09-05-d4-seed-archive.md"],
        archiveKey: "mongo/railway-2026-09-04T000000Z.archive.gz",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(
    criterion(atCollMod.result, "prereq-seed-archive").reason,
    "archive-not-newer-than-collmod",
  );

  const atApply = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-04-purge-identity-documents.md": {
        stepId: "purge-identity-documents",
        appliedAt: "2026-09-04T12:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(
    criterion(atApply.result, "prereq-seed-archive").reason,
    "ARCHIVE_NOT_NEWER_THAN_LAST_APPLY",
  );

  const tied = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-10-19-d4-kill-resume-2.md": {
        stepId: STEP_IDS.killResume,
        appliedAt: "2026-10-19T02:00:00Z",
        result: "FAIL",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(tied.code, 1);
  assert.equal(
    criterion(tied.result, "kill-and-resume").reason,
    "latest-not-pass",
  );
});

test("22 > images-on, the seed archive, the load and the open need applied_at; approved_at alone is no-applied-at", (t) => {
  const imagesApproved = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-04-images-on.md": {
        stepId: STEP_IDS.collMod,
        database: "app",
        appliedAt: undefined,
        approvedAt: "2026-09-04T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(imagesApproved.code, 1);
  assert.equal(
    criterion(imagesApproved.result, "prereq-collmod").reason,
    "no-applied-at",
  );
  assert.equal(
    criterion(imagesApproved.result, "prereq-seed-archive").reason,
    "previous-step-not-met",
  );

  for (const [file, id] of [
    ["2026-09-05-d4-seed-archive.md", "prereq-seed-archive"],
    ["2026-09-05-d4-seed-load.md", "prereq-seed-load"],
    ["2026-10-05-d4-stream-open.md", "prereq-stream-open"],
  ]) {
    const spec = PRODUCTION_ENTRIES[file];
    const { code, result } = run(t, {
      ledger: entries(PRODUCTION_ENTRIES, {
        [file]: { ...spec, appliedAt: undefined, approvedAt: spec.appliedAt },
      }),
      evidence: productionEvidence(),
    });
    assert.equal(code, 1, id);
    assert.equal(criterion(result, id).reason, "no-applied-at", id);
  }
});

test("23 > images-on: the latest entry of every database must be PASS, and every entry names its database", (t) => {
  const otherDatabase = run(t, {
    json: false,
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-04-images-on.md": {
        stepId: STEP_IDS.collMod,
        database: "app",
        appliedAt: "2026-09-04T00:00:00Z",
        result: "FAIL",
      },
      "2026-09-04-images-on-2.md": {
        stepId: STEP_IDS.collMod,
        database: "analytics",
        appliedAt: "2026-09-04T01:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(otherDatabase.code, 1);
  assert.match(otherDatabase.out, /prereq-collmod\s+latest-not-pass/);
  // Database names come from entries, so the report counts them only.
  assertValueFree(otherDatabase.out, ["analytics"]);

  const noDatabase = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-04-images-on.md": {
        stepId: STEP_IDS.collMod,
        appliedAt: "2026-09-04T00:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(noDatabase.code, 1);
  assert.equal(
    criterion(noDatabase.result, "prereq-collmod").reason,
    "no-database",
  );

  const twoDatabases = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-04-images-on-2.md": {
        stepId: STEP_IDS.collMod,
        database: "analytics",
        appliedAt: "2026-09-04T01:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(twoDatabases.code, 0, twoDatabases.out);

  // Each database's collMod must follow G5 and G7, not just the newest one.
  const oneEarly = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-02-images-on.md": {
        stepId: STEP_IDS.collMod,
        database: "analytics",
        appliedAt: "2026-09-02T12:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(oneEarly.code, 1);
  assert.equal(
    criterion(oneEarly.result, "prereq-collmod").reason,
    "before-previous-step",
  );

  const retried = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-04-images-on.md": {
        stepId: STEP_IDS.collMod,
        database: "app",
        appliedAt: "2026-09-04T00:00:00Z",
        result: "FAIL",
      },
      "2026-09-04-images-on-2.md": {
        stepId: STEP_IDS.collMod,
        database: "app",
        appliedAt: "2026-09-04T01:00:00Z",
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(retried.code, 0, retried.out);

  const preview = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES, {
      "2026-09-04-images-on.md": {
        ...PREVIEW_ENTRIES["2026-09-04-images-on.md"],
        result: "FAIL",
      },
      "2026-09-04-images-on-2.md": {
        stepId: STEP_IDS.collMod,
        environment: "preview",
        database: "analytics",
        appliedAt: "2026-09-04T01:00:00Z",
      },
    }),
    evidence: previewEvidence(),
  });
  assert.equal(preview.code, 1);
  assert.equal(
    criterion(preview.result, "prereq-collmod").reason,
    "latest-not-pass",
  );
});

// ------------------------------------------------ id-like file names (#3012)

test("24 > a file name holding an id-like run is described, never printed", (t) => {
  const oidEntry = `2026-10-19-${CANARY_OID}.md`;
  const oidEvidence = `n-${CANARY_OID}.json`;
  const digitsEvidence = "metrics-production-66812345678.json";
  const spec = {
    ledger: entries(PRODUCTION_ENTRIES, {
      [oidEntry]: {
        stepId: STEP_IDS.killResume,
        appliedAt: "2026-10-19T03:00:00Z",
      },
    }),
    violations: [
      { path: `entries/${oidEntry}`, rule: "unsigned" },
      { path: `entries/${oidEntry}.sig`, rule: "unexpected file" },
    ],
    evidence: productionEvidence({
      [oidEvidence]: { ...metricsRecord("production"), note: 1 },
      [digitsEvidence]: { ...metricsRecord("production"), note: 1 },
    }),
  };
  for (const json of [false, true]) {
    const { out, err, code } = run(t, { ...spec, json });
    assert.equal(code, 1);
    assertValueFree(`${out}\n${err}`, [CANARY_OID, "66812345678"]);
    assert.match(out, /an entry whose file name is not plain/);
    assert.match(out, /an evidence file whose file name is not plain/);
    // Plain names still print.
    assert.ok(out.includes("2026-10-19-d4-kill-resume.md"), out);
  }
});

// ------------------------------------------- W-1 preview waiver (#3009)

test("25 > preview: a PASS W-1 meets prereq-g1 and prereq-g2; production never uses it", (t) => {
  const preview = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_W1_ENTRIES),
    evidence: previewEvidence(),
  });
  assert.equal(preview.code, 0, preview.out);
  assert.equal(preview.result.exit, "MET");
  for (const id of ["prereq-g1", "prereq-g2"]) {
    assert.equal(criterion(preview.result, id).status, "MET", id);
    assert.equal(criterion(preview.result, id).gating, true, id);
    assert.equal(
      criterion(preview.result, id).detail,
      `via ${STEP_IDS.w1}`,
      id,
    );
  }

  const production = run(t, {
    ledger: entries(PRODUCTION_ENTRIES, {
      "2026-09-01-w-1-synthetic-only-preview-waiver.md": {
        stepId: STEP_IDS.w1,
        environment: "preview",
        appliedAt: "2026-09-01T00:00:00Z",
        extra: W1_EXTRAS,
      },
    }),
    evidence: productionEvidence(),
  });
  assert.equal(production.code, 0, production.out);
  assert.equal(criterion(production.result, "prereq-g1").gating, false);
  assert.equal(criterion(production.result, "prereq-g2").gating, false);
  assert.equal(criterion(production.result, "prereq-g1").reason, "no-entry");
  assert.equal(criterion(production.result, "prereq-g2").reason, "no-entry");
});

test("25 > preview: missing G1/G2 without W-1 stays NOT_MET; PENDING-FOUNDER or incomplete extras do not unlock", (t) => {
  const missing = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES, {
      "2026-09-01-g1-processor-transfer-update.md": null,
      "2026-09-01-g2-branch-protection.md": null,
    }),
    evidence: previewEvidence(),
  });
  assert.equal(missing.code, 1);
  assert.equal(criterion(missing.result, "prereq-g1").reason, "no-entry");
  assert.equal(criterion(missing.result, "prereq-g2").reason, "no-entry");

  const pending = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_W1_ENTRIES, {
      "2026-09-01-w-1-synthetic-only-preview-waiver.md": {
        stepId: STEP_IDS.w1,
        environment: "preview",
        appliedAt: "2026-09-01T00:00:00Z",
        result: "PENDING-FOUNDER",
        extra: W1_EXTRAS,
      },
    }),
    evidence: previewEvidence(),
  });
  assert.equal(pending.code, 1);
  assert.equal(criterion(pending.result, "prereq-g1").reason, "no-entry");

  const incomplete = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_W1_ENTRIES, {
      "2026-09-01-w-1-synthetic-only-preview-waiver.md": {
        stepId: STEP_IDS.w1,
        environment: "preview",
        appliedAt: "2026-09-01T00:00:00Z",
      },
    }),
    evidence: previewEvidence(),
  });
  assert.equal(incomplete.code, 1);
  assert.equal(criterion(incomplete.result, "prereq-g1").reason, "no-entry");
});

test("25 > preview: G1 PASS plus W-1 covers a missing G2; a late W-1 keeps the order", (t) => {
  const mixed = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_ENTRIES, {
      "2026-09-01-g2-branch-protection.md": null,
      "2026-09-01-w-1-synthetic-only-preview-waiver.md": {
        stepId: STEP_IDS.w1,
        environment: "preview",
        appliedAt: "2026-09-01T02:00:00Z",
        extra: W1_EXTRAS,
      },
    }),
    evidence: previewEvidence(),
  });
  assert.equal(mixed.code, 0, mixed.out);
  assert.match(
    criterion(mixed.result, "prereq-g1").detail,
    /PASS at 2026-09-01T00:00:00Z/,
  );
  assert.equal(
    criterion(mixed.result, "prereq-g2").detail,
    `via ${STEP_IDS.w1}`,
  );

  const late = run(t, {
    env: "preview",
    ledger: entries(PREVIEW_W1_ENTRIES, {
      "2026-09-01-w-1-synthetic-only-preview-waiver.md": {
        stepId: STEP_IDS.w1,
        environment: "preview",
        appliedAt: "2026-09-04T06:00:00Z",
        extra: W1_EXTRAS,
      },
    }),
    evidence: previewEvidence(),
  });
  assert.equal(late.code, 1);
  assert.equal(criterion(late.result, "prereq-g1").status, "MET");
  assert.equal(
    criterion(late.result, "prereq-collmod").reason,
    "before-previous-step",
  );
});
