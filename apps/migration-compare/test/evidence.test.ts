// The night's D4 exit evidence (#3017 K7): d4-compare-night/v1, read back
// through the exit tracker's own parser and evaluation
// (scripts/migration/d4-exit-status.mjs parseEvidenceFile and
// evaluateD4Exit), so a drift from its schema fails here. Then main() end to
// end on PGlite: a COUNTING, FAIL or VOID night writes an EXACT, DIFF or
// INCOMPLETE file after recording its outcome, and a WAIT or REFUSED night
// writes none.
//
// As in test/main-pglite.test.ts, only Postgres is a stand-in: main's
// connect returns a session over one PGlite database per night, whose
// snapshot import hides the next group's history row. Every other input is
// real. Synthetic data and random keys only.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { evaluateD4Exit, parseEvidenceFile, readEvidence } from "../../../scripts/migration/d4-exit-status.mjs";
import { MANIFEST_FORMAT } from "../src/canary/manifest.ts";
import type { Verdict } from "../src/canary/verdict.ts";
import { compareNightEvidence, EVIDENCE_SCHEMA, EvidenceError } from "../src/evidence.ts";
import { EXIT, main } from "../src/main.ts";
import { oplogTsKey } from "../src/point/history.ts";
import type { PgConnection, SqlParam } from "../src/sql/session.ts";
import {
  archiveOf,
  clusterTimeOf,
  doc,
  entry,
  int32,
  noopOp,
  objectId,
  seedRawDocs,
  str,
  type SeedRow,
} from "./support/archives.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

/** The tracker's compare-night fields, in its order (EVIDENCE_FIELDS.compareNight). */
const TRACKER_FIELDS = [
  "schema",
  "environment",
  "night",
  "run_id",
  "documents_compared",
  "unplanned_diffs",
  "canaries_planted",
  "canaries_found",
  "canary_manifest_sha256",
  "verdict",
];

const NIGHT = "2026-10-02";
const RUN_ID = "compare-run.2026-10-02_1";
const MANIFEST_BYTES = new TextEncoder().encode('{"synthetic":"manifest bytes"}');
const MANIFEST_SHA = createHash("sha256").update(MANIFEST_BYTES).digest("hex");

const verdictOf = (kind: Verdict["kind"], overrides: Partial<Verdict> = {}): Verdict => ({
  kind,
  reasons: [],
  planned: 2,
  found: 2,
  missed: 0,
  unplanned: 0,
  unresolved: 0,
  ...overrides,
});

const evidenceOf = (verdict: Verdict, overrides: Partial<Parameters<typeof compareNightEvidence>[0]> = {}) =>
  compareNightEvidence({
    environment: "preview",
    night: NIGHT,
    runId: RUN_ID,
    manifestBytes: MANIFEST_BYTES,
    verdict,
    report: { checked: 40 },
    ...overrides,
  });

/** The tracker's nightly-compares criterion over `files`, with the stream opened on 2026-09-30. */
function nightlyCompares(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "compare-evidence-"));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const result = evaluateD4Exit({
      environment: "preview",
      ledger: {
        entries: [
          {
            file: "2026-09-30-d4-stream-open.md",
            fields: { step_id: "d4-stream-open", environment: "preview", applied_at: "2026-09-30T00:00:00Z", result: "PASS" },
          },
        ],
        ignored: [],
        cannotVerify: false,
      },
      evidence: readEvidence({ dir }),
      coverageMin: 1,
      expectedCollections: [],
      lastApply: null,
      now: Date.parse("2026-10-03T06:00:00Z"),
    }) as { criteria: Array<{ id: string; status: string; reason: string; detail: string }> };
    return result.criteria.find((item) => item.id === "nightly-compares")!;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("COUNTING, FAIL and VOID map to EXACT, DIFF and INCOMPLETE, with exactly the tracker's fields in its order", () => {
  const exact = evidenceOf(verdictOf("COUNTING"));
  assert.deepEqual(exact, {
    schema: EVIDENCE_SCHEMA,
    environment: "preview",
    night: NIGHT,
    run_id: RUN_ID,
    documents_compared: 40,
    unplanned_diffs: 0,
    canaries_planted: 2,
    canaries_found: 2,
    canary_manifest_sha256: MANIFEST_SHA,
    verdict: "EXACT",
  });
  assert.deepEqual(Object.keys(exact), TRACKER_FIELDS);

  const diff = evidenceOf(verdictOf("FAIL", { reasons: ["unplanned-diff"], unplanned: 3 }), { environment: "production" });
  assert.equal(diff.verdict, "DIFF");
  assert.equal(diff.environment, "production");
  assert.equal(diff.unplanned_diffs, 3);

  const incomplete = evidenceOf(verdictOf("VOID", { reasons: ["missed-canary"], found: 1, missed: 1 }));
  assert.equal(incomplete.verdict, "INCOMPLETE");
  assert.equal(incomplete.canaries_found, 1);

  // No valid manifest: nothing planned, and still a readable INCOMPLETE night.
  const noManifest = evidenceOf(verdictOf("VOID", { reasons: ["manifest-invalid"], planned: 0, found: 0 }));
  assert.equal(noManifest.canaries_planted, 0);
  assert.equal(noManifest.verdict, "INCOMPLETE");
});

test("the tracker's parser accepts every emitted file as a compare night, record for record", () => {
  for (const evidence of [
    evidenceOf(verdictOf("COUNTING")),
    evidenceOf(verdictOf("FAIL", { reasons: ["diffs-truncated"] })),
    evidenceOf(verdictOf("FAIL", { reasons: ["unplanned-diff"], unplanned: 1 })),
    evidenceOf(verdictOf("VOID", { reasons: ["incomplete"] })),
    evidenceOf(verdictOf("VOID", { reasons: ["manifest-invalid"], planned: 0, found: 0 })),
  ]) {
    const parsed = parseEvidenceFile(JSON.stringify(evidence), "night.json");
    assert.deepEqual(parsed, { kind: "compareNight", record: { ...evidence } }, evidence.verdict);
  }
});

test("an EXACT file passes the tracker's isExactNight: it counts toward the streak, and DIFF and INCOMPLETE do not", () => {
  const exact = JSON.stringify(evidenceOf(verdictOf("COUNTING")));
  const counted = nightlyCompares({ "night-2026-10-02.json": exact });
  assert.equal(counted.reason, "streak-short");
  assert.match(counted.detail, /^streak 1 of 7; newest night 2026-10-02/);

  for (const verdict of [
    verdictOf("FAIL", { reasons: ["unplanned-diff"], unplanned: 1 }),
    verdictOf("VOID", { reasons: ["missed-canary"], found: 1, missed: 1 }),
  ]) {
    const night = nightlyCompares({ "night-2026-10-02.json": JSON.stringify(evidenceOf(verdict)) });
    assert.match(night.detail, /^streak 0 of 7; newest night 2026-10-02/, verdict.kind);
  }

  // The check is live: an EXACT whose counts disagree is not a night at all.
  const altered = JSON.stringify({ ...JSON.parse(exact), canaries_found: 1 });
  assert.deepEqual(parseEvidenceFile(altered, "night.json"), { kind: "ignored", rule: "inconsistent-verdict" });
});

test("evidence that the tracker would ignore is refused before it is written, naming a code only", () => {
  const long = "r".repeat(129);
  for (const [build, code] of [
    [() => evidenceOf(verdictOf("COUNTING"), { environment: "staging" as "preview" }), "environment-invalid"],
    [() => evidenceOf(verdictOf("COUNTING"), { runId: "" }), "run-id-invalid"],
    [() => evidenceOf(verdictOf("COUNTING"), { runId: "SENTINEL run" }), "run-id-invalid"],
    [() => evidenceOf(verdictOf("COUNTING"), { runId: long }), "run-id-invalid"],
    [() => evidenceOf(verdictOf("COUNTING"), { night: "2026-02-30" }), "night-invalid"],
    [() => evidenceOf(verdictOf("COUNTING"), { night: "20261002" }), "night-invalid"],
    [() => evidenceOf(verdictOf("COUNTING"), { report: { checked: -1 } }), "count-invalid"],
    [() => evidenceOf(verdictOf("COUNTING"), { report: { checked: 1.5 } }), "count-invalid"],
    [() => evidenceOf(verdictOf("FAIL", { unplanned: Number.NaN })), "count-invalid"],
    // The manifest could not be read when the night ran: no sha256 to record.
    [() => evidenceOf(verdictOf("FAIL"), { manifestBytes: null }), "manifest-unreadable"],
    // A COUNTING verdict whose counts the tracker would read as inconsistent.
    [() => evidenceOf(verdictOf("COUNTING", { found: 1 })), "verdict-inconsistent"],
    [() => evidenceOf(verdictOf("COUNTING", { planned: 0, found: 0 })), "verdict-inconsistent"],
    [() => evidenceOf(verdictOf("COUNTING", { unplanned: 1 })), "verdict-inconsistent"],
  ] as const) {
    assert.throws(build, (error) => {
      assert.ok(error instanceof EvidenceError);
      assert.equal(error.code, code);
      assert.equal(error.message, code);
      return true;
    });
  }
  assert.equal(evidenceOf(verdictOf("COUNTING"), { runId: "r".repeat(128) }).run_id.length, 128);
});

// --- main() end to end on PGlite -------------------------------------------

const ARCHIVE_KEY = "mongo/gogocash-production-2026-10-02T190000Z.archive.gz";
// The startup guard accepts it; nothing connects to it (connect is PGlite).
const PG_URL = "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslmode=verify-full";
const SNAPSHOT = "00000003-0000001B-1";

const CANARY_OID = Uint8Array.from([0x65, 0x70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
const canaryA = (v: number) => doc(objectId("_id", CANARY_OID), int32("v", v));
const canaryB = doc(str("_id", "canary-b"), int32("v", 0));
const COLLECTIONS = [{ db: "gogocash", collection: "sync_canary", docs: [canaryA(0), canaryB] }];
// T0 is {200, 1}: group 1 is at or before it and group 2 is the next group.
const ARCHIVE = archiveOf(COLLECTIONS, [entry(200, 1, noopOp())]);
// T0 {300, 1} is after both groups: the bridge is behind, so the night waits.
const BEHIND_ARCHIVE = archiveOf(COLLECTIONS, [entry(300, 1, noopOp())]);
const MANIFEST = new TextEncoder().encode(
  JSON.stringify({
    format: MANIFEST_FORMAT,
    night: NIGHT,
    archive_key: ARCHIVE_KEY,
    created_at: "2026-10-02T23:00:00.000Z",
    entries: [
      {
        ns: "gogocash.sync_canary",
        id: `objectId:${Buffer.from(CANARY_OID).toString("hex")}`,
        target: "raw",
        path: "v",
        kind: "value",
      },
      {
        ns: "gogocash.sync_canary",
        id: `string:${Buffer.from("canary-b").toString("hex")}`,
        target: "raw",
        path: "",
        kind: "missing-in-target",
      },
    ],
  }),
);

const AT = clusterTimeOf(150, 1);
/** raw.docs with both planted canaries: the night is COUNTING. */
const PLANTED: readonly SeedRow[] = [{ ns: "gogocash.sync_canary", doc: canaryA(1), clusterTime: AT }];
/** Plus a row no canary explains: FAIL. */
const UNPLANNED: readonly SeedRow[] = [
  ...PLANTED,
  { ns: "gogocash.sync_canary", doc: doc(str("_id", "unplanned"), int32("v", 0)), clusterTime: AT },
];
/** Canary A not planted: the manifest's value diff is missed, so VOID. */
const MISSED: readonly SeedRow[] = [{ ns: "gogocash.sync_canary", doc: canaryA(0), clusterTime: AT }];

let dir: string;
let paths: {
  readonly archive: string;
  readonly sha256: string;
  readonly behindArchive: string;
  readonly behindSha256: string;
  readonly wrongSha256: string;
  readonly manifest: string;
  readonly signature: string;
  readonly publicKey: string;
};

const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

before(() => {
  dir = mkdtempSync(join(tmpdir(), "compare-evidence-main-"));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  paths = {
    archive: join(dir, "archive.gz"),
    sha256: join(dir, "archive.sha256"),
    behindArchive: join(dir, "behind.gz"),
    behindSha256: join(dir, "behind.sha256"),
    wrongSha256: join(dir, "wrong.sha256"),
    manifest: join(dir, "manifest.json"),
    signature: join(dir, "manifest.sig"),
    publicKey: join(dir, "canary.pub.pem"),
  };
  writeFileSync(paths.archive, ARCHIVE);
  writeFileSync(paths.sha256, `${sha256Of(ARCHIVE)}  archive.gz\n`);
  writeFileSync(paths.behindArchive, BEHIND_ARCHIVE);
  writeFileSync(paths.behindSha256, `${sha256Of(BEHIND_ARCHIVE)}  behind.gz\n`);
  writeFileSync(paths.wrongSha256, `${"b".repeat(64)}  archive.gz\n`);
  writeFileSync(paths.manifest, MANIFEST);
  writeFileSync(paths.signature, `${sign(null, MANIFEST, privateKey).toString("base64")}\n`);
  writeFileSync(paths.publicKey, publicKey.export({ type: "spki", format: "pem" }).toString());
});

after(() => rmSync(dir, { recursive: true, force: true }));

type Conn = Awaited<ReturnType<typeof pgliteConnection>>;

/** A fresh database: the two history groups, the second an hour ago, and `rows` in raw.docs. */
async function database(rows: readonly SeedRow[]): Promise<Conn> {
  const conn = await pgliteConnection();
  await applySyncSchema(conn);
  const nowUs = BigInt(Date.now()) * 1000n;
  for (const [t, agoUs] of [
    [199, 7_200_000_000n],
    [201, 3_600_000_000n],
  ] as const) {
    await conn.query(
      `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before, committed_at)
       VALUES ($1, $2, '0/10'::pg_lsn, to_timestamp(0) + $3::bigint * interval '1 microsecond')`,
      [oplogTsKey({ t, i: 0 }), new Uint8Array([1]), nowUs - agoUs],
    );
  }
  await seedRawDocs(conn, rows);
  return conn;
}

/** main's connect over `conn`; the snapshot import hides every group after group 1. */
function connectOver(conn: Conn) {
  return async (): Promise<PgConnection> => ({
    query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
      if (text === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY") return conn.query<Row>("BEGIN");
      if (text === `SET TRANSACTION SNAPSHOT '${SNAPSHOT}'`) {
        return conn.query<Row>("DELETE FROM sync.checkpoint_history WHERE seq > 1");
      }
      return conn.query<Row>(text, params);
    },
    // One database per night: the test ends it.
    end: async () => {},
  });
}

interface Night {
  readonly code: number;
  readonly text: string;
  readonly out: string;
  readonly evidence: string;
}

async function night(
  name: string,
  rows: readonly SeedRow[],
  options: { readonly archive?: string; readonly sha256?: string; readonly evidence?: string } = {},
): Promise<Night> {
  const out = join(dir, `${name}-outcome.json`);
  const evidence = options.evidence ?? join(dir, `${name}-night.json`);
  const conn = await database(rows);
  try {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await main(
      [
        "night",
        "--archive",
        options.archive ?? paths.archive,
        "--archive-key",
        ARCHIVE_KEY,
        "--sha256-file",
        options.sha256 ?? paths.sha256,
        "--manifest",
        paths.manifest,
        "--signature",
        paths.signature,
        "--out",
        out,
        "--provider",
        "local",
        "--snapshot",
        SNAPSHOT,
        "--database",
        "gogocash",
        "--evidence-out",
        evidence,
        "--environment",
        "preview",
      ],
      { COMPARE_PG_URL: PG_URL, COMPARE_CANARY_PUBLIC_KEY_FILE: paths.publicKey, COMPARE_RUN_ID: RUN_ID },
      { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
      { connect: connectOver(conn) },
    );
    const text = [...stdout, ...stderr].join("\n");
    assert.ok(!text.includes("SENTINEL"), "output echoed the connection string");
    assert.ok(!text.includes(dir), "output named a path");
    assert.ok(!text.includes(RUN_ID), "output echoed the run id");
    return { code, text, out, evidence };
  } finally {
    await conn.end();
  }
}

/** The evidence file, checked for what it must never hold, and parsed by the tracker. */
function readNight(path: string) {
  const text = readFileSync(path, "utf8");
  for (const forbidden of [ARCHIVE_KEY, "mongo/", "gogocash", "hmac:", SNAPSHOT, "objectId:", "canary-b"]) {
    assert.ok(!text.includes(forbidden), "the evidence holds the archive key, a database name or an id");
  }
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const parsed = parseEvidenceFile(text, "night.json");
  assert.equal(parsed.kind, "compareNight", JSON.stringify(parsed));
  return (parsed as { record: Record<string, unknown> }).record;
}

test("a COUNTING night writes an EXACT file after its outcome: the verdict's counts, the report's documents and the manifest's sha256", async () => {
  const run = await night("counting", PLANTED);
  assert.equal(run.code, EXIT.COUNTING, run.text);
  const outcome = JSON.parse(readFileSync(run.out, "utf8"));
  assert.equal(outcome.verdict.kind, "COUNTING");
  assert.deepEqual(readNight(run.evidence), {
    schema: "d4-compare-night/v1",
    environment: "preview",
    night: NIGHT,
    run_id: RUN_ID,
    documents_compared: outcome.report.checked,
    unplanned_diffs: 0,
    canaries_planted: 2,
    canaries_found: 2,
    canary_manifest_sha256: sha256Of(MANIFEST),
    verdict: "EXACT",
  });
  assert.ok(outcome.report.checked > 0);
  assert.match(run.text, /evidence d4-compare-night\/v1 EXACT written/);
  // The dead-man rule is unchanged: a recorded COUNTING night is pinged.
  assert.match(run.text, /deadman not configured/);
});

test("a FAIL night writes DIFF and a VOID night writes INCOMPLETE", async () => {
  const fail = await night("fail", UNPLANNED);
  assert.equal(fail.code, EXIT.FAIL, fail.text);
  const diff = readNight(fail.evidence);
  assert.equal(diff.verdict, "DIFF");
  assert.equal(diff.unplanned_diffs, 1);
  assert.equal(diff.canaries_found, 2);

  const missed = await night("void", MISSED);
  assert.equal(missed.code, EXIT.VOID, missed.text);
  const incomplete = readNight(missed.evidence);
  assert.equal(incomplete.verdict, "INCOMPLETE");
  assert.equal(incomplete.canaries_planted, 2);
  assert.equal(incomplete.canaries_found, 1);
});

test("a WAIT or REFUSED night records its outcome and writes no evidence", async () => {
  const wait = await night("wait", PLANTED, { archive: paths.behindArchive, sha256: paths.behindSha256 });
  assert.equal(wait.code, EXIT.WAIT, wait.text);
  assert.equal(JSON.parse(readFileSync(wait.out, "utf8")).reason, "BRIDGE_BEHIND");
  assert.equal(existsSync(wait.evidence), false);

  const refused = await night("refused", PLANTED, { sha256: paths.wrongSha256 });
  assert.equal(refused.code, EXIT.REFUSED, refused.text);
  assert.equal(JSON.parse(readFileSync(refused.out, "utf8")).reason, "archive-sha-mismatch");
  assert.equal(existsSync(refused.evidence), false);
  assert.ok(!`${wait.text}${refused.text}`.includes("evidence"), "a WAIT or REFUSED night reported evidence");
});

test("a failed evidence write crashes the night after its outcome is recorded, and the dead-man is not pinged", async () => {
  const run = await night("unwritable", PLANTED, { evidence: join(dir, "absent-dir", "night.json") });
  assert.equal(run.code, EXIT.CRASH, run.text);
  assert.match(run.text, /crash: Error ENOENT/);
  assert.equal(JSON.parse(readFileSync(run.out, "utf8")).verdict.kind, "COUNTING");
  assert.ok(!run.text.includes("deadman"), "the dead-man was pinged");
});
