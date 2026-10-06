/**
 * A large updateMany through capture (#3018 capture-apply.update-many-burst;
 * plan §14.2-B). The e2e workload and the soak only write a handful of
 * documents per burst. This suite proves the volume the plan names: N updates
 * from one updateMany are captured, they cross getMore, and the stream's
 * operationTime has caught up. Grouping follows the grouper key (lsid, else
 * identical clusterTime). Probe 3's shared-clusterTime packing is an
 * insertMany fact, not an updateMany one — 8.x may emit one group or N.
 *
 * CI default N is 2_000 so the 30-minute conformance job stays inside
 * budget. SYNC_BRIDGE_UPDATE_MANY_BURST_N selects the plan's 1.4M soak;
 * that opt-in also has to raise the grouper's 100_000-event / 256 MiB
 * caps if 8.x packs the burst into one group. Production still uses those
 * caps. Synthetic documents only; nothing here prints a value.
 */

import assert from "node:assert/strict";

import type { Db, Document } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { decodeEvent, type DecodedEvent } from "../../src/capture/decode.ts";
import { Grouper, type TxnGroup } from "../../src/capture/grouper.ts";
import { capture, endMarker, hasMarker, keyIs, marker, rs0Test } from "./harness.ts";

const CI_N = 2_000;
const INSERT_CHUNK = 20_000;
const CONTROL_N = 50;
const GETMORE_BATCH = 100;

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

function groupKey(event: DecodedEvent): string {
  if (event.lsidKey !== null) {
    assert.ok(event.txnNumber !== null, "an lsid event carries a txnNumber");
    return `txn:${event.lsidKey}:${event.txnNumber}`;
  }
  assert.ok(event.clusterTime !== null, "a CRUD event carries a clusterTime");
  return `ct:${event.clusterTime.t}:${event.clusterTime.i}`;
}

/** Consecutive runs of the grouper key: one closed group per run. */
function keyRuns(events: readonly DecodedEvent[]): number {
  let runs = 0;
  let previous: string | undefined;
  for (const event of events) {
    const key = groupKey(event);
    if (key !== previous) {
      runs += 1;
      previous = key;
    }
  }
  return runs;
}

function maxClusterTime(events: readonly DecodedEvent[]): OplogTs {
  const times = events.map((event) => event.clusterTime);
  const first = times[0];
  assert.ok(first !== null && first !== undefined && times.every((ts) => ts !== null));
  return times.reduce((max, ts) => (compareTs(ts!, max) > 0 ? ts! : max), first);
}

function hasId(event: DecodedEvent, id: string): boolean {
  return event.documentKey !== null && keyIs(event.documentKey, id);
}

function hasPrefixedId(event: DecodedEvent, prefix: string, n: number): boolean {
  for (let i = 0; i < n; i += 1) if (hasId(event, `${prefix}-${i}`)) return true;
  return false;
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

function ofNs(batches: readonly { events: readonly Uint8Array[] }[], ns: string, operationType: string): DecodedEvent[] {
  return batches
    .flatMap((batch) => batch.events)
    .map(decodeEvent)
    .filter((event) => event.operationType === operationType && event.ns === ns);
}

const n = burstN();
const captureMs = Math.max(90_000, n * 20);
const testMs = Math.max(180_000, n * 40);

rs0Test(
  "an updateMany burst of N updates crosses getMore and records capture lag",
  async (rs) => {
    const db = rs.database("burst");
    const ns = `${db.databaseName}.c`;
    await rs.createCollection(db, "c");
    await insertBurst(db, n, "one");
    const begin = await marker(db);
    const updated = await db.collection("c").updateMany({ grp: "one" }, { $inc: { n: 1 } } as Document);
    assert.equal(updated.modifiedCount, n, "the burst touched every document");
    const end = await endMarker(db);
    const { groups, batches } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id), {
      grouper: grouperFor(n),
      batchSize: GETMORE_BATCH,
      deadlineMs: captureMs,
    });

    const updates = ofNs(batches, ns, "update");
    assert.equal(updates.length, n);
    const burst = groupsOf(groups, db, "c");
    assert.equal(burst.reduce((sum, group) => sum + group.eventCount, 0), n);
    assert.equal(burst.reduce((sum, group) => sum + group.results.length, 0), n);
    assert.equal(burst.length, keyRuns(updates), "groups follow the grouper key, not an insertMany packing assumption");
    assert.ok(burst.every((group) => group.results.every((result) => result.kind === "upsert")));
    assert.ok(burst.every((group) => group.opCounts.every((count) => count.ns === ns && count.op === "update")));

    const carrying = batches.filter((batch) =>
      batch.events.some((raw) => {
        const event = decodeEvent(raw);
        return event.operationType === "update" && event.ns === ns;
      }),
    );
    assert.ok(carrying.length >= 2, "the burst really crossed getMore boundaries");

    const last = batches.at(-1);
    assert.ok(last !== undefined && last.operationTime, "the closing batch carries an operationTime");
    assert.ok(compareTs(last.operationTime, maxClusterTime(updates)) >= 0, "capture caught up to the burst");
  },
  { timeout: testMs },
);

rs0Test("control: a gap write between two updateMany bursts keeps their events apart", async (rs) => {
  const db = rs.database("burst2");
  const ns = `${db.databaseName}.c`;
  await rs.createCollection(db, "c");
  await insertBurst(db, CONTROL_N, "a");
  await insertBurst(db, CONTROL_N, "b");
  const begin = await marker(db);
  await db.collection("c").updateMany({ grp: "a" }, { $inc: { n: 1 } } as Document);
  await db.collection("c").insertOne({ _id: "gap" as never, n: 0, grp: "gap" });
  await db.collection("c").updateMany({ grp: "b" }, { $inc: { n: 1 } } as Document);
  const end = await endMarker(db);
  const { batches } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id), {
    batchSize: 25,
  });
  const ofC = batches
    .flatMap((batch) => batch.events)
    .map(decodeEvent)
    .filter((event) => event.ns === ns);
  assert.equal(ofC.length, CONTROL_N * 2 + 1);
  const first = ofC.slice(0, CONTROL_N);
  const gap = ofC[CONTROL_N]!;
  const second = ofC.slice(CONTROL_N + 1);
  assert.ok(first.every((event) => event.operationType === "update" && hasPrefixedId(event, "a", CONTROL_N)));
  assert.equal(new Set(first.map((event) => Buffer.from(event.documentKey!).toString("hex"))).size, CONTROL_N);
  assert.equal(gap.operationType, "insert");
  assert.ok(hasId(gap, "gap"));
  assert.ok(second.every((event) => event.operationType === "update" && hasPrefixedId(event, "b", CONTROL_N)));
  assert.equal(new Set(second.map((event) => Buffer.from(event.documentKey!).toString("hex"))).size, CONTROL_N);
});
