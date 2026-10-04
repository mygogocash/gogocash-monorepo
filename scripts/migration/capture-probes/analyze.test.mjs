// Contract for the pure capture-probe analyzers (#3045, plan §14.2-A).
//
// The probes run against a throwaway replica set; these analyzers decide
// whether what the probe captured is a PASS. They see event metadata only
// (operation type, namespace, clusterTime, hashed lsid and documentKey,
// txnNumber, splitEvent, top-level field names), never a document value.
// Every fixture is synthetic. Nothing here needs Mongo or Docker.
import assert from "node:assert/strict";
import test from "node:test";

import {
  checkGroupContiguity,
  checkOplogBounds,
  checkReplay,
  classifyDumpWindow,
  classifyStraddle,
  clusterTimeStats,
  countRules,
  eventKey,
  fieldEnum,
  groupEvents,
  parseArchiveMeta,
  rangesInterleave,
  reassembleSplit,
  sharedClusterTimes,
  shaLabel,
  tightenedBoundFlagged,
  tsCompare,
  tsKey,
  valueSetLabel,
} from "./analyze.mjs";

const ts = (t, i) => ({ t, i });
let seq = 0;
/** A transaction (or retryable-write) event: carries lsid and txnNumber. */
const txn = (lsid, txnNumber, ct, extra = {}) => ({
  seq: seq++,
  batch: 0,
  op: "insert",
  coll: "a",
  ct,
  lsid,
  txn: String(txnNumber),
  split: null,
  fields: ["_id", "operationType", "clusterTime", "ns", "documentKey"],
  ...extra,
});
/** A batched or plain write without a session: grouped by clusterTime. */
const bare = (ct, extra = {}) => txn(null, null, ct, { txn: null, ...extra });

test("timestamps compare by seconds, then increment", () => {
  assert.equal(tsCompare(ts(5, 1), ts(5, 1)), 0);
  assert.equal(tsCompare(ts(5, 1), ts(5, 2)), -1);
  assert.equal(tsCompare(ts(6, 0), ts(5, 9)), 1);
  assert.equal(tsKey(ts(5, 2)), "5:2");
});

test("events with an lsid key by (lsid, txnNumber); the rest by clusterTime", () => {
  assert.equal(eventKey(txn("L1", 3, ts(9, 1))), "txn:L1:3");
  assert.equal(eventKey(bare(ts(9, 4))), "ct:9:4");
});

test("(a) a transaction interleaved with another is flagged", () => {
  const stream = [
    txn("L1", 1, ts(10, 1)),
    txn("L2", 1, ts(10, 2)),
    txn("L1", 1, ts(10, 1)),
  ];
  const result = checkGroupContiguity(stream);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.findings.map((f) => [f.rule, f.key]),
    [["interleaved", "txn:L1:1"]],
  );
});

test("(a) contiguous transactions pass and their op counts are checked", () => {
  const stream = [
    txn("L1", 1, ts(10, 1)),
    txn("L1", 1, ts(10, 1)),
    txn("L1", 1, ts(10, 1)),
    bare(ts(10, 2)),
    txn("L2", 4, ts(10, 3)),
    txn("L2", 4, ts(10, 3)),
  ];
  const expected = new Map([
    ["txn:L1:1", 3],
    ["txn:L2:4", 2],
  ]);
  assert.deepEqual(checkGroupContiguity(stream, { expected }), {
    ok: true,
    findings: [],
  });

  const short = new Map([
    ["txn:L1:1", 4],
    ["txn:L2:4", 2],
    ["txn:L3:1", 1],
  ]);
  const result = checkGroupContiguity(stream, { expected: short });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.findings.map((f) => [f.rule, f.key]).sort(),
    [
      ["count-mismatch", "txn:L1:1"],
      ["missing-group", "txn:L3:1"],
    ],
  );
});

test("(b) non-lsid events group by identical clusterTime across a getMore boundary", () => {
  const first = bare(ts(20, 7), { batch: 1, op: "delete" });
  const second = bare(ts(20, 7), { batch: 2, op: "delete" });
  const third = bare(ts(20, 8), { batch: 2, op: "delete" });
  const groups = groupEvents([first, second, third]);
  assert.deepEqual(
    groups.map((g) => [g.key, g.kind, g.events.length]),
    [
      ["ct:20:7", "clusterTime", 2],
      ["ct:20:8", "clusterTime", 1],
    ],
  );
  assert.deepEqual(groups[0].maxCt, ts(20, 7));
  assert.equal(checkGroupContiguity([first, second, third]).ok, true);
});

test("(b) a group a consumer closed at a getMore boundary is flagged", () => {
  const first = bare(ts(20, 7), { batch: 1 });
  const second = bare(ts(20, 7), { batch: 2 });
  const result = checkGroupContiguity([first, second], {
    closedGroups: [[first], [second]],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.findings.map((f) => [f.rule, f.key]),
    [["closed-at-getmore", "ct:20:7"]],
  );

  const within = bare(ts(21, 1), { batch: 3 });
  const sibling = bare(ts(21, 1), { batch: 3 });
  const split = checkGroupContiguity([within, sibling], {
    closedGroups: [[within], [sibling]],
  });
  assert.deepEqual(
    split.findings.map((f) => f.rule),
    ["split-group"],
  );
});

const fragment = (n, of, fields, extra = {}) => ({
  _id: { _data: `token-${n}` },
  splitEvent: { fragment: n, of },
  ...Object.fromEntries(fields.map((f) => [f, `${f}-value`])),
  ...extra,
});

test("(c) split fragments reassemble into one event", () => {
  const result = reassembleSplit([
    fragment(1, 2, ["operationType", "updateDescription"]),
    fragment(2, 2, ["fullDocument"]),
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(Object.keys(result.event).sort(), [
    "_id",
    "fullDocument",
    "operationType",
    "updateDescription",
  ]);
  // The resume point of a reassembled event is its last fragment's token.
  assert.deepEqual(result.event._id, { _data: "token-2" });
  assert.equal(result.event.splitEvent, undefined);
});

test("(c) a missing fragment is rejected", () => {
  const result = reassembleSplit([
    fragment(1, 3, ["operationType"]),
    fragment(3, 3, ["fullDocument"]),
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.event, null);
  assert.ok(result.findings.some((f) => f.rule === "missing-fragment"));
});

test("(c) out-of-order fragments are rejected", () => {
  const result = reassembleSplit([
    fragment(2, 2, ["fullDocument"]),
    fragment(1, 2, ["operationType"]),
  ]);
  assert.equal(result.ok, false);
  assert.ok(result.findings.some((f) => f.rule === "out-of-order"));
});

test("(c) fragments disagreeing on `of` are rejected", () => {
  const result = reassembleSplit([
    fragment(1, 2, ["operationType"]),
    fragment(2, 3, ["fullDocument"]),
  ]);
  assert.equal(result.ok, false);
  assert.ok(result.findings.some((f) => f.rule === "of-mismatch"));
});

test("(c) a top-level field delivered twice, or no fragments, is rejected", () => {
  const twice = reassembleSplit([
    fragment(1, 2, ["operationType", "fullDocument"]),
    fragment(2, 2, ["fullDocument"]),
  ]);
  assert.equal(twice.ok, false);
  assert.ok(twice.findings.some((f) => f.rule === "duplicate-field"));
  const none = reassembleSplit([]);
  assert.equal(none.ok, false);
  assert.ok(none.findings.some((f) => f.rule === "no-fragments"));
  const unsplit = reassembleSplit([{ _id: { _data: "t" }, operationType: "update" }]);
  assert.equal(unsplit.ok, false);
  assert.ok(unsplit.findings.some((f) => f.rule === "not-a-fragment"));
});

test("(d) a write missing from the scan with ts before the first oplog ts is flagged", () => {
  const writes = [
    { id: "w1", ts: ts(100, 1) }, // in the scan
    { id: "w2", ts: ts(99, 5) }, // NOT in the scan and before first: lost
    { id: "w3", ts: ts(101, 0) }, // NOT in the scan but replayed by the oplog
    { id: "w4", ts: ts(130, 0) }, // NOT in the scan, after last: the stream's job
  ];
  const result = checkOplogBounds(writes, new Set(["w1"]), ts(100, 0), ts(120, 0));
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.findings.map((f) => [f.rule, f.id]),
    [["missing-before-first", "w2"]],
  );

  assert.deepEqual(
    checkOplogBounds(writes.slice(2), new Set(), ts(100, 0), ts(120, 0)),
    { ok: true, findings: [] },
  );
  const inverted = checkOplogBounds([], new Set(), ts(120, 0), ts(100, 0));
  assert.equal(inverted.ok, false);
  assert.deepEqual(inverted.findings.map((f) => f.rule), ["inverted-bounds"]);
});

test("a straddling transaction emits all or nothing, and all exactly when start <= its max clusterTime", () => {
  const group = { size: 12, maxCt: ts(50, 3) };
  const sound = classifyStraddle(
    [
      { label: "first-entry", start: ts(50, 1), emitted: 12 },
      { label: "commit", start: ts(50, 3), emitted: 12 },
      { label: "commit+1", start: ts(50, 4), emitted: 0 },
    ],
    group,
  );
  assert.equal(sound.ok, true);
  assert.deepEqual(
    sound.outcomes.map((o) => [o.label, o.outcome, o.expected]),
    [
      ["first-entry", "all", "all"],
      ["commit", "all", "all"],
      ["commit+1", "none", "none"],
    ],
  );

  const partial = classifyStraddle(
    [{ label: "middle-entry", start: ts(50, 2), emitted: 7 }],
    group,
  );
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.findings.map((f) => f.rule), ["partial-group"]);

  const skipped = classifyStraddle(
    [{ label: "first-entry", start: ts(50, 1), emitted: 0 }],
    group,
  );
  assert.equal(skipped.ok, false);
  assert.deepEqual(skipped.findings.map((f) => f.rule), ["bound-violated"]);
});

test("clusterTime statistics count shared timestamps and metadata presence", () => {
  const events = [
    bare(ts(30, 1)),
    bare(ts(30, 1)),
    bare(ts(30, 1)),
    bare(ts(30, 2)),
    txn("L9", 2, ts(30, 3), { txnOpIndex: true }),
  ];
  assert.deepEqual(clusterTimeStats(events), {
    events: 5,
    distinctClusterTimes: 3,
    maxEventsPerClusterTime: 3,
    withLsid: 1,
    withTxnNumber: 1,
    withTxnOpIndex: 1,
  });
});

test("a clusterTime shared by two namespaces is reported; interleaving is detected", () => {
  const a1 = bare(ts(40, 1), { coll: "a" });
  const a2 = bare(ts(40, 3), { coll: "a" });
  const b1 = bare(ts(40, 2), { coll: "b" });
  assert.deepEqual(sharedClusterTimes([a1, a2, b1]), []);
  assert.equal(rangesInterleave([a1, b1, a2], "a", "b"), true);
  assert.equal(rangesInterleave([a1, a2, b1], "a", "b"), false);

  const merged = bare(ts(40, 3), { coll: "b" });
  assert.deepEqual(sharedClusterTimes([a1, a2, b1, merged]), [
    { ct: "40:3", owners: ["a", "b"] },
  ]);
});

test("findings reduce to per-rule counts, which carry no keys", () => {
  assert.deepEqual(
    countRules([
      { rule: "interleaved", key: "txn:L1:1" },
      { rule: "interleaved", key: "txn:L2:1" },
      { rule: "missing-group", key: "txn:L3:1" },
    ]),
    { interleaved: 2, "missing-group": 1 },
  );
});

test("a payload label comes from the SHA comparison alone: match, absent or mismatch", () => {
  const written = "a".repeat(64);
  assert.equal(shaLabel(written, written), "match");
  assert.equal(shaLabel(null, written), "absent");
  assert.equal(shaLabel(undefined, written), "absent");
  assert.equal(shaLabel("b".repeat(64), written), "mismatch");
});

test("top-level field names reduce to a sorted enum; an unknown name is `other`", () => {
  assert.equal(
    fieldEnum(["updateDescription", "splitEvent", "_id"]),
    "_id+splitEvent+updateDescription",
  );
  assert.equal(fieldEnum(["ns", "ns", "operationType"]), "ns+operationType");
  // A field name the enum does not know never reaches a cell verbatim.
  assert.equal(fieldEnum(["_id", "canary650f1c2e"]), "_id+other");
  assert.equal(fieldEnum([]), "none");
});

test("a set of per-entry values reduces to a label; missing values read `absent`", () => {
  assert.equal(valueSetLabel([1, 1, 1]), "1");
  assert.equal(valueSetLabel([null, undefined, null]), "absent");
  assert.equal(valueSetLabel([1, null]), "1+absent");
  assert.equal(valueSetLabel([true, true]), "present");
  assert.equal(valueSetLabel([true, false]), "present+absent");
  assert.equal(valueSetLabel([]), "none");
  // Only small integers and flags are labels; anything else is refused.
  assert.throws(() => valueSetLabel(["650f1c2e9b1e8a0012345678"]), /value-set/);
});

// Probe 6: a dump under write load. The archive's oplog section is
// [first, last]; plan §6.1 starts the stream at first and takes T0 = last.
// Writes are inserts read from the source oplog: { id, ts }.
const dumpWrites = [
  { id: "s1", ts: ts(90, 1) }, // seeded before the dump: scanned
  { id: "w1", ts: ts(100, 0) }, // at first, scanned
  { id: "w2", ts: ts(105, 2) }, // in the window, missed by the scan
  { id: "w3", ts: ts(110, 0) }, // in the window, missed by the scan
  { id: "w4", ts: ts(115, 0) }, // in the window, scanned
  { id: "w5", ts: ts(120, 0) }, // at last, missed by the scan
  { id: "w6", ts: ts(121, 0) }, // after last: the stream's job
  { id: "w7", ts: ts(130, 4) }, // after last
];
const dumpScanned = new Set(["s1", "w1", "w4"]);

test("probe 6: every write is placed against the dump's oplog bounds", () => {
  const window = classifyDumpWindow(dumpWrites, dumpScanned, ts(100, 0), ts(120, 0));
  assert.equal(window.ok, true);
  assert.deepEqual(window.findings, []);
  assert.deepEqual(window.counts, {
    writes: 8,
    scanned: 3,
    missingBeforeFirst: 0,
    inWindowMissing: 3,
    inWindowScanned: 2,
    afterLast: 2,
    scannedAfterLast: 0,
  });
  // The earliest in-window write the scan missed anchors the tightened-bound control.
  assert.deepEqual(window.earliestInWindowMissing, ts(105, 2));

  // A missing write before first is counted here and flagged by checkOplogBounds.
  const lost = [...dumpWrites, { id: "w0", ts: ts(99, 9) }];
  const counted = classifyDumpWindow(lost, dumpScanned, ts(100, 0), ts(120, 0));
  assert.equal(counted.counts.missingBeforeFirst, 1);
  assert.equal(countRules(checkOplogBounds(lost, dumpScanned, ts(100, 0), ts(120, 0)).findings)["missing-before-first"], 1);
});

test("probe 6: a scanned write after last means the snapshot is not a point at T0", () => {
  const window = classifyDumpWindow(dumpWrites, new Set([...dumpScanned, "w6"]), ts(100, 0), ts(120, 0));
  assert.equal(window.ok, false);
  assert.deepEqual(countRules(window.findings), { "scanned-after-last": 1 });
  assert.equal(window.counts.scannedAfterLast, 1);
  assert.equal(window.counts.afterLast, 2);
});

test("probe 6: a scanned id the write list lacks makes the window untrustworthy", () => {
  const window = classifyDumpWindow(dumpWrites, new Set([...dumpScanned, "ghost"]), ts(100, 0), ts(120, 0));
  assert.equal(window.ok, false);
  assert.deepEqual(countRules(window.findings), { "scanned-not-written": 1 });
});

test("probe 6: inverted bounds are refused, and no in-window miss leaves nothing to anchor", () => {
  const inverted = classifyDumpWindow(dumpWrites, dumpScanned, ts(120, 0), ts(100, 0));
  assert.equal(inverted.ok, false);
  assert.deepEqual(inverted.findings.map((f) => f.rule), ["inverted-bounds"]);
  const allScanned = classifyDumpWindow(
    dumpWrites,
    new Set(dumpWrites.map((write) => write.id)),
    ts(100, 0),
    ts(130, 4),
  );
  assert.equal(allScanned.counts.inWindowMissing, 0);
  assert.equal(allScanned.earliestInWindowMissing, null);
});

test("probe 6: the bound check flags a first ts moved just past the earliest in-window miss", () => {
  const window = classifyDumpWindow(dumpWrites, dumpScanned, ts(100, 0), ts(120, 0));
  assert.equal(tightenedBoundFlagged(dumpWrites, dumpScanned, window.earliestInWindowMissing, ts(120, 0)), true);
  // Anchored on the last ts itself, the moved bound passes last: still flagged.
  const atLast = [{ id: "x", ts: ts(120, 0) }];
  assert.equal(tightenedBoundFlagged(atLast, new Set(), ts(120, 0), ts(120, 0)), true);
  // Nothing missing in the window: nothing to flag, so the control does not fire.
  assert.equal(tightenedBoundFlagged(dumpWrites, dumpScanned, null, ts(120, 0)), false);
});

/** id → content hash for the given writes, optionally overridden. */
const hashes = (ids, overrides = {}) => new Map(ids.map((id) => [id, overrides[id] ?? `h-${id}`]));
const upToLast = ["s1", "w1", "w2", "w3", "w4", "w5"];
const everyWrite = [...upToLast, "w6", "w7"];

test("probe 6: restore plus replay equals exactly the writes at or before last, byte for byte", () => {
  const result = checkReplay({
    writes: dumpWrites,
    restored: hashes(upToLast),
    expected: hashes(everyWrite),
    last: ts(120, 0),
  });
  assert.deepEqual(result, { ok: true, findings: [], counts: { atOrBeforeLast: 6, restored: 6 } });
});

test("probe 6: replay findings name lost, late, changed and unknown documents", () => {
  const last = ts(120, 0);
  const expected = hashes(everyWrite);
  const rules = (restored) =>
    countRules(checkReplay({ writes: dumpWrites, restored, expected, last }).findings);

  assert.deepEqual(rules(hashes(upToLast.filter((id) => id !== "w3"))), { "lost-at-or-before-last": 1 });
  assert.deepEqual(rules(hashes([...upToLast, "w6"])), { "present-after-last": 1 });
  assert.deepEqual(rules(hashes(upToLast, { w2: "h-other" })), { "content-mismatch": 1 });
  assert.deepEqual(rules(hashes([...upToLast, "ghost"])), { "unexpected-doc": 1 });
  // A restored write with no source document to compare against is a mismatch, not a pass.
  const noSource = checkReplay({
    writes: dumpWrites,
    restored: hashes(upToLast),
    expected: hashes(everyWrite.filter((id) => id !== "w4")),
    last,
  });
  assert.deepEqual(countRules(noSource.findings), { "content-mismatch": 1 });
});

const archiveMeta = (overrides = {}) =>
  JSON.stringify({
    schema: "archive-meta/v1",
    format_version: "0.1",
    server_version: "8.0.28",
    tool_version: "100.12.2",
    concurrent_collections: 4,
    bytes_compressed: 10,
    bytes_uncompressed: 20,
    sha256: "0".repeat(64),
    namespaces: [
      { db: "admin", collection: "system.version", type: "collection", docs: 1, bytes: 59, max_doc_bytes: 59, eof: true },
      { db: "capture_probes_r", collection: "p6_load", type: "collection", docs: 20480, bytes: 1, max_doc_bytes: 1, eof: true },
      { db: "", collection: "oplog", type: "collection", docs: 0, bytes: 0, max_doc_bytes: 0, eof: true },
    ],
    oplog: { entries: 812, first_ts: { t: 100, i: 3 }, last_ts: { t: 101, i: 7 }, apply_ops_entries: 0, partial_txn_entries: 0 },
    ...overrides,
  });
const target = { db: "capture_probes_r", collection: "p6_load" };

test("probe 6: archive-meta/v1 gives the oplog bounds and the collection's dumped count", () => {
  assert.deepEqual(parseArchiveMeta(archiveMeta(), target), {
    ok: true,
    reason: null,
    first: { t: 100, i: 3 },
    last: { t: 101, i: 7 },
    entries: 812,
    docs: 20480,
    toolVersion: "100.12.2",
  });
});

test("probe 6: archive-meta refusals are reasons, never values", () => {
  const reason = (text) => parseArchiveMeta(text, target).reason;
  assert.equal(reason("{not json"), "not-json");
  assert.equal(reason(archiveMeta({ schema: "archive-meta/v2" })), "wrong-schema");
  assert.equal(
    reason(archiveMeta({ oplog: { entries: 0, first_ts: null, last_ts: null, apply_ops_entries: 0, partial_txn_entries: 0 } })),
    "empty-oplog",
  );
  assert.equal(
    reason(archiveMeta({ oplog: { entries: 2, first_ts: { t: 101, i: 8 }, last_ts: { t: 101, i: 7 } } })),
    "inverted-bounds",
  );
  assert.equal(reason(archiveMeta({ oplog: { entries: 2, first_ts: { t: "100", i: 1 }, last_ts: { t: 101, i: 7 } } })), "bad-ts");
  assert.equal(reason(archiveMeta({ oplog: { entries: 0, first_ts: { t: 100, i: 1 }, last_ts: { t: 101, i: 7 } } })), "bad-oplog");
  assert.equal(reason(archiveMeta({ namespaces: [] })), "missing-namespace");
  assert.equal(
    reason(archiveMeta({ namespaces: [{ db: "capture_probes_r", collection: "p6_load", docs: 3, eof: false }] })),
    "namespace-not-terminated",
  );
  for (const text of ["{not json", archiveMeta({ namespaces: [] })]) {
    const parsed = parseArchiveMeta(text, target);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.first, null);
    assert.equal(parsed.docs, null);
  }
});
