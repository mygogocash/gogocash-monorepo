/**
 * A large updateMany as one capture group (#3018 capture-apply.update-many-burst;
 * plan §14.2-B). The e2e workload and the soak only write a handful of
 * documents per burst. This suite proves the grouping invariant the plan
 * names: one updateMany is one clusterTime group of N updates (no lsid),
 * it crosses getMore, and the stream's operationTime has caught up.
 *
 * CI default N is 10_000 so the 30-minute conformance job stays inside
 * budget. SYNC_BRIDGE_UPDATE_MANY_BURST_N selects the plan's 1.4M soak;
 * that opt-in also has to raise the grouper's 100_000-event / 256 MiB
 * caps or the grouper throws group-too-large. Production still uses those
 * caps. Synthetic documents only; nothing here prints a value.
 */

import assert from "node:assert/strict";

import type { Db, Document } from "mongodb";

import { compareTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { decodeEvent } from "../../src/capture/decode.ts";
import { Grouper, type TxnGroup } from "../../src/capture/grouper.ts";
import { capture, endMarker, hasMarker, marker, rs0Test } from "./harness.ts";

const CI_N = 10_000;
const INSERT_CHUNK = 20_000;
const CONTROL_N = 50;

/** N for the burst: CI default, or SYNC_BRIDGE_UPDATE_MANY_BURST_N for the 1.4M soak. */
function burstN(): number {
  const raw = process.env.SYNC_BRIDGE_UPDATE_MANY_BURST_N;
  if (raw === undefined || raw === "") return CI_N;
  const n = Number(raw);
  assert.ok(Number.isInteger(n) && n >= 2, "SYNC_BRIDGE_UPDATE_MANY_BURST_N must be an integer >= 2");
  return n;
}

function groupsOf(groups: readonly TxnGroup[], db: Db, coll: string): TxnGroup[] {
  const ns = `${db.databaseName}.${coll}`;
  return groups.filter((group) => group.results.some((result) => result.ns === ns));
}

async function insertBurst(db: Db, n: number, grp: string): Promise<void> {
  const coll = db.collection("c");
  for (let start = 0; start < n; start += INSERT_CHUNK) {
    const count = Math.min(INSERT_CHUNK, n - start);
    await coll.insertMany(
      Array.from({ length: count }, (_, k) => {
        const i = start + k;
        return { _id: `${grp}-${i}` as never, n: 0, grp };
      }),
    );
  }
}

function grouperFor(n: number): Grouper {
  return new Grouper({
    maxGroupEvents: Math.max(n, 100_000),
    ...(n > 100_000 ? { maxGroupBytes: 2 * 1024 * 1024 * 1024 } : {}),
  });
}

const n = burstN();
const captureMs = Math.max(180_000, n * 5);
const testMs = Math.max(300_000, n * 10);

rs0Test(
  "an updateMany burst is one clusterTime group of N updates, crosses getMore, and records capture lag",
  async (rs) => {
    const db = rs.database("burst");
    await rs.createCollection(db, "c");
    await insertBurst(db, n, "one");
    const begin = await marker(db);
    const updated = await db.collection("c").updateMany({ grp: "one" }, { $inc: { n: 1 } } as Document);
    assert.equal(updated.modifiedCount, n, "the burst touched every document");
    const end = await endMarker(db);
    const { groups, batches } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id), {
      grouper: grouperFor(n),
      batchSize: 500,
      deadlineMs: captureMs,
    });

    const burst = groupsOf(groups, db, "c");
    assert.equal(burst.length, 1, "one updateMany is one group");
    const group = burst[0]!;
    assert.equal(group.eventCount, n);
    assert.equal(group.results.length, n);
    assert.ok(group.results.every((result) => result.kind === "upsert"));
    assert.deepEqual(group.opCounts, [{ ns: `${db.databaseName}.c`, op: "update", events: n }]);

    const updates = batches
      .flatMap((batch) => batch.events)
      .map(decodeEvent)
      .filter((event) => event.operationType === "update" && event.ns === `${db.databaseName}.c`);
    assert.equal(updates.length, n);
    assert.ok(updates.every((event) => event.lsidKey === null), "updateMany events carry no lsid");
    const clusterTime = updates[0]!.clusterTime;
    assert.ok(clusterTime);
    assert.ok(
      updates.every((event) => event.clusterTime !== null && event.clusterTime.t === clusterTime.t && event.clusterTime.i === clusterTime.i),
      "every event of the burst shares one clusterTime",
    );
    assert.deepEqual(group.maxClusterTime, clusterTime);

    const carrying = batches.filter((batch) =>
      batch.events.some((raw) => {
        const event = decodeEvent(raw);
        return event.operationType === "update" && event.ns === `${db.databaseName}.c`;
      }),
    );
    assert.ok(carrying.length >= 2, "the burst really crossed getMore boundaries");

    const last = batches.at(-1);
    assert.ok(last !== undefined && last.operationTime, "the closing batch carries an operationTime");
    assert.ok(compareTs(last.operationTime, group.maxClusterTime) >= 0, "capture caught up to the burst");
  },
  { timeout: testMs },
);

rs0Test("control: two successive updateMany bursts are two groups", async (rs) => {
  const db = rs.database("burst2");
  await rs.createCollection(db, "c");
  await insertBurst(db, CONTROL_N, "a");
  await insertBurst(db, CONTROL_N, "b");
  const begin = await marker(db);
  await db.collection("c").updateMany({ grp: "a" }, { $inc: { n: 1 } } as Document);
  await db.collection("c").insertOne({ _id: "gap" as never, n: 0, grp: "gap" });
  await db.collection("c").updateMany({ grp: "b" }, { $inc: { n: 1 } } as Document);
  const end = await endMarker(db);
  const { groups } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id), {
    batchSize: 25,
  });
  const ofC = groupsOf(groups, db, "c");
  assert.deepEqual(
    ofC.map((group) => group.eventCount),
    [CONTROL_N, 1, CONTROL_N],
    "a gap write between two updateMany bursts keeps them as two groups",
  );
  assert.deepEqual(
    ofC.map((group) => group.opCounts.map((count) => [count.op, count.events])),
    [
      [["update", CONTROL_N]],
      [["insert", 1]],
      [["update", CONTROL_N]],
    ],
  );
});
