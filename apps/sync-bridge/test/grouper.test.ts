import assert from "node:assert/strict";
import { test } from "node:test";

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
