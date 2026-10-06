import assert from "node:assert/strict";
import { test } from "node:test";

import type { BridgeChange, BridgeFoldResult, ImageRebuild } from "../src/capture/fold.ts";
import { Grouper, type TxnGroup } from "../src/capture/grouper.ts";
import {
  assertBytes,
  assertCaptureError,
  batch,
  docBytes,
  event,
  fragment,
  idOf,
  keyBytes,
  pastToken,
  splitFragments,
  txnEvent,
  updateDescriptionOf,
} from "./support/events.ts";

function only(groups: readonly TxnGroup[]): TxnGroup {
  assert.equal(groups.length, 1, `expected exactly one group, got ${groups.length}`);
  return groups[0]!;
}

test("3 updates to one _id under one (lsid, txnNumber) give 1 group with 1 upsert: the last post-image", () => {
  const grouper = new Grouper();
  const events = [1, 2, 3].map((version) => txnEvent(1, 7, { op: "update", ct: [10, 2], id: "a", full: version }));
  const group = only(grouper.push(batch(events, "past")));
  assert.equal(group.eventCount, 3);
  assert.deepEqual(group.maxClusterTime, { t: 10, i: 2 });
  assertBytes(group.resumeToken, idOf(events[2]!), "resumeToken");
  assert.equal(group.results.length, 1);
  const [result] = group.results;
  assert.equal(result!.kind, "upsert");
  assert.equal(result!.ns, "d.c");
  assertBytes(result!.documentKey, keyBytes("a"), "documentKey");
  assert.ok(result!.kind === "upsert");
  assertBytes(result.postImage, docBytes("a", 3), "postImage");
  assert.deepEqual(group.expanded, []);
  assert.equal(grouper.open, false);
});

test("insert then delete in one transaction gives a delete", () => {
  const group = only(
    new Grouper().push(
      batch([txnEvent(1, 1, { op: "insert", id: "b" }), txnEvent(1, 1, { op: "delete", id: "b" })], "past"),
    ),
  );
  assert.deepEqual(
    group.results.map((result) => result.kind),
    ["delete"],
  );
  assert.deepEqual(
    group.changes.map((change) => change.op),
    ["insert", "delete"],
  );
});

test("a replace and documents across namespaces fold per (ns, documentKey) in first-seen order", () => {
  const group = only(
    new Grouper().push(
      batch(
        [
          txnEvent(2, 1, { op: "insert", coll: "x", id: "1" }),
          txnEvent(2, 1, { op: "insert", coll: "y", id: "1" }),
          txnEvent(2, 1, { op: "replace", coll: "x", id: "1", full: 5 }),
        ],
        "past",
      ),
    ),
  );
  assert.deepEqual(
    group.results.map((result) => [result.kind, result.ns]),
    [
      ["upsert", "d.x"],
      ["upsert", "d.y"],
    ],
  );
  const first = group.results[0]!;
  assert.ok(first.kind === "upsert");
  assertBytes(first.postImage, docBytes("1", 5), "replace post-image");
});

test("non-lsid events sharing a clusterTime form one group, and a new clusterTime closes it", () => {
  const grouper = new Grouper();
  const shared = [1, 2, 3].map((n) => event({ ct: [30, 1], id: `m${n}` }));
  const next = event({ ct: [30, 2], id: "n" });
  const group = only(grouper.push(batch([...shared, next], "last")));
  assert.equal(group.eventCount, 3);
  assert.equal(group.results.length, 3);
  assertBytes(group.resumeToken, idOf(shared[2]!), "resumeToken");
  assert.equal(grouper.open, true, "the 30:2 group stays open until something passes it");
  const closed = only(grouper.push(batch([], "past")));
  assert.deepEqual(closed.maxClusterTime, { t: 30, i: 2 });
  assert.equal(grouper.open, false);
});

test("a transaction split across batches stays open while the PBRT equals the last _id", () => {
  const grouper = new Grouper();
  const first = [txnEvent(4, 1, { id: "1" }), txnEvent(4, 1, { id: "2" })];
  assert.deepEqual(grouper.push(batch(first, "last")), []);
  assert.equal(grouper.open, true);
  // A bare getMore boundary, then a null PBRT: neither closes it.
  const third = txnEvent(4, 1, { id: "3" });
  assert.deepEqual(grouper.push(batch([third], "last")), []);
  assert.deepEqual(grouper.push(batch([], null)), []);
  assert.deepEqual(grouper.push(batch([], idOf(third))), []);
  assert.equal(grouper.open, true);
  // A key change closes it.
  const other = txnEvent(4, 2, { id: "4", ct: [10, 2] });
  const closed = only(grouper.push(batch([other], "last")));
  assert.equal(closed.eventCount, 3);
  assertBytes(closed.resumeToken, idOf(third), "resumeToken");
  // A PBRT that differs from the last _id closes the next one.
  assert.deepEqual(grouper.push(batch([], idOf(other))), []);
  const passed = only(grouper.push(batch([], pastToken())));
  assert.equal(passed.eventCount, 1);
  assert.equal(grouper.open, false);
});

test("a PBRT never closes a group while a split is pending", () => {
  const grouper = new Grouper();
  const [one, two] = splitFragments({ op: "update", lsid: 5, txn: 1, id: "big", full: 8 }, 2);
  assert.deepEqual(grouper.push(batch([txnEvent(5, 1, { id: "small" }), one!], "past")), []);
  assert.equal(grouper.open, true);
  const group = only(grouper.push(batch([two!], "past")));
  assert.equal(group.eventCount, 2);
  assertBytes(group.resumeToken, idOf(two!), "resumeToken is the last fragment's _id");
  const big = group.results[1]!;
  assert.ok(big.kind === "upsert");
  assertBytes(big.postImage, docBytes("big", 8), "reassembled post-image");
});

test("an update with a null fullDocument gives image-missing", () => {
  const group = only(new Grouper().push(batch([event({ op: "update", full: null, id: "q" })], "past")));
  assert.deepEqual(
    group.results.map((result) => result.kind),
    ["image-missing"],
  );
});

test("maxClusterTime is the max over the group's events, which need not share one", () => {
  const events = [
    txnEvent(6, 1, { ct: [40, 1], id: "1" }),
    txnEvent(6, 1, { ct: [40, 3], id: "2" }),
    txnEvent(6, 1, { ct: [40, 2], id: "3" }),
  ];
  assert.deepEqual(only(new Grouper().push(batch(events, "past"))).maxClusterTime, { t: 40, i: 3 });
});

test("T0 equal to the group max drops the group; T0 one tick below keeps it whole", () => {
  const events = () => [
    txnEvent(6, 1, { ct: [40, 1], id: "1" }),
    txnEvent(6, 1, { ct: [40, 3], id: "2" }),
    txnEvent(6, 1, { ct: [40, 2], id: "3" }),
  ];
  const dropping = new Grouper({ t0: { t: 40, i: 3 } });
  assert.deepEqual(dropping.push(batch(events(), "past")), []);
  assert.equal(dropping.skippedGroups, 1);

  const keeping = new Grouper({ t0: { t: 40, i: 2 } });
  const group = only(keeping.push(batch(events(), "past")));
  assert.equal(group.eventCount, 3, "a straddling group is returned whole");
  assert.equal(group.results.length, 3);
  assert.equal(keeping.skippedGroups, 0);

  const unset = new Grouper({ t0: null });
  assert.equal(unset.push(batch(events(), "past")).length, 1);
});

test("a skipped group still counts toward the cluster-time floor and the closed transactions", () => {
  const grouper = new Grouper({ t0: { t: 50, i: 0 } });
  assert.deepEqual(grouper.push(batch([txnEvent(1, 3, { ct: [49, 1] })], "past")), []);
  assert.equal(grouper.skippedGroups, 1);
  assertCaptureError(() => grouper.push(batch([txnEvent(1, 3, { ct: [49, 1] })], "past")), "txn-reopened");
});

test("expanded events are carried, and without an lsid each forms its own group", () => {
  const grouper = new Grouper();
  const groups = grouper.push(
    batch(
      [
        event({ op: "create", ct: [60, 1], id: null }),
        event({ op: "createIndexes", ct: [60, 1], id: null }),
        event({ op: "dropDatabase", ct: [60, 2], coll: null, id: null }),
        event({ op: "invalidate", ct: [60, 2], noNs: true, id: null }),
      ],
      "past",
    ),
  );
  assert.deepEqual(
    groups.map((group) => group.expanded),
    [
      [{ operationType: "create", ns: "d.c" }],
      [{ operationType: "createIndexes", ns: "d.c" }],
      [{ operationType: "dropDatabase", ns: "d" }],
      [{ operationType: "invalidate", ns: null }],
    ],
  );
  for (const group of groups) assert.deepEqual(group.results, []);
});

test("an expanded event inside a transaction stays in the transaction's group", () => {
  const group = only(
    new Grouper().push(
      batch([txnEvent(8, 1, { op: "create", id: null }), txnEvent(8, 1, { op: "insert", id: "1" })], "past"),
    ),
  );
  assert.deepEqual(group.expanded, [{ operationType: "create", ns: "d.c" }]);
  assert.equal(group.results.length, 1);
  assert.equal(group.eventCount, 2);
});

test("an unknown operation type without a documentKey is carried as expanded", () => {
  const group = only(new Grouper().push(batch([event({ op: "futureDdl", id: null })], "past")));
  assert.deepEqual(group.expanded, [{ operationType: "futureDdl", ns: "d.c" }]);
});

test("unknown-operation: a CRUD-shaped event of an unknown type", () => {
  assertCaptureError(() => new Grouper().push(batch([event({ op: "upsertish", id: "1" })], "past")), "unknown-operation");
});

test("txn-reopened: a transaction key that reappears after its group closed", () => {
  const grouper = new Grouper();
  grouper.push(batch([txnEvent(1, 5, { ct: [10, 1] }), txnEvent(2, 1, { ct: [10, 2] })], "last"));
  assertCaptureError(() => grouper.push(batch([txnEvent(1, 5, { ct: [10, 3] })], "past")), "txn-reopened");

  const lower = new Grouper();
  lower.push(batch([txnEvent(1, 5, { ct: [10, 1] })], "past"));
  assertCaptureError(() => lower.push(batch([txnEvent(1, 4, { ct: [10, 2] })], "past")), "txn-reopened");
});

test("closed-transaction tracking is bounded by maxTrackedSessions", () => {
  const grouper = new Grouper({ maxTrackedSessions: 1 });
  grouper.push(batch([txnEvent(1, 5, { ct: [10, 1] })], "past"));
  grouper.push(batch([txnEvent(2, 5, { ct: [10, 2] })], "past"));
  // Session 1 was evicted to keep memory bounded, so its reappearance is not detected.
  assert.equal(grouper.push(batch([txnEvent(1, 5, { ct: [10, 3] })], "past")).length, 1);

  // Eviction takes the session closed least recently: closing session 1 again
  // makes session 2 the oldest, so session 3 evicts 2 and 1 is still tracked.
  const tracked = (): Grouper => {
    const grouper = new Grouper({ maxTrackedSessions: 2 });
    const sessions: Array<[number, number]> = [
      [1, 1],
      [2, 1],
      [1, 2],
      [3, 1],
    ];
    grouper.push(batch(sessions.map(([session, txn], k) => txnEvent(session, txn, { ct: [10, k + 1] })), "past"));
    return grouper;
  };
  assert.equal(tracked().push(batch([txnEvent(2, 1, { ct: [10, 5] })], "past")).length, 1);
  assertCaptureError(() => tracked().push(batch([txnEvent(1, 2, { ct: [10, 5] })], "past")), "txn-reopened");
});

test("cluster-time-regressed: a clusterTime below an earlier group's", () => {
  const grouper = new Grouper();
  grouper.push(batch([event({ ct: [10, 5], id: "1" })], "past"));
  assertCaptureError(() => grouper.push(batch([event({ ct: [10, 4], id: "2" })], "past")), "cluster-time-regressed");

  const later = new Grouper();
  later.push(batch([event({ ct: [10, 5], id: "1" })], "past"));
  later.push(batch([txnEvent(1, 1, { ct: [10, 6], id: "2" })], "last"));
  assertCaptureError(() => later.push(batch([txnEvent(1, 1, { ct: [10, 4], id: "3" })], "past")), "cluster-time-regressed");
});

test("group-too-large: events, bytes, and a pending split's bytes are bounded", () => {
  const events = [1, 2, 3].map((n) => txnEvent(1, 1, { id: `${n}` }));
  assertCaptureError(() => new Grouper({ maxGroupEvents: 2 }).push(batch(events, "last")), "group-too-large");
  assertCaptureError(() => new Grouper({ maxGroupBytes: events[0]!.length * 2 }).push(batch(events, "last")), "group-too-large");
  const [one] = splitFragments({ op: "update", id: "big" }, 3);
  assertCaptureError(() => new Grouper({ maxGroupBytes: one!.length - 1 }).push(batch([one!], "last")), "group-too-large");
  // Exactly at the bounds is allowed.
  const exact = new Grouper({ maxGroupEvents: 3, maxGroupBytes: events.reduce((sum, bytes) => sum + bytes.length, 0) });
  assert.equal(exact.push(batch(events, "past")).length, 1);
});

test("malformed-event: undecodable bytes, a missing operationType or clusterTime, a CRUD event without a collection or documentKey", () => {
  const cases = [
    new Uint8Array([5, 0, 0, 0, 1]),
    fragment(1, 1, []),
    event({ ct: null }),
    event({ coll: null }),
    event({ noNs: true }),
    event({ op: "delete", id: null }),
  ];
  for (const bytes of cases) {
    assertCaptureError(() => new Grouper().push(batch([bytes], "past")), "malformed-event");
  }
});

test("after a CaptureError the grouper refuses every later batch with the same code", () => {
  const grouper = new Grouper();
  assertCaptureError(() => grouper.push(batch([event({ op: "upsertish", id: "1" })], "past")), "unknown-operation");
  assertCaptureError(() => grouper.push(batch([event({ ct: [99, 1] })], "past")), "unknown-operation");
});

test("errors other than CaptureError are not swallowed or converted", () => {
  const grouper = new Grouper();
  const hostile = { events: null, postBatchResumeToken: null } as unknown as Parameters<Grouper["push"]>[0];
  assert.throws(() => grouper.push(hostile), TypeError);
  assert.equal(grouper.push(batch([event({ ct: [1, 1] })], "past")).length, 1);
});

// ------------------------------------------------------- the rebuild chain

/** The rebuild attached to the group's only image-missing result. */
function rebuildOf(group: TxnGroup): ImageRebuild | null | undefined {
  const missing = group.results.filter(
    (result): result is Extract<BridgeFoldResult, { kind: "image-missing" }> => result.kind === "image-missing",
  );
  assert.equal(missing.length, 1, "expected exactly one image-missing result");
  return missing[0]!.rebuild;
}

function assertRebuild(actual: ImageRebuild | null | undefined, base: Uint8Array | null, deltas: readonly Uint8Array[]) {
  assert.ok(actual, "a rebuild chain is attached");
  if (base === null) assert.equal(actual.base, null);
  else assertBytes(actual.base, base, "rebuild base");
  assert.equal(actual.deltas.length, deltas.length, "delta count");
  deltas.forEach((delta, k) => assertBytes(actual.deltas[k], delta, `delta ${k}`));
}

test("an update without an image carries its updateDescription and no base", () => {
  const update = event({ op: "update", full: null, id: "q" });
  const group = only(new Grouper().push(batch([update], "past")));
  assertRebuild(rebuildOf(group), null, [updateDescriptionOf(update)]);
});

test("after an insert in the same group the base is the insert's image, then each delta in stream order", () => {
  const events = [
    txnEvent(9, 1, { op: "insert", id: "r", full: 1 }),
    txnEvent(9, 1, { op: "update", id: "r", full: null, updatedFields: [["v", "first"]] }),
    txnEvent(9, 1, { op: "update", id: "other", full: 4 }),
    txnEvent(9, 1, { op: "update", id: "r", full: null, updatedFields: [["v", "second"]] }),
  ];
  const group = only(new Grouper().push(batch(events, "past")));
  assertRebuild(rebuildOf(group), docBytes("r", 1), [updateDescriptionOf(events[1]!), updateDescriptionOf(events[3]!)]);
});

test("an update that carries an image resets the base and clears the deltas", () => {
  const events = [
    txnEvent(9, 2, { op: "update", id: "s", full: null, updatedFields: [["v", "dropped"]] }),
    txnEvent(9, 2, { op: "update", id: "s", full: 6 }),
    txnEvent(9, 2, { op: "update", id: "s", full: null, updatedFields: [["v", "kept"]] }),
  ];
  const group = only(new Grouper().push(batch(events, "past")));
  assertRebuild(rebuildOf(group), docBytes("s", 6), [updateDescriptionOf(events[2]!)]);
});

test("rebuild null: an update without an updateDescription, an update after a delete, a replace or insert without an image", () => {
  const cases: Uint8Array[][] = [
    [event({ op: "update", full: null, id: "u", updateDescription: false })],
    [txnEvent(3, 1, { op: "delete", id: "u" }), txnEvent(3, 1, { op: "update", id: "u", full: null })],
    [txnEvent(3, 2, { op: "update", id: "u", full: null }), txnEvent(3, 2, { op: "replace", id: "u", full: null })],
    [txnEvent(3, 3, { op: "insert", id: "u", full: null })],
    // A chain broken by an update without a description stays broken.
    [
      txnEvent(3, 4, { op: "insert", id: "u", full: 1 }),
      txnEvent(3, 4, { op: "update", id: "u", full: null, updateDescription: false }),
      txnEvent(3, 4, { op: "update", id: "u", full: null }),
    ],
  ];
  for (const events of cases) {
    const group = only(new Grouper().push(batch(events, "past")));
    assert.equal(rebuildOf(group), null);
  }
});

test("documents keep separate chains: the same id in another namespace is another document", () => {
  const events = [
    txnEvent(4, 1, { op: "insert", coll: "x", id: "1", full: 2 }),
    txnEvent(4, 1, { op: "update", coll: "y", id: "1", full: null }),
  ];
  const group = only(new Grouper().push(batch(events, "past")));
  assertRebuild(rebuildOf(group), null, [updateDescriptionOf(events[1]!)]);
});

test("opCounts are the CRUD events before the fold, sorted by ns then op", () => {
  const events = [
    txnEvent(5, 1, { op: "insert", coll: "y", id: "1" }),
    txnEvent(5, 1, { op: "update", coll: "y", id: "1" }),
    txnEvent(5, 1, { op: "update", coll: "y", id: "1" }),
    txnEvent(5, 1, { op: "create", coll: "z", id: null }),
    txnEvent(5, 1, { op: "delete", coll: "x", id: "2" }),
    txnEvent(5, 1, { op: "replace", coll: "y", id: "3" }),
    txnEvent(5, 1, { op: "delete", coll: "y", id: "1" }),
  ];
  const group = only(new Grouper().push(batch(events, "past")));
  assert.equal(group.results.length, 3, "the fold leaves one result per document");
  assert.deepEqual(group.opCounts, [
    { ns: "d.x", op: "delete", events: 1 },
    { ns: "d.y", op: "delete", events: 1 },
    { ns: "d.y", op: "insert", events: 1 },
    { ns: "d.y", op: "replace", events: 1 },
    { ns: "d.y", op: "update", events: 2 },
  ]);
  // An expanded-only group counts nothing.
  const ddl = only(new Grouper().push(batch([event({ op: "create", id: null })], "past")));
  assert.deepEqual(ddl.opCounts, []);
});

function withholdId(id: string): (change: BridgeChange) => boolean {
  const key = keyBytes(id);
  return (change) => Buffer.from(change.documentKey).equals(Buffer.from(key));
}

test("a withheld change is counted but not folded; a control in the same group still applies", () => {
  const group = only(
    new Grouper({ withhold: withholdId("w") }).push(
      batch([txnEvent(1, 1, { op: "insert", id: "w" }), txnEvent(1, 1, { op: "insert", id: "c" })], "past"),
    ),
  );
  assert.equal(group.eventCount, 2);
  assert.deepEqual(
    group.changes.map((change) => change.op),
    ["insert"],
  );
  assert.equal(group.results.length, 1);
  assertBytes(group.results[0]!.documentKey, keyBytes("c"), "control documentKey");
  assert.deepEqual(group.opCounts, [{ ns: "d.c", op: "insert", events: 1 }]);
});

test("a group of only withheld events still closes empty, and T0 still skips it", () => {
  const withhold = withholdId("w");
  const empty = only(new Grouper({ withhold }).push(batch([event({ op: "insert", id: "w" })], "past")));
  assert.equal(empty.eventCount, 1);
  assert.deepEqual(empty.changes, []);
  assert.deepEqual(empty.results, []);
  assert.deepEqual(empty.opCounts, []);

  const dropping = new Grouper({ t0: { t: 10, i: 1 }, withhold });
  assert.deepEqual(dropping.push(batch([event({ op: "insert", id: "w", ct: [10, 1] })], "past")), []);
  assert.equal(dropping.skippedGroups, 1);
});

test("the withheld-event hook never holds back an expanded event", () => {
  const group = only(
    new Grouper({ withhold: () => true }).push(batch([event({ op: "create", id: null })], "past")),
  );
  assert.deepEqual(group.expanded, [{ operationType: "create", ns: "d.c" }]);
  assert.deepEqual(group.changes, []);
  assert.equal(group.eventCount, 1);
});
