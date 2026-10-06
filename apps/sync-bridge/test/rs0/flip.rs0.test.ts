// The flip planner against a real change stream (#3016 V6b; plan sections 8
// and 8.1): the barrier written as ops-run writes it and applied by the
// forward bridge (B1 lag 0), a digest-gated flip of one field group of a
// split commerce_carts document, then both directions after it. A forward
// event on the flipped group is withheld while the rest of the document still
// applies; a Postgres write to the group enqueues, and the reverse consumer
// mirrors it to Mongo, whose echo the forward bridge withholds in turn. Mongo
// and Postgres end equal under relation v1. The same harness covers the
// #3018 echo race and a PG-owned identity-null with a Mongo money event in
// flight. The forward bridge, the consumer and the planner share one
// in-process PGlite (./flip-bridge.ts). Every document is synthetic; nothing
// here prints a value.

import assert from "node:assert/strict";

import { BarrierError, waitForBarrier } from "../../src/flip/barrier.ts";
import { runFlip, type FlipInput } from "../../src/flip/flip.ts";
import { createCheckpointStore } from "../../src/state/store.ts";
import { checkpointOf } from "../support/applier-suite.ts";
import { cartOf, ID_A, outboxOf, setOwner } from "../support/ownership-suite.ts";
import { APP_ROLE, docOf, openFlipBridge, type FlipBridge } from "./flip-bridge.ts";
import { rs0Test } from "./harness.ts";

function input(bridge: FlipBridge, barrier: FlipInput["barrier"]): FlipInput {
  return {
    environment: "production",
    pgFingerprint: "0123456789abcdef",
    operator: "ops.synthetic",
    route: "A",
    scope: { label: "w5", groups: [{ ns: bridge.ns, group: "status" }] },
    specs: [bridge.spec],
    appRoles: [APP_ROLE],
    dmlRole: null,
    barrier,
    barrierWait: { timeoutMs: 30_000, intervalMs: 100 },
    constraints: null,
  };
}

rs0Test("after a digest-gated flip, a forward event on the flipped group is withheld while a Postgres write enqueues and mirrors to Mongo", async (rs) => {
  const bridge = await openFlipBridge(rs, "flip_route_a");
  try {
    const filter = { _id: docOf(ID_A)._id };
    await bridge.coll.insertOne(docOf(ID_A));
    const barrier = await bridge.writeBarrier();
    await bridge.sync();
    assert.equal((await cartOf(bridge.sql, ID_A))?.status, "open");

    const dry = await runFlip(bridge.sql, input(bridge, barrier));
    assert.equal(dry.result, "dry-run", `refused: ${dry.code} ${dry.findings.map((f) => f.code).join(",")}`);
    assert.equal(dry.plan.facts.barrier_verdict, "lag-0");
    const applied = await runFlip(bridge.sql, input(bridge, barrier), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.equal(applied.result, "applied", `stopped: ${applied.code} ${applied.detail}`);
    const checkpoint = await checkpointOf(bridge.sql);
    assert.equal(applied.tSwitch?.seq, String(checkpoint.last_seq), "T_switch is the last group committed before the pause");

    // Forward: the flipped group is withheld, the rest of the document applies.
    await bridge.coll.updateOne(filter, { $set: { status: "stray", currency: "USD" } });
    await bridge.sync();
    const row = await cartOf(bridge.sql, ID_A);
    assert.deepEqual({ status: row?.status, currency: row?.currency }, { status: "open", currency: "USD" });
    assert.deepEqual(await outboxOf(bridge.sql), [], "a withheld forward event enqueues nothing");
    assert.deepEqual(bridge.heard(), [["update", ["status"]]]);

    // Reverse: a Postgres write to the group enqueues and the consumer mirrors it.
    await bridge.sql.query(`UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET status = 'pg-native' WHERE id = $1::text`, [ID_A]);
    assert.deepEqual(await outboxOf(bridge.sql), [`${ID_A}/status`]);
    const drained = await bridge.consumer.drain({ maxBatches: 10 });
    assert.deepEqual({ drained: drained.drained, documents: drained.documents, updated: drained.updated }, { drained: true, documents: 1, updated: 1 });
    const mongo = await bridge.coll.findOne(filter);
    assert.deepEqual({ status: mongo?.status, currency: mongo?.currency }, { status: "pg-native", currency: "USD" });

    // The mirror write's echo comes back on the stream and is withheld too.
    await bridge.sync();
    assert.equal((await cartOf(bridge.sql, ID_A))?.status, "pg-native");
    assert.deepEqual(await outboxOf(bridge.sql), []);
    assert.deepEqual(bridge.heard(), [["update", ["status"]], ["update", ["status"]]]);
    assert.equal(await bridge.equivalent(ID_A), true, "Mongo and Postgres hold the same document");

    // A re-apply writes nothing.
    const again = await runFlip(bridge.sql, input(bridge, barrier), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.equal(again.result, "already-applied");
  } finally {
    await bridge.close();
  }
});

rs0Test(
  "a PG-owned identity null while a Mongo money event is in flight: presence is kept and the consumer writes once",
  async (rs) => {
    const bridge = await openFlipBridge(rs, "identity_null");
    try {
      const filter = { _id: docOf(ID_A)._id };
      await bridge.coll.insertOne(docOf(ID_A));
      await bridge.sync();
      await setOwner(bridge.sql, "status", "pg", null, bridge.ns);

      // Money analog (core.currency) is still Mongo-owned and sits unapplied.
      await bridge.coll.updateOne(filter, { $set: { currency: "USD" } });

      await bridge.sql.query(
        `UPDATE "${bridge.spec.schema}"."${bridge.spec.table}"
         SET status = NULL, _null_present = array_append(_null_present, 'status')
         WHERE id = $1::text`,
        [ID_A],
      );
      assert.deepEqual(await outboxOf(bridge.sql), [`${ID_A}/status`]);
      const drained = await bridge.consumer.drain({ maxBatches: 10 });
      assert.deepEqual(
        { documents: drained.documents, updated: drained.updated },
        { documents: 1, updated: 1 },
        "exactly one reverse write",
      );
      assert.deepEqual(await outboxOf(bridge.sql), []);

      const before = await cartOf(bridge.sql, ID_A);
      assert.equal(before?.status, null);
      assert.ok(before?.nulls.includes("status"));
      assert.equal(before?.currency, "THB", "the Mongo money event is still in flight");

      const mongoBefore = await bridge.coll.findOne(filter);
      assert.equal(mongoBefore?.status, null);
      assert.equal(mongoBefore?.currency, "USD");

      await bridge.sync();

      const after = await cartOf(bridge.sql, ID_A);
      assert.equal(after?.status, null, "the PG-owned null is not overwritten");
      assert.ok(after?.nulls.includes("status"), "presence is kept");
      assert.equal(after?.currency, "USD", "the Mongo-owned money field applies");
      const mongo = await bridge.coll.findOne(filter);
      assert.equal(mongo?.status, null);
      assert.equal(mongo?.currency, "USD");
      assert.equal(await bridge.equivalent(ID_A), true);
      const writes = await bridge.sql.query<{ n: bigint }>(
        `SELECT count(*) AS n FROM sync.mirror_writes WHERE ns = $1::text AND field_group = 'status'`,
        [bridge.ns],
      );
      assert.equal(Number(writes.rows[0]!.n), 1, "still exactly one reverse write");
    } finally {
      await bridge.close();
    }
  },
);

rs0Test(
  "the echo race: V1 then V2 before V1's echo; the consumer writes both, then the forward sink marks each and records no stray",
  async (rs) => {
    const bridge = await openFlipBridge(rs, "echo_race");
    try {
      const filter = { _id: docOf(ID_A)._id };
      await bridge.coll.insertOne(docOf(ID_A));
      await bridge.sync();
      await setOwner(bridge.sql, "status", "pg", null, bridge.ns);

      await bridge.sql.query(
        `UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET status = 'synthetic-v1' WHERE id = $1::text`,
        [ID_A],
      );
      assert.deepEqual(await outboxOf(bridge.sql), [`${ID_A}/status`]);
      assert.equal((await bridge.consumer.drain({ maxBatches: 10 })).updated, 1);

      await bridge.sql.query(
        `UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET status = 'synthetic-v2' WHERE id = $1::text`,
        [ID_A],
      );
      assert.equal((await bridge.consumer.drain({ maxBatches: 10 })).updated, 1);
      assert.deepEqual(await outboxOf(bridge.sql), []);

      const before = await bridge.sql.query<{ n: bigint; echoed: bigint }>(
        `SELECT count(*) AS n, count(*) FILTER (WHERE echoed_at IS NOT NULL) AS echoed
         FROM sync.mirror_writes WHERE ns = $1::text AND field_group = 'status'`,
        [bridge.ns],
      );
      assert.equal(Number(before.rows[0]!.n), 2, "both reverse writes recorded an intent");
      assert.equal(Number(before.rows[0]!.echoed), 0, "neither echo has arrived yet");

      const straysBefore = await bridge.sql.query<{ n: bigint }>("SELECT count(*) AS n FROM sync.stray_writes");
      assert.equal(Number(straysBefore.rows[0]!.n), 0);

      await bridge.sync();

      const after = await bridge.sql.query<{ n: bigint; echoed: bigint }>(
        `SELECT count(*) AS n, count(*) FILTER (WHERE echoed_at IS NOT NULL) AS echoed
         FROM sync.mirror_writes WHERE ns = $1::text AND field_group = 'status'`,
        [bridge.ns],
      );
      assert.equal(Number(after.rows[0]!.n), 2);
      assert.equal(Number(after.rows[0]!.echoed), 2, "each echo marked its own write");
      const strays = await bridge.sql.query<{ n: bigint }>("SELECT count(*) AS n FROM sync.stray_writes");
      assert.equal(Number(strays.rows[0]!.n), 0, "the race is not a stray");
      assert.equal((await cartOf(bridge.sql, ID_A))?.status, "synthetic-v2");
      assert.equal((await bridge.coll.findOne(filter))?.status, "synthetic-v2");
      assert.equal(await bridge.equivalent(ID_A), true);
    } finally {
      await bridge.close();
    }
  },
);

rs0Test(
  "RESEED_REQUIRED after a W1 flip: PG-owned writes survive, wait-barrier refuses, and Mongo and Postgres stay equal",
  async (rs) => {
    const bridge = await openFlipBridge(rs, "reseed_w1");
    try {
      const filter = { _id: docOf(ID_A)._id };
      await bridge.coll.insertOne(docOf(ID_A));
      const barrier = await bridge.writeBarrier();
      await bridge.sync();

      const dry = await runFlip(bridge.sql, input(bridge, barrier));
      assert.equal(dry.result, "dry-run", `refused: ${dry.code} ${dry.findings.map((f) => f.code).join(",")}`);
      const applied = await runFlip(bridge.sql, input(bridge, barrier), { apply: true, confirmPlanDigest: dry.plan.digest });
      assert.equal(applied.result, "applied", `stopped: ${applied.code} ${applied.detail}`);

      await bridge.sql.query(`UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET status = 'pg-after-flip' WHERE id = $1::text`, [
        ID_A,
      ]);
      assert.equal((await bridge.consumer.drain({ maxBatches: 10 })).updated, 1);

      await bridge.coll.updateOne(filter, { $set: { currency: "USD" } });
      await bridge.sync();
      assert.equal((await cartOf(bridge.sql, ID_A))?.status, "pg-after-flip");
      assert.equal((await cartOf(bridge.sql, ID_A))?.currency, "USD");

      await createCheckpointStore(bridge.sql).markReseedRequired("ChangeStreamHistoryLost");
      assert.equal((await checkpointOf(bridge.sql)).state, "RESEED_REQUIRED");
      await assert.rejects(
        () => waitForBarrier(bridge.sql, barrier, { timeoutMs: 2_000, intervalMs: 50 }),
        (error: unknown) => error instanceof BarrierError && error.code === "barrier-reseed-required",
      );

      await bridge.sql.query(`UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET status = 'pg-during-reseed' WHERE id = $1::text`, [
        ID_A,
      ]);
      assert.equal((await bridge.consumer.drain({ maxBatches: 10 })).updated, 1);

      const row = await cartOf(bridge.sql, ID_A);
      assert.equal(row?.status, "pg-during-reseed", "the PG-owned write during re-seed is kept");
      assert.equal(row?.currency, "USD", "the Mongo-owned field from before the mark is kept");
      assert.equal((await bridge.coll.findOne(filter))?.status, "pg-during-reseed");
      assert.equal((await bridge.coll.findOne(filter))?.currency, "USD");
      assert.equal(await bridge.equivalent(ID_A), true, "0 diffs; 0 lost PG writes");
      assert.equal((await checkpointOf(bridge.sql)).state, "RESEED_REQUIRED");
    } finally {
      await bridge.close();
    }
  },
);
