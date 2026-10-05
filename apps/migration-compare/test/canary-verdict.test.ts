import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { canaryKey, MANIFEST_FORMAT, type CanaryEntry, type CanaryManifest } from "../src/canary/manifest.ts";
import { verdictOf, type Verdict } from "../src/canary/verdict.ts";
import type { CompareDiff, CompareReport, CompareRun } from "../src/compare/run-compare.ts";

// A stand-in for the run's HMAC: a fixed test key, so ids are reproducible.
const idOfKey = (key: Uint8Array) =>
  `hmac:${createHmac("sha256", "verdict-test-key").update(key).digest("hex")}`;

const NS = "gogocash.sync_canary";
const A = `objectId:${"65".padEnd(24, "0")}`;
const B = `objectId:${"66".padEnd(24, "0")}`;
const C = "string:63616e617279";

const entry = (id: string, over: Partial<CanaryEntry> = {}): CanaryEntry => ({
  ns: NS,
  id,
  target: "raw",
  path: "v",
  kind: "value",
  ...over,
});
const diffOf = (e: CanaryEntry, over: Partial<CompareDiff> = {}): CompareDiff => ({
  ns: e.ns,
  id: idOfKey(canaryKey(e.id)),
  target: e.target,
  path: e.path,
  kind: e.kind as CompareDiff["kind"],
  window: "exact",
  ...over,
});

const PLANNED = [entry(A), entry(B, { path: "", kind: "missing-in-target" })];
const MANIFEST: CanaryManifest = {
  format: MANIFEST_FORMAT,
  night: "2026-10-02",
  archiveKey: "mongo/gogocash-production-2026-10-02T190000Z.archive.gz",
  createdAt: "2026-10-02T18:30:00.000Z",
  entries: PLANNED,
};

function reportOf(
  over: { complete?: boolean; truncated?: boolean; unresolved?: number; rawBytesDiffer?: number } = {},
): CompareReport {
  return {
    relation: "v1",
    database: "gogocash",
    t0: { t: 200, i: 1 },
    t0_observed: { t: 200, i: 1 },
    disposition: "none",
    typed: "not-checked",
    documents: 10,
    other_database_documents: 0,
    excluded: 0,
    checked: 10,
    equal: 8,
    raw_bytes_differ: over.rawBytesDiffer ?? 0,
    window: {
      entries: 1,
      touched: 0,
      inserted: 0,
      deleted: 0,
      unresolved: over.unresolved ?? 0,
      unresolved_namespaces: 0,
      broken_transactions: 0,
      open_transactions: 0,
      overflow: false,
      deltas: 0,
      deltas_applied: 0,
      deltas_without_pre_image: 0,
      deltas_refused: 0,
    },
    extras: 0,
    rows_after_t0: 0,
    diff_count: 2,
    diffs_truncated: over.truncated ?? false,
    namespaces: [],
    complete: over.complete ?? true,
  };
}

const judge = (
  diffs: readonly CompareDiff[],
  manifest: CanaryManifest | null = MANIFEST,
  over: Parameters<typeof reportOf>[0] = {},
): Verdict => verdictOf({ report: reportOf(over), diffs, idOfKey } satisfies Pick<CompareRun, "report" | "diffs" | "idOfKey">, manifest);

const EXACT = PLANNED.map((e) => diffOf(e));
const UNPLANNED = diffOf(entry(C));

test("a diff set equal to the manifest is COUNTING", () => {
  assert.deepEqual(judge(EXACT), {
    kind: "COUNTING",
    reasons: [],
    planned: 2,
    found: 2,
    missed: 0,
    unplanned: 0,
    unresolved: 0,
  });
  // Order does not matter, and a repeated diff is the same tuple.
  assert.equal(judge([EXACT[1]!, EXACT[0]!, EXACT[0]!]).kind, "COUNTING");
});

test("one unplanned diff is FAIL", () => {
  const verdict = judge([...EXACT, UNPLANNED]);
  assert.equal(verdict.kind, "FAIL");
  assert.deepEqual(verdict.reasons, ["unplanned-diff"]);
  assert.equal(verdict.unplanned, 1);
  // A diff with no id (a malformed document) is never planned.
  assert.equal(judge([...EXACT, { ...UNPLANNED, id: null, kind: "malformed", path: "" }]).kind, "FAIL");
});

test("a missed canary is VOID missed-canary", () => {
  const verdict = judge([EXACT[0]!]);
  assert.equal(verdict.kind, "VOID");
  assert.deepEqual(verdict.reasons, ["missed-canary"]);
  assert.equal(verdict.found, 1);
  assert.equal(verdict.missed, 1);
});

test("a missed canary and an unplanned diff is FAIL with both reasons", () => {
  const verdict = judge([EXACT[0]!, UNPLANNED]);
  assert.equal(verdict.kind, "FAIL");
  assert.deepEqual(verdict.reasons, ["unplanned-diff", "missed-canary"]);
});

test("an unresolved-window diff alone, or the report's unresolved count, is VOID window-unresolved", () => {
  const unresolved = diffOf(entry(C, { path: "", kind: "unresolved" as CanaryEntry["kind"] }), { window: "unresolved" });
  const verdict = judge([...EXACT, unresolved], MANIFEST, { unresolved: 1 });
  assert.equal(verdict.kind, "VOID");
  assert.deepEqual(verdict.reasons, ["window-unresolved"]);
  assert.equal(verdict.unresolved, 1);
  assert.equal(verdict.unplanned, 0);
  // A truncated list may have dropped the diff; the count alone still voids.
  assert.equal(judge(EXACT, MANIFEST, { unresolved: 3 }).kind, "VOID");
  // An unresolved diff never stands in for the canary it shadows.
  const shadow = diffOf(PLANNED[0]!, { window: "unresolved" });
  assert.deepEqual(judge([shadow, EXACT[1]!], MANIFEST, { unresolved: 1 }).reasons, ["missed-canary", "window-unresolved"]);
});

test("an incomplete run is VOID incomplete, even with an unplanned diff", () => {
  const verdict = judge([...EXACT, UNPLANNED], MANIFEST, { complete: false });
  assert.equal(verdict.kind, "VOID");
  assert.deepEqual(verdict.reasons, ["incomplete", "unplanned-diff"]);
});

test("a truncated diff list is FAIL", () => {
  const verdict = judge(EXACT, MANIFEST, { truncated: true });
  assert.equal(verdict.kind, "FAIL");
  assert.deepEqual(verdict.reasons, ["diffs-truncated"]);
});

test("a null manifest: VOID manifest-invalid with no diff, FAIL with one", () => {
  assert.deepEqual(judge([], null), {
    kind: "VOID",
    reasons: ["manifest-invalid"],
    planned: 0,
    found: 0,
    missed: 0,
    unplanned: 0,
    unresolved: 0,
  });
  const verdict = judge(EXACT, null);
  assert.equal(verdict.kind, "FAIL");
  assert.deepEqual(verdict.reasons, ["unplanned-diff", "manifest-invalid"]);
  assert.equal(verdict.unplanned, 2);
});

test("a target, path, kind or namespace mismatch is one unplanned diff plus one missed canary", () => {
  for (const changed of [
    { target: "typed" as const },
    { path: "w" },
    { kind: "type" as const },
    { ns: "app.sync_canary" },
    { id: idOfKey(canaryKey(C)) },
  ]) {
    const verdict = judge([{ ...EXACT[0]!, ...changed }, EXACT[1]!]);
    assert.equal(verdict.kind, "FAIL", JSON.stringify(changed));
    assert.equal(verdict.unplanned, 1);
    assert.equal(verdict.missed, 1);
    assert.deepEqual(verdict.reasons, ["unplanned-diff", "missed-canary"]);
  }
});

test("a raw.docs row v1-equal to the truth but not byte-exact is FAIL raw-bytes-differ (I2)", () => {
  const verdict = judge(EXACT, MANIFEST, { rawBytesDiffer: 1 });
  assert.equal(verdict.kind, "FAIL");
  assert.deepEqual(verdict.reasons, ["raw-bytes-differ"]);
  assert.equal(verdict.unplanned, 0);
  // An incomplete run is still VOID first; the reason is still listed.
  const incomplete = judge(EXACT, MANIFEST, { rawBytesDiffer: 2, complete: false });
  assert.equal(incomplete.kind, "VOID");
  assert.deepEqual(incomplete.reasons, ["incomplete", "raw-bytes-differ"]);
  // It outranks the VOID reasons: a byte difference is a defect, not a blind spot.
  const missed = judge([EXACT[0]!], MANIFEST, { rawBytesDiffer: 1, unresolved: 1 });
  assert.equal(missed.kind, "FAIL");
  assert.deepEqual(missed.reasons, ["raw-bytes-differ", "missed-canary", "window-unresolved"]);
});
