// The D4 exit tracker evidence the bridge exports (#3020 S4): the
// d4-bridge-metrics/v1 and d4-coverage/v1 records, the read-only collection
// from the bridge's store and the source, and the atomic file write. The
// files are fed to the tracker's own parser (scripts/migration/
// d4-exit-status.mjs parseEvidenceFile and readEvidence), so a drift from its
// schema fails here. Every value is synthetic.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { parseEvidenceFile, readEvidence } from "../../../scripts/migration/d4-exit-status.mjs";
import { createApplier } from "../src/apply/applier.ts";
import {
  collectBridgeCounts,
  countNamespacesWithoutImages,
  type CollectionLister,
} from "../src/evidence/collect.ts";
import {
  buildBridgeMetrics,
  buildCoverage,
  countSkippedNamespaces,
  EvidenceError,
  evidenceFileName,
} from "../src/evidence/records.ts";
import { isPrintableEvidenceName, writeEvidenceFiles } from "../src/evidence/write.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../src/state/store.ts";
import {
  ct,
  deleteOf,
  groupOf,
  RAW_NS,
  START,
  T0,
  testRegistry,
} from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const AT = new Date(Date.UTC(2026, 9, 4, 1, 2, 3, 456));
const ID_A = "65a0000000000000000000a1";

async function withPglite(body: (sql: SqlClient) => Promise<void>): Promise<void> {
  const db = new PGlite();
  try {
    await body(pgliteSqlClient(db));
  } finally {
    await db.close();
  }
}

function withDir(body: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-evidence-"));
  return Promise.resolve(body(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function assertEvidenceError(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof EvidenceError, `expected an EvidenceError, got ${String(error)}`);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  });
}

// ---------------------------------------------------------------- records

test("buildBridgeMetrics returns exactly the tracker's d4-bridge-metrics/v1 fields, and the tracker accepts it", () => {
  const record = buildBridgeMetrics({
    environment: "production",
    exportedAt: AT,
    deadLetters: 0,
    namespacesWithoutImages: 2,
    unresolvedUnmappedEvents: 7n,
  });
  assert.deepEqual(record, {
    schema: "d4-bridge-metrics/v1",
    environment: "production",
    exported_at: "2026-10-04T01:02:03.456Z",
    dead_letters: 0,
    namespaces_without_images: 2,
    unresolved_unmapped_events: 7,
  });
  assert.deepEqual(Object.keys(record), [
    "schema",
    "environment",
    "exported_at",
    "dead_letters",
    "namespaces_without_images",
    "unresolved_unmapped_events",
  ]);
  assert.deepEqual(parseEvidenceFile(JSON.stringify(record)), { kind: "bridgeMetrics", record });
});

test("buildCoverage: the namespace minus its database, sorted, every op present, and the tracker accepts it", () => {
  const counts = [
    { ns: "gogocash.users", op: "update", events: 5n },
    { ns: "gogocash.a.b-c_d", op: "insert", events: 1 },
    { ns: "gogocash.users", op: "insert", events: 3n },
    { ns: "gogocash.Wallets", op: "delete", events: 0n },
    { ns: "gogocash.users", op: "delete", events: 1n },
    { ns: "gogocash.users", op: "replace", events: 2n },
  ] as const;
  const record = buildCoverage({ environment: "preview", counts });
  assert.deepEqual(record, {
    schema: "d4-coverage/v1",
    environment: "preview",
    source: "stream",
    collections: [
      { collection: "Wallets", insert: 0, update: 0, replace: 0, delete: 0 },
      { collection: "a.b-c_d", insert: 1, update: 0, replace: 0, delete: 0 },
      { collection: "users", insert: 3, update: 5, replace: 2, delete: 1 },
    ],
  });
  assert.equal(countSkippedNamespaces(counts), 0);
  assert.deepEqual(parseEvidenceFile(JSON.stringify(record)), { kind: "coverage", record });
});

test("buildCoverage skips and counts the names the tracker could not print, and caps a count at the largest safe integer", () => {
  const counts = [
    { ns: "gogocash.ok", op: "insert", events: 2n ** 60n },
    { ns: "gogocash.has space", op: "insert", events: 1n },
    { ns: "gogocash.ünïcode", op: "update", events: 1n },
    { ns: `gogocash.${"x".repeat(121)}`, op: "delete", events: 1n },
    { ns: "nodatabase", op: "insert", events: 1n },
    { ns: "gogocash.", op: "insert", events: 1n },
    { ns: ".nodb", op: "insert", events: 1n },
  ] as const;
  const record = buildCoverage({ environment: "production", counts });
  assert.deepEqual(record.collections, [
    { collection: "ok", insert: Number.MAX_SAFE_INTEGER, update: 0, replace: 0, delete: 0 },
  ]);
  assert.equal(countSkippedNamespaces(counts), 6);
  assert.equal(parseEvidenceFile(JSON.stringify(record)).kind, "coverage");
  // An empty stream is still a valid file: no collection observed yet.
  const empty = buildCoverage({ environment: "production", counts: [] });
  assert.deepEqual(empty.collections, []);
  assert.equal(parseEvidenceFile(JSON.stringify(empty)).kind, "coverage");
});

test("the same collection from two databases is one row, so the tracker never sees a duplicate", () => {
  const record = buildCoverage({
    environment: "preview",
    counts: [
      { ns: "one.users", op: "insert", events: 1n },
      { ns: "two.users", op: "insert", events: 2n },
    ],
  });
  assert.deepEqual(record.collections, [{ collection: "users", insert: 3, update: 0, replace: 0, delete: 0 }]);
  assert.equal(parseEvidenceFile(JSON.stringify(record)).kind, "coverage");
});

test("records refuse what the tracker would refuse, with value-free codes", () => {
  const metrics = {
    environment: "preview" as const,
    exportedAt: AT,
    deadLetters: 0,
    namespacesWithoutImages: 0,
    unresolvedUnmappedEvents: 0,
  };
  assertEvidenceError(() => buildBridgeMetrics({ ...metrics, environment: "staging" as "preview" }), "environment-invalid");
  assertEvidenceError(() => buildBridgeMetrics({ ...metrics, exportedAt: new Date(Number.NaN) }), "exported-at-invalid");
  assertEvidenceError(() => buildBridgeMetrics({ ...metrics, exportedAt: new Date(-1) }), "exported-at-invalid");
  assertEvidenceError(() => buildBridgeMetrics({ ...metrics, exportedAt: new Date(Date.UTC(10000, 0, 1)) }), "exported-at-invalid");
  assertEvidenceError(() => buildBridgeMetrics({ ...metrics, deadLetters: -1 }), "count-invalid");
  assertEvidenceError(() => buildBridgeMetrics({ ...metrics, deadLetters: 0.5 }), "count-invalid");
  assertEvidenceError(() => buildBridgeMetrics({ ...metrics, deadLetters: Number.MAX_SAFE_INTEGER + 1 }), "count-invalid");
  assertEvidenceError(() => buildBridgeMetrics({ ...metrics, unresolvedUnmappedEvents: -1n }), "count-invalid");
  assertEvidenceError(
    () => buildCoverage({ environment: "preview", counts: [{ ns: "d.c", op: "upsert" as "insert", events: 1n }] }),
    "op-invalid",
  );
  assertEvidenceError(
    () => buildCoverage({ environment: "preview", counts: [{ ns: "d.c", op: "insert", events: -1n }] }),
    "count-invalid",
  );
});

test("evidence file names are fixed, plain kebab case and printable by the tracker", () => {
  assert.equal(evidenceFileName("bridgeMetrics", "production"), "bridge-metrics-production.json");
  assert.equal(evidenceFileName("coverage", "preview"), "coverage-stream-preview.json");
  for (const name of ["bridge-metrics-production.json", "coverage-stream-preview.json"]) {
    assert.equal(isPrintableEvidenceName(name), true, name);
  }
  for (const name of [
    "Bridge-metrics.json",
    "bridge_metrics.json",
    "bridge-metrics.txt",
    "night-65a0000000a1.json",
    "../escape.json",
    "a/b.json",
    "-lead.json",
    "",
  ]) {
    assert.equal(isPrintableEvidenceName(name), false, name);
  }
});

// ----------------------------------------------------------------- writing

test("writeEvidenceFiles replaces each file atomically with mode 0600 and leaves no temporary file", async () => {
  await withDir(async (dir) => {
    const first = buildCoverage({ environment: "preview", counts: [{ ns: "d.c", op: "insert", events: 1n }] });
    const second = buildCoverage({ environment: "preview", counts: [{ ns: "d.c", op: "insert", events: 4n }] });
    const name = evidenceFileName("coverage", "preview");
    await writeEvidenceFiles(dir, [{ name, record: first }]);
    await writeEvidenceFiles(dir, [{ name, record: second }]);
    // One cumulative file, replaced: the tracker adds up every coverage file.
    assert.deepEqual(readdirSync(dir), [name]);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, name), "utf8")), second);
    assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
  });
});

test("writeEvidenceFiles refuses an unprintable name or an oversized record before anything is replaced", async () => {
  await withDir(async (dir) => {
    const kept = join(dir, "bridge-metrics-preview.json");
    writeFileSync(kept, "{}");
    const record = buildBridgeMetrics({
      environment: "preview",
      exportedAt: AT,
      deadLetters: 0,
      namespacesWithoutImages: 0,
      unresolvedUnmappedEvents: 0,
    });
    await assert.rejects(
      writeEvidenceFiles(dir, [
        { name: "bridge-metrics-preview.json", record },
        { name: "Not-Plain.json", record },
      ]),
      (error: unknown) => error instanceof EvidenceError && error.code === "name-unprintable",
    );
    const huge = { schema: "d4-coverage/v1", padding: "x".repeat(1024 * 1024) };
    await assert.rejects(
      writeEvidenceFiles(dir, [
        { name: "bridge-metrics-preview.json", record },
        { name: "coverage-stream-preview.json", record: huge },
      ]),
      (error: unknown) => error instanceof EvidenceError && error.code === "too-large",
    );
    assert.deepEqual(readdirSync(dir), ["bridge-metrics-preview.json"]);
    assert.equal(readFileSync(kept, "utf8"), "{}");
  });
});

// -------------------------------------------------------------- collection

test("collectBridgeCounts: null before init, then the state, the unmapped count and the stream counts, read-only", async () => {
  await withPglite(async (sql) => {
    // No sync schema at all, then a schema with no checkpoint row.
    assert.equal(await collectBridgeCounts(sql), null);
    await applySyncSchema(sql);
    assert.equal(await collectBridgeCounts(sql), null);

    await createCheckpointStore(sql).init({ startAt: START, t0: T0 });
    const applier = createApplier({ sql, registry: testRegistry() });
    await applier.apply(
      groupOf(
        ct(10),
        1,
        [deleteOf(RAW_NS, ID_A)],
        [{ operationType: "create", ns: RAW_NS }],
        [
          { ns: RAW_NS, op: "delete", events: 1 },
          { ns: RAW_NS, op: "insert", events: 2 },
        ],
      ),
    );

    const log: string[] = [];
    const recording: SqlClient = {
      query: (text, params) => {
        log.push(text);
        return sql.query(text, params);
      },
      transaction: (fn) =>
        sql.transaction((tx) =>
          fn({
            query: (text, params) => {
              log.push(text);
              return tx.query(text, params);
            },
          }),
        ),
    };
    const counts = await collectBridgeCounts(recording);
    assert.deepEqual(counts, {
      state: "STREAMING",
      deadLetters: 0,
      unresolvedUnmappedEvents: 1n,
      streamCounts: [
        { ns: RAW_NS, op: "delete", events: 1n },
        { ns: RAW_NS, op: "insert", events: 2n },
      ],
    });
    assert.match(log[0]!, /^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY$/);
    for (const text of log) assert.doesNotMatch(text, /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i);

    await createCheckpointStore(sql).markHalted("sql-error");
    assert.equal((await collectBridgeCounts(sql))!.deadLetters, 1);
    assert.equal((await collectBridgeCounts(sql))!.state, "HALTED");
  });
});

test("countNamespacesWithoutImages counts collections without changeStreamPreAndPostImages, never system ones", async () => {
  const calls: unknown[][] = [];
  const lister: CollectionLister = {
    listCollections: (...args: unknown[]) => {
      calls.push(args);
      return {
        toArray: async () => [
          { name: "with_images", type: "collection", options: { changeStreamPreAndPostImages: { enabled: true } } },
          { name: "images_off", type: "collection", options: { changeStreamPreAndPostImages: { enabled: false } } },
          { name: "no_options", type: "collection" },
          { name: "empty_options", type: "collection", options: {} },
          { name: "truthy_not_true", type: "collection", options: { changeStreamPreAndPostImages: { enabled: 1 } } },
          { name: "system.profile", type: "collection", options: {} },
          { name: "system.js", type: "collection" },
        ],
      };
    },
  } as CollectionLister;
  assert.equal(await countNamespacesWithoutImages(lister), 4);
  assert.deepEqual(calls, [[{ type: "collection" }, { nameOnly: false }]]);

  const malformed: CollectionLister = {
    listCollections: () => ({ toArray: async () => [{ name: 7 }] }),
  } as unknown as CollectionLister;
  await assert.rejects(countNamespacesWithoutImages(malformed), (error: unknown) =>
    error instanceof EvidenceError && error.code === "scan-malformed",
  );
});

// --------------------------------------------------------- the tracker read

test("the exported files are read by the tracker: both kinds, nothing ignored, plain names", async () => {
  await withPglite(async (sql) => {
    await applySyncSchema(sql);
    await createCheckpointStore(sql).init({ startAt: START, t0: T0 });
    const applier = createApplier({ sql, registry: testRegistry() });
    await applier.apply(
      groupOf(ct(10), 1, [deleteOf(RAW_NS, ID_A)], [], [{ ns: RAW_NS, op: "delete", events: 3 }]),
    );
    await applier.apply(groupOf(ct(11), 2, [deleteOf(RAW_NS, ID_A)], [], [{ ns: RAW_NS, op: "update", events: 4 }]));

    const counts = (await collectBridgeCounts(sql))!;
    const metrics = buildBridgeMetrics({
      environment: "production",
      exportedAt: AT,
      deadLetters: counts.deadLetters,
      namespacesWithoutImages: 0,
      unresolvedUnmappedEvents: counts.unresolvedUnmappedEvents,
    });
    const coverage = buildCoverage({ environment: "production", counts: counts.streamCounts });
    assert.deepEqual(coverage.collections, [
      { collection: "no_contract_here", insert: 0, update: 4, replace: 0, delete: 3 },
    ]);

    await withDir(async (dir) => {
      await writeEvidenceFiles(dir, [
        { name: evidenceFileName("bridgeMetrics", "production"), record: metrics },
        { name: evidenceFileName("coverage", "production"), record: coverage },
      ]);
      const parsedMetrics = parseEvidenceFile(readFileSync(join(dir, "bridge-metrics-production.json"), "utf8"));
      assert.deepEqual(parsedMetrics, { kind: "bridgeMetrics", record: metrics });
      const parsedCoverage = parseEvidenceFile(readFileSync(join(dir, "coverage-stream-production.json"), "utf8"));
      assert.deepEqual(parsedCoverage, { kind: "coverage", record: coverage });

      const evidence = readEvidence({ dir });
      assert.deepEqual(evidence.ignored, []);
      assert.deepEqual(evidence.unreadableNights, []);
      assert.deepEqual(evidence.compareNights, []);
      assert.deepEqual(evidence.bridgeMetrics, [{ file: "bridge-metrics-production.json", record: metrics }]);
      assert.deepEqual(evidence.coverage, [{ file: "coverage-stream-production.json", record: coverage }]);
    });
  });
});
