// The flip planner against a real change stream (#3016 V6b; plan sections 8
// and 8.1): the barrier written as ops-run writes it and applied by the
// forward bridge (B1 lag 0), a digest-gated flip of one field group of a
// split commerce_carts document, then both directions after it. A forward
// event on the flipped group is withheld while the rest of the document still
// applies; a Postgres write to the group enqueues, and the reverse consumer
// mirrors it to Mongo, whose echo the forward bridge withholds in turn. Mongo
// and Postgres end equal under relation v1. The forward bridge, the consumer
// and the planner share one in-process PGlite (./flip-bridge.ts). Every
// document is synthetic; nothing here prints a value.

import assert from "node:assert/strict";

import { runFlip, type FlipInput } from "../../src/flip/flip.ts";
import { checkpointOf } from "../support/applier-suite.ts";
import { cartOf, ID_A, outboxOf } from "../support/ownership-suite.ts";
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
