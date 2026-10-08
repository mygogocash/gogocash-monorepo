// In-place per-group re-seed through staging after a W1 flip (#3020 plan §7.3;
// capture-apply.reseed-after-w1-staging). After status is PG-owned, a
// RESEED_REQUIRED mark loads Mongo-owned groups into staging, fills them from
// Mongo, swaps in one transaction, and returns the store to STREAMING.
// PG-owned writes during the window survive; Mongo and Postgres end equal.
// Synthetic data only; nothing here prints a value.

import assert from "node:assert/strict";

import { runFlip, type FlipInput } from "../../src/flip/flip.ts";
import { waitForBarrier, BarrierError } from "../../src/flip/barrier.ts";
import { runInPlaceReseed } from "../../src/reseed/inplace.ts";
import { STAGING_SCHEMA } from "../../src/reseed/staging.ts";
import { createCheckpointStore } from "../../src/state/store.ts";
import { cartOf, ID_A } from "../support/ownership-suite.ts";
import { checkpointOf } from "../support/applier-suite.ts";
import { APP_ROLE, docOf, openFlipBridge, type FlipBridge } from "./flip-bridge.ts";
import { rs0Test } from "./harness.ts";

function flipInput(bridge: FlipBridge, barrier: FlipInput["barrier"]): FlipInput {
  return {
    environment: "production",
    pgFingerprint: "0123456789abcdef",
    operator: "ops.synthetic",
    route: "A",
    scope: { label: "w1", groups: [{ ns: bridge.ns, group: "status" }] },
    specs: [bridge.spec],
    appRoles: [APP_ROLE],
    dmlRole: null,
    barrier,
    barrierWait: { timeoutMs: 30_000, intervalMs: 100 },
    constraints: null,
  };
}

rs0Test(
  "in-place staging re-seed after a W1 flip: PG-owned writes survive, Mongo-owned columns swap, store returns to STREAMING",
  async (rs) => {
    const bridge = await openFlipBridge(rs, "reseed_staging");
    try {
      const filter = { _id: docOf(ID_A)._id };
      await bridge.coll.insertOne(docOf(ID_A));
      const barrier = await bridge.writeBarrier();
      await bridge.sync();

      const dryFlip = await runFlip(bridge.sql, flipInput(bridge, barrier));
      assert.equal(dryFlip.result, "dry-run", `refused: ${dryFlip.code}`);
      const flipped = await runFlip(bridge.sql, flipInput(bridge, barrier), {
        apply: true,
        confirmPlanDigest: dryFlip.plan.digest,
      });
      assert.equal(flipped.result, "applied", `stopped: ${flipped.code} ${flipped.detail}`);

      await bridge.sql.query(
        `UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET status = 'pg-after-flip' WHERE id = $1::text`,
        [ID_A],
      );
      assert.equal((await bridge.consumer.drain({ maxBatches: 10 })).updated, 1);

      await bridge.coll.updateOne(filter, { $set: { currency: "USD" } });
      await bridge.sync();
      assert.equal((await cartOf(bridge.sql, ID_A))?.currency, "USD");
      assert.equal((await cartOf(bridge.sql, ID_A))?.status, "pg-after-flip");

      await createCheckpointStore(bridge.sql).markReseedRequired("ChangeStreamHistoryLost");
      assert.equal((await checkpointOf(bridge.sql)).state, "RESEED_REQUIRED");
      await assert.rejects(
        () => waitForBarrier(bridge.sql, barrier, { timeoutMs: 2_000, intervalMs: 50 }),
        (error: unknown) => error instanceof BarrierError && error.code === "barrier-reseed-required",
      );

      // Simulate Mongo-owned drift on live that the re-seed must repair.
      await bridge.sql.query(
        `UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET currency = 'DRIFT' WHERE id = $1::text`,
        [ID_A],
      );
      assert.equal((await cartOf(bridge.sql, ID_A))?.currency, "DRIFT");

      // PG-owned write during the re-seed window (reverse-mirrored).
      await bridge.sql.query(
        `UPDATE "${bridge.spec.schema}"."${bridge.spec.table}" SET status = 'pg-during-reseed' WHERE id = $1::text`,
        [ID_A],
      );
      assert.equal((await bridge.consumer.drain({ maxBatches: 10 })).updated, 1);

      const startAt = { t: Math.floor(Date.now() / 1000), i: 1 };
      const input = {
        environment: "production" as const,
        pgFingerprint: "0123456789abcdef",
        operator: "ops.synthetic",
        specs: [bridge.spec],
        startAt,
        t0: startAt,
      };
      const dry = await runInPlaceReseed(bridge.sql, input);
      assert.equal(dry.result, "dry-run");
      assert.ok(dry.plan.owned.every((group) => group.group !== "status"), "status stays PG-owned");
      assert.ok(dry.plan.owned.some((group) => group.group === "core"));

      const applied = await runInPlaceReseed(bridge.sql, input, {
        apply: true,
        confirmPlanDigest: dry.plan.digest,
        hooks: {
          fillStaging: async (ctx) => {
            // Load Mongo's current currency into staging (the fresh archive /
            // stream step, reduced to the document under test).
            const mongo = await bridge.coll.findOne(filter);
            assert.equal(mongo?.currency, "USD");
            await ctx.sql.query(
              `UPDATE "${STAGING_SCHEMA}"."${bridge.spec.table}" SET currency = $1::text WHERE id = $2::text`,
              ["USD", ID_A],
            );
          },
          verify: async (ctx) => {
            const { rows } = await ctx.sql.query<{ currency: string | null }>(
              `SELECT currency FROM "${STAGING_SCHEMA}"."${bridge.spec.table}" WHERE id = $1::text`,
              [ID_A],
            );
            assert.equal(rows[0]?.currency, "USD");
          },
        },
      });
      assert.equal(applied.result, "applied", `${applied.code} ${applied.detail}`);
      assert.equal(applied.swap?.updated, 1);

      const row = await cartOf(bridge.sql, ID_A);
      assert.equal(row?.currency, "USD", "Mongo-owned column restored from staging");
      assert.equal(row?.status, "pg-during-reseed", "PG-owned write during re-seed is kept");
      assert.equal((await bridge.coll.findOne(filter))?.status, "pg-during-reseed");
      assert.equal((await bridge.coll.findOne(filter))?.currency, "USD");
      assert.equal(await bridge.equivalent(ID_A), true, "0 diffs; 0 lost PG writes");
      assert.equal((await checkpointOf(bridge.sql)).state, "STREAMING");
      assert.equal((await createCheckpointStore(bridge.sql).loadControl())?.routeCStaleSince, null);
    } finally {
      await bridge.close();
    }
  },
);
