// Forward ownership against a real change stream (#3016 F1, #3014; plan
// §7.1, §8 and §8.1). Writes on a single-node replica set reach the applier
// through the real stream and Grouper, each group with its decoded CRUD
// changes attached, and are applied on in-process PGlite to the D1
// commerce_carts tables under the synthetic split spec, with V1's capture
// triggers installed (../support/ownership-suite.ts). Each case flips,
// pauses or flips back groups the way the plan's §8.1 order does, then
// checks the typed row, raw.docs, the outbox and what the owned-event sink
// heard. Every document is synthetic; nothing here prints a value.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import { BSON, type Db, type Document } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { createApplier, type ApplyGroup } from "../../src/apply/applier.ts";
import { pauseForward, tokenClusterTime } from "../../src/apply/ownership.ts";
import { decodeEvent } from "../../src/capture/decode.ts";
import { changeEventOf, type BridgeChange } from "../../src/capture/fold.ts";
import { Grouper } from "../../src/capture/grouper.ts";
import { createSnapshotImageReader } from "../../src/capture/image-read.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { createCheckpointStore } from "../../src/state/store.ts";
import { checkpointOf, prepareContractTables } from "../support/applier-suite.ts";
import {
  ALL_GROUPS,
  cartDoc,
  cartOf,
  clearOutbox,
  CART_SCHEMA,
  CART_TABLE,
  ID_A,
  ID_B,
  itemsOf,
  memorySink,
  outboxOf,
  ownershipRegistry,
  prepareCartTables,
  rawOf,
  setOwner,
  type Cart,
} from "../support/ownership-suite.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { capture, endMarker, hasMarker, marker, rs0Test, type Rs0 } from "./harness.ts";

const COLL = "commerce_carts";
const CART = `"${CART_SCHEMA}"."${CART_TABLE}"`;

/** Every value as its BSON wrapper, so a document written back keeps its types and order. */
const RAW = { promoteValues: false, promoteBuffers: false, promoteLongs: false, bsonRegExp: true } as const;
const docOf = (idHex: string, cart: Cart = {}): Document => BSON.deserialize(cartDoc(idHex, cart), RAW);

interface Bridge {
  readonly db: Db;
  readonly ns: string;
  readonly sql: SqlClient;
  readonly events: ReturnType<typeof memorySink>["events"];
  /** Reads the stream from the stored checkpoint to a fresh end marker and applies every group. */
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** The groups with the decoded changes each carried; events at or before T0 belong to no group. */
function withChanges(
  groups: readonly ApplyGroup[],
  events: readonly ReturnType<typeof decodeEvent>[],
  t0: OplogTs,
): ApplyGroup[] {
  let k = 0;
  return groups.map((group) => {
    const changes: BridgeChange[] = [];
    while (k < events.length) {
      const event = events[k]!;
      k += 1;
      if (event.clusterTime !== null && compareTs(event.clusterTime, t0) <= 0) continue;
      const change = changeEventOf(event, event.operationType ?? "");
      if (change !== null) changes.push(change);
      if (Buffer.from(event.token).equals(group.resumeToken)) break;
    }
    return { ...group, changes };
  });
}

async function openBridge(rs: Rs0, prefix: string, options: { readonly images?: boolean } = {}): Promise<Bridge> {
  const db = rs.database(prefix);
  await rs.createCollection(db, COLL, { images: options.images ?? true });
  await rs.createCollection(db, "_markers");
  const ns = `${db.databaseName}.${COLL}`;
  const start = await marker(db);
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  await prepareContractTables(sql);
  await createCheckpointStore(sql).init({ startAt: start.at, t0: start.at });
  const spec = await prepareCartTables(sql, ns);
  const { sink, events } = memorySink();
  const applier = createApplier({
    sql,
    registry: ownershipRegistry(),
    images: createSnapshotImageReader(db),
    ownership: { mirrors: [spec], sink },
  });
  return {
    db,
    ns,
    sql,
    events,
    async sync() {
      const end = await endMarker(db);
      const stored = (await checkpointOf(sql)).resume_token;
      const { groups, batches } = await capture(
        db,
        stored === null ? { kind: "archive", startAt: start.at } : { kind: "resume", token: stored },
        (seen) => hasMarker(seen, db, end.id),
        { grouper: new Grouper({ t0: start.at }) },
      );
      const decoded = batches.flatMap((batch) => batch.events.map((bytes) => decodeEvent(bytes)));
      for (const group of withChanges(groups, decoded, start.at)) await applier.apply(group);
    },
    close: () => pg.close(),
  };
}

/** The sink's events on the cart namespace as [op, paths]. */
const heard = (bridge: Bridge) =>
  bridge.events.filter((event) => event.ns === bridge.ns).map((event) => [event.op, [...event.paths]]);

rs0Test("a Mongo-owned write on a split document writes only Mongo-owned columns and enqueues nothing; writes to PG-owned paths are withheld and heard", async (rs) => {
  const bridge = await openBridge(rs, "own_split");
  try {
    const coll = bridge.db.collection(COLL);
    await coll.insertOne(docOf(ID_A));
    await bridge.sync();
    assert.equal((await cartOf(bridge.sql, ID_A))?.status, "open");

    await setOwner(bridge.sql, "status", "pg", null, bridge.ns);
    await setOwner(bridge.sql, "items", "pg", null, bridge.ns);
    await bridge.sql.query(`UPDATE ${CART} SET status = 'pg-native' WHERE id = $1::text`, [ID_A]);
    await clearOutbox(bridge.sql);
    const filter = { _id: docOf(ID_A)._id };
    await coll.updateOne(filter, { $set: { currency: "USD" } });
    await coll.updateOne(filter, { $set: { status: "stray" } });
    await coll.updateOne(filter, { $set: { "items.0.title": "stray-title" } });
    await coll.replaceOne(filter, docOf(ID_A, { status: "pg-native", currency: "EUR" }));
    await bridge.sync();

    const row = await cartOf(bridge.sql, ID_A);
    assert.deepEqual({ status: row?.status, currency: row?.currency }, { status: "pg-native", currency: "EUR" });
    assert.deepEqual(await itemsOf(bridge.sql, ID_A), ["first"], "the PG-owned child rows are untouched");
    assert.deepEqual(await outboxOf(bridge.sql), [], "no PG-owned group changed, so nothing is enqueued");
    assert.deepEqual(heard(bridge), [
      ["update", []],
      ["update", ["status"]],
      ["update", ["items"]],
      ["replace", []],
    ]);
  } finally {
    await bridge.close();
  }
});

rs0Test("a whole-namespace flip writes no typed row and leaves raw.docs as it was, deletes excepted", async (rs) => {
  const bridge = await openBridge(rs, "own_frozen");
  try {
    const coll = bridge.db.collection(COLL);
    await coll.insertOne(docOf(ID_A));
    await bridge.sync();
    for (const group of ALL_GROUPS) await setOwner(bridge.sql, group, "pg", null, bridge.ns);
    const before = await cartOf(bridge.sql, ID_A);
    assert.ok(await rawOf(bridge.sql, bridge.ns, ID_A));

    await coll.updateOne({ _id: docOf(ID_A)._id }, { $set: { status: "paid", currency: "USD" } });
    await coll.insertOne(docOf(ID_B));
    await coll.deleteOne({ _id: docOf(ID_A)._id });
    await bridge.sync();

    assert.deepEqual(
      { row: await cartOf(bridge.sql, ID_A), raw: await rawOf(bridge.sql, bridge.ns, ID_A) },
      { row: before, raw: undefined },
      "the typed row is untouched; the delete erases raw.docs",
    );
    assert.equal(await cartOf(bridge.sql, ID_B), undefined);
    assert.equal(await rawOf(bridge.sql, bridge.ns, ID_B), undefined);
    assert.deepEqual(await outboxOf(bridge.sql), []);
    assert.deepEqual(
      heard(bridge).map(([op]) => op),
      ["update", "insert", "delete"],
    );
  } finally {
    await bridge.close();
  }
});

rs0Test("a paused group is not applied; the rest of the document is", async (rs) => {
  const bridge = await openBridge(rs, "own_pause");
  try {
    const coll = bridge.db.collection(COLL);
    await coll.insertOne(docOf(ID_A));
    await bridge.sync();
    await pauseForward(bridge.sql, bridge.ns, ["totals"]);
    await coll.updateOne({ _id: docOf(ID_A)._id }, { $set: { subtotal_amount: 900, currency: "USD" } });
    await bridge.sync();
    const row = await cartOf(bridge.sql, ID_A);
    assert.deepEqual({ subtotal: row?.subtotal, currency: row?.currency }, { subtotal: "300", currency: "USD" });
    assert.deepEqual(heard(bridge), [["update", ["subtotal_amount"]]]);
  } finally {
    await bridge.close();
  }
});

rs0Test("after a flip back at T_rb (the bridge's checkpoint), only later events apply", async (rs) => {
  const bridge = await openBridge(rs, "own_rb");
  try {
    const coll = bridge.db.collection(COLL);
    const filter = { _id: docOf(ID_A)._id };
    await coll.insertOne(docOf(ID_A));
    await bridge.sync();
    await setOwner(bridge.sql, "status", "pg", null, bridge.ns);
    await bridge.sql.query(`UPDATE ${CART} SET status = 'pg' WHERE id = $1::text`, [ID_A]);
    await clearOutbox(bridge.sql);
    await coll.updateOne(filter, { $set: { status: "during" } });
    await bridge.sync();
    assert.equal((await cartOf(bridge.sql, ID_A))?.status, "pg");

    // Rollback step 3: T_rb is recorded once the last mirror write is applied.
    const tRb = (await checkpointOf(bridge.sql)).resume_token;
    assert.ok(tRb !== null);
    const history = await bridge.sql.query<{ ct: bigint }>(
      "SELECT group_max_cluster_time AS ct FROM sync.checkpoint_history WHERE resume_token = $1::bytea",
      [tRb],
    );
    assert.equal(tokenClusterTime(tRb), BigInt(history.rows[0]!.ct), "a server token carries its group's clusterTime");
    await setOwner(bridge.sql, "status", "mongo", tRb, bridge.ns);
    await coll.updateOne(filter, { $set: { status: "after" } });
    await bridge.sync();
    assert.equal((await cartOf(bridge.sql, ID_A))?.status, "after");
    assert.deepEqual(await outboxOf(bridge.sql), []);
  } finally {
    await bridge.close();
  }
});

rs0Test("a missing post-image on a split document is rebuilt, checked and written only in the Mongo-owned groups", async (rs) => {
  const bridge = await openBridge(rs, "own_delta", { images: false });
  try {
    const coll = bridge.db.collection(COLL);
    await coll.insertOne(docOf(ID_A));
    await bridge.sync();
    await setOwner(bridge.sql, "status", "pg", null, bridge.ns);
    await bridge.sql.query(`UPDATE ${CART} SET status = 'pg-native' WHERE id = $1::text`, [ID_A]);
    await clearOutbox(bridge.sql);
    await coll.updateOne({ _id: docOf(ID_A)._id }, { $set: { currency: "USD", status: "stray" } });
    await bridge.sync();

    const row = await cartOf(bridge.sql, ID_A);
    assert.deepEqual({ status: row?.status, currency: row?.currency }, { status: "pg-native", currency: "USD" });
    const source = await coll.findOne({ _id: docOf(ID_A)._id }, { raw: true });
    assert.ok(source);
    assert.ok(
      Buffer.from((await rawOf(bridge.sql, bridge.ns, ID_A))!.doc).equals(Buffer.from(source as unknown as Uint8Array)),
      "raw.docs holds the rebuilt source image",
    );
    assert.deepEqual(await outboxOf(bridge.sql), []);
    assert.deepEqual(heard(bridge), [["update", ["status"]]]);
  } finally {
    await bridge.close();
  }
});
