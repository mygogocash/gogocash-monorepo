// The rollback planner against a real change stream (#3016 V6c; plan section
// 8 rollback steps, section 14.2-B "a CDC restart at T_rb"): one field group
// of split commerce_carts documents flipped to Postgres by the flip planner,
// Postgres writes made through the app role and mirrored, then a
// digest-gated rollback with writes still queued, and the forward bridge
// resuming at T_rb. The forward bridge, the consumer and both planners share
// one in-process PGlite (./flip-bridge.ts); each `sync` is a fresh applier
// reading from the stored checkpoint, so it is also a restart. Every document
// is synthetic; nothing here prints a value.

import assert from "node:assert/strict";

import { runFlip } from "../../src/flip/flip.ts";
import { runRollback, type RollbackInput } from "../../src/flip/rollback.ts";
import { SqlError } from "../../src/sql/client.ts";
import { checkpointOf } from "../support/applier-suite.ts";
import { cartOf, ID_A, ID_B, outboxOf } from "../support/ownership-suite.ts";
import { APP_ROLE, docOf, openFlipBridge, type FlipBridge } from "./flip-bridge.ts";
import { rs0Test } from "./harness.ts";

const ID_C = "65f0000000000000000000c3";

const scope = (bridge: FlipBridge) => ({ label: "w5", groups: [{ ns: bridge.ns, group: "status" }] });

/** Barrier, then a digest-gated flip of the status group. */
async function flip(bridge: FlipBridge): Promise<void> {
  const barrier = await bridge.writeBarrier();
  await bridge.sync();
  const input = {
    environment: "production" as const,
    pgFingerprint: "0123456789abcdef",
    operator: "ops.synthetic",
    route: "A" as const,
    scope: scope(bridge),
    specs: [bridge.spec],
    appRoles: [APP_ROLE],
    dmlRole: null,
    barrier,
    barrierWait: { timeoutMs: 30_000, intervalMs: 100 },
    constraints: null,
  };
  const dry = await runFlip(bridge.sql, input);
  const applied = await runFlip(bridge.sql, input, { apply: true, confirmPlanDigest: dry.plan.digest });
  assert.equal(applied.result, "applied", `the flip stopped: ${applied.code} ${applied.detail}`);
}

function rollbackInput(bridge: FlipBridge): RollbackInput {
  return {
    environment: "production",
    pgFingerprint: "0123456789abcdef",
    operator: "ops.synthetic",
    route: "A",
    scope: scope(bridge),
    specs: [bridge.spec],
    appRoles: [APP_ROLE],
    fenceRoles: [APP_ROLE],
    consumer: bridge.consumer,
    maxBatches: 100,
  };
}

/** A write to the cart table as the app role; the role is restored whatever happens. */
async function appWrite(bridge: FlipBridge, idHex: string, status: string): Promise<void> {
  await bridge.sql.query(`SET ROLE ${APP_ROLE}`);
  try {
    await bridge.sql.query(`UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET status = $1::text WHERE id = $2::text`, [
      status,
      idHex,
    ]);
  } finally {
    await bridge.sql.query("RESET ROLE");
  }
}

rs0Test("a rollback with Postgres writes in flight ends with Mongo equal to Postgres under relation v1 and the outbox at 0; the fenced app role is refused", async (rs) => {
  const bridge = await openFlipBridge(rs, "rollback_inflight");
  try {
    await bridge.coll.insertMany([docOf(ID_A), docOf(ID_B)]);
    await flip(bridge);

    // Writes through the app role: some mirrored, some still queued when the rollback starts.
    await appWrite(bridge, ID_A, "pg-a1");
    await appWrite(bridge, ID_B, "pg-b1");
    assert.equal((await bridge.consumer.drain({ maxBatches: 10 })).documents, 2);
    await appWrite(bridge, ID_A, "pg-a2");
    await bridge.sync();
    assert.deepEqual(await outboxOf(bridge.sql), [`${ID_A}/status`]);

    const dry = await runRollback(bridge.sql, rollbackInput(bridge));
    assert.equal(dry.result, "dry-run", `refused: ${dry.code}`);
    let refused: unknown = null;
    const result = await runRollback(bridge.sql, rollbackInput(bridge), {
      apply: true,
      confirmPlanDigest: dry.plan.digest,
      hooks: {
        afterFence: async () => {
          await appWrite(bridge, ID_B, "after-the-fence").catch((error: unknown) => {
            refused = error;
          });
        },
      },
    });
    assert.equal(result.result, "applied", `stopped: ${result.code} ${result.detail}`);
    assert.ok(refused instanceof SqlError && refused.sqlState === "42501", "the fence refuses the app role's write");
    assert.deepEqual(result.drained, { rows: 1, documents: 1, batches: 2 });
    assert.deepEqual(result.postFence, []);
    assert.deepEqual(await outboxOf(bridge.sql), []);
    assert.equal(result.tRb?.seq, String((await checkpointOf(bridge.sql)).last_seq));

    for (const [id, status] of [
      [ID_A, "pg-a2"],
      [ID_B, "pg-b1"],
    ] as const) {
      assert.equal((await bridge.coll.findOne({ _id: docOf(id)._id }))?.status, status);
      assert.equal((await cartOf(bridge.sql, id))?.status, status);
      assert.equal(await bridge.equivalent(id), true, `${id === ID_A ? "A" : "B"} is equal under relation v1`);
    }
    // The bridge then applies the drained writes' echoes after T_rb: the same values.
    await bridge.sync();
    assert.equal(await bridge.equivalent(ID_A), true);
    assert.deepEqual(await outboxOf(bridge.sql), []);
  } finally {
    await bridge.close();
  }
});

rs0Test("a CDC restart at T_rb: crashes before COMMIT of the first group after T_rb, then restarts from the stored checkpoint, apply only post-T_rb events and lose none", async (rs) => {
  const bridge = await openFlipBridge(rs, "rollback_restart");
  try {
    const coll = bridge.coll;
    await coll.insertMany([docOf(ID_A), docOf(ID_C)]);
    await flip(bridge);
    await appWrite(bridge, ID_A, "pg-a");
    // A stray script write on the Postgres-owned group, before T_rb: the forward run withholds it.
    await coll.updateOne({ _id: docOf(ID_C)._id }, { $set: { status: "stray-before" } });
    await bridge.sync();
    assert.equal((await cartOf(bridge.sql, ID_C))?.status, "open");

    const dry = await runRollback(bridge.sql, rollbackInput(bridge));
    const result = await runRollback(bridge.sql, rollbackInput(bridge), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.equal(result.result, "applied", `stopped: ${result.code} ${result.detail}`);
    const tRb = await checkpointOf(bridge.sql);
    assert.equal(result.tRb?.seq, String(tRb.last_seq));

    // After the unfence (step 6), Mongo is written again.
    await coll.updateOne({ _id: docOf(ID_A)._id }, { $set: { status: "after-a" } });

    // A crash before COMMIT, and one after the rows are written: each rolls
    // its group back, as a SIGKILL does (the applier halts on the hook's throw).
    let crashes = 0;
    const crash = (stage: "beforeCommit" | "afterRowsWritten") => ({
      [stage]: async () => {
        crashes += 1;
        throw new Error(`crashed at ${stage}`);
      },
    });
    const halted = (error: unknown) => error instanceof Error && error.name === "HaltError";
    await assert.rejects(bridge.sync(crash("beforeCommit")), halted);
    assert.equal((await checkpointOf(bridge.sql)).last_seq, tRb.last_seq, "nothing after T_rb committed");
    await assert.rejects(bridge.sync(crash("afterRowsWritten")), halted);
    assert.equal((await checkpointOf(bridge.sql)).last_seq, tRb.last_seq);
    assert.equal(crashes, 2);
    assert.equal((await cartOf(bridge.sql, ID_A))?.status, "pg-a");

    // The restart from the stored checkpoint, T_rb: the post-T_rb write lands
    // once; the stray event at or before T_rb is not replayed.
    await bridge.sync();
    assert.equal((await cartOf(bridge.sql, ID_A))?.status, "after-a");
    assert.equal(await bridge.equivalent(ID_A), true);
    assert.equal((await cartOf(bridge.sql, ID_C))?.status, "open", "the event before T_rb is not applied");
    const { rows } = await bridge.sql.query<{ n: bigint; distinct: bigint }>(
      "SELECT count(*) AS n, count(DISTINCT resume_token) AS distinct FROM sync.checkpoint_history WHERE seq > $1::bigint",
      [tRb.last_seq],
    );
    assert.ok(Number(rows[0]!.n) > 0 && rows[0]!.n === rows[0]!.distinct, "each group after T_rb committed once");

    // Mongo owns the group again: C's next event carries its whole current
    // document, so Postgres converges on Mongo and nothing is lost.
    await coll.updateOne({ _id: docOf(ID_C)._id }, { $set: { currency: "USD" } });
    await bridge.sync();
    const c = await cartOf(bridge.sql, ID_C);
    assert.deepEqual({ status: c?.status, currency: c?.currency }, { status: "stray-before", currency: "USD" });
    assert.equal(await bridge.equivalent(ID_C), true);
  } finally {
    await bridge.close();
  }
});
