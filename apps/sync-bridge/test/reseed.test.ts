// Unit tests for the in-place staging re-seed and the pre-flip runbook
// (#3020 plan §7.3): PGlite only, synthetic data, no mongod.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { mongoOwnedGroups, ReseedOwnedError } from "../src/reseed/owned.ts";
import { runInPlaceReseed } from "../src/reseed/inplace.ts";
import { runReseedRunbook } from "../src/reseed/runbook.ts";
import {
  STAGING_SCHEMA,
  createStaging,
  dropStaging,
  stagingPresent,
  stagingSpecOf,
} from "../src/reseed/staging.ts";
import { swapStaging } from "../src/reseed/swap.ts";
import { createCheckpointStore } from "../src/state/store.ts";
import { cartOf, ID_A, prepareCartTables, setOwner } from "./support/ownership-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { prepareContractTables } from "./support/applier-suite.ts";

const START = { t: 1_700_000_000, i: 1 };
const T0 = { t: 1_700_000_100, i: 1 };
const NEXT = { t: 1_700_000_200, i: 1 };
const FP = "0123456789abcdef";
const FP2 = "fedcba9876543210";

async function freshCart() {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await prepareContractTables(sql);
  await createCheckpointStore(sql).init({ startAt: START, t0: T0 });
  const spec = await prepareCartTables(sql);
  return { db, sql, spec };
}

test("mongoOwnedGroups skips PG-owned groups and refuses a PG-owned scope entry", () => {
  const spec = {
    ns: "gogocash.commerce_carts",
    schema: "money_core",
    table: "commerce_carts",
    groups: [
      { name: "core", columns: ["currency"] },
      { name: "status", columns: ["status"] },
    ],
  };
  const owned = mongoOwnedGroups([spec], [{ ns: spec.ns, fieldGroup: "status", owner: "pg" }]);
  assert.deepEqual(
    owned.map((group) => group.group),
    ["core"],
  );
  assert.throws(
    () => mongoOwnedGroups([spec], [{ ns: spec.ns, fieldGroup: "status", owner: "pg" }], [{ ns: spec.ns, group: "status" }]),
    (error: unknown) => error instanceof ReseedOwnedError && error.code === "pg-owned-in-scope",
  );
  assert.throws(
    () =>
      mongoOwnedGroups(
        [spec],
        [
          { ns: spec.ns, fieldGroup: "core", owner: "pg" },
          { ns: spec.ns, fieldGroup: "status", owner: "pg" },
        ],
      ),
    (error: unknown) => error instanceof ReseedOwnedError && error.code === "no-mongo-owned",
  );
});

test("staging create copies live, swap restores Mongo-owned columns and leaves PG-owned alone", async () => {
  const { db, sql, spec } = await freshCart();
  await sql.query(
    `INSERT INTO "${spec.schema}"."${spec.table}" (id, status, currency, subtotal_amount, _null_present)
     VALUES ($1::text, 'pg-status', 'THB', 300, ARRAY[]::text[])`,
    [ID_A],
  );
  await setOwner(sql, "status", "pg", null, spec.ns);

  const owned = mongoOwnedGroups([spec], [{ ns: spec.ns, fieldGroup: "status", owner: "pg" }]);
  assert.ok(!owned.some((group) => group.group === "status"));

  await createStaging(sql, [spec], owned);
  assert.equal(await stagingPresent(sql), true);
  assert.equal(stagingSpecOf(spec).schema, STAGING_SCHEMA);

  // Drift on live Mongo-owned currency; staging still holds the copy.
  await sql.query(`UPDATE "${spec.schema}"."${spec.table}" SET currency = 'BAD' WHERE id = $1::text`, [ID_A]);
  // Staging keeps the pre-drift value; overwrite staging to the fresh Mongo value.
  await sql.query(`UPDATE "${STAGING_SCHEMA}"."${spec.table}" SET currency = 'USD' WHERE id = $1::text`, [ID_A]);
  // A PG write on live during the re-seed window.
  await sql.query(`UPDATE "${spec.schema}"."${spec.table}" SET status = 'pg-during' WHERE id = $1::text`, [ID_A]);

  await createCheckpointStore(sql).markReseedRequired("ChangeStreamHistoryLost");
  const swap = await swapStaging(sql, [spec], owned, {
    startAt: NEXT,
    t0: NEXT,
    operator: "ops.synthetic",
  });
  assert.equal(swap.updated, 1);

  const row = await cartOf(sql, ID_A);
  assert.equal(row?.currency, "USD", "Mongo-owned column came from staging");
  assert.equal(row?.status, "pg-during", "PG-owned column survived the swap");
  assert.equal((await createCheckpointStore(sql).load())?.state, "STREAMING");

  await dropStaging(sql);
  assert.equal(await stagingPresent(sql), false);
  await db.close();
});

test("runInPlaceReseed dry-run writes nothing; apply swaps through the fill hook", async () => {
  const { db, sql, spec } = await freshCart();
  await sql.query(
    `INSERT INTO "${spec.schema}"."${spec.table}" (id, status, currency, _null_present)
     VALUES ($1::text, 'open', 'THB', ARRAY[]::text[])`,
    [ID_A],
  );
  await setOwner(sql, "status", "pg", null, spec.ns);
  await createCheckpointStore(sql).markReseedRequired("ChangeStreamHistoryLost");

  const input = {
    environment: "production" as const,
    pgFingerprint: FP,
    operator: "ops.synthetic",
    specs: [spec],
    startAt: NEXT,
    t0: NEXT,
  };
  const dry = await runInPlaceReseed(sql, input);
  assert.equal(dry.result, "dry-run");
  assert.equal(await stagingPresent(sql), false);
  assert.equal((await createCheckpointStore(sql).load())?.state, "RESEED_REQUIRED");

  const applied = await runInPlaceReseed(sql, input, {
    apply: true,
    confirmPlanDigest: dry.plan.digest,
    hooks: {
      fillStaging: async (ctx) => {
        await ctx.sql.query(
          `UPDATE "${ctx.stagingSchema}"."${spec.table}" SET currency = 'USD' WHERE id = $1::text`,
          [ID_A],
        );
      },
    },
  });
  assert.equal(applied.result, "applied", `${applied.code} ${applied.detail}`);
  assert.equal((await cartOf(sql, ID_A))?.currency, "USD");
  assert.equal((await createCheckpointStore(sql).load())?.state, "STREAMING");
  assert.equal(await stagingPresent(sql), false);
  await db.close();
});

test("runReseedRunbook automates load/stream/verify and leaves Hyperdrive PENDING without a hook", async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  const input = {
    environment: "preview" as const,
    pgFingerprint: FP,
    operator: "ops.synthetic",
    archiveKey: "archives/synthetic-v1.archive",
    oldTargetFingerprint: FP,
    newTargetFingerprint: FP2,
  };

  const dry = await runReseedRunbook(sql, input);
  assert.equal(dry.result, "dry-run");
  assert.equal(dry.hyperdrivePending, true);
  assert.ok(dry.steps.some((step) => step.id === "5" && step.status === "PENDING"));

  const applied = await runReseedRunbook(sql, input, {
    apply: true,
    hooks: {
      loadArchive: async () => ({ startAt: START, t0: T0 }),
      stream: async () => undefined,
      verify: async () => ({ diffs: 0 }),
    },
  });
  assert.equal(applied.result, "applied");
  assert.equal(applied.diffs, 0);
  assert.equal(applied.hyperdrivePending, true);
  assert.ok(applied.steps.some((step) => step.id === "5" && step.status === "PENDING"));

  const recorded: string[] = [];
  const withSwitch = await runReseedRunbook(sql, input, {
    apply: true,
    hooks: {
      loadArchive: async () => ({ startAt: START, t0: T0 }),
      stream: async () => undefined,
      verify: async () => ({ diffs: 0 }),
      switchHyperdrive: async ({ fromFingerprint, toFingerprint }) => {
        recorded.push(`${fromFingerprint}->${toFingerprint}`);
      },
    },
  });
  assert.equal(withSwitch.result, "applied");
  assert.equal(withSwitch.hyperdrivePending, false);
  assert.ok(withSwitch.steps.some((step) => step.id === "5" && step.status === "DONE"));
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0], `${FP}->${FP2}`);
  await db.close();
});

test("runReseedRunbook stops when exact verify reports diffs", async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  const result = await runReseedRunbook(
    sql,
    {
      environment: "preview",
      pgFingerprint: FP,
      operator: "ops.synthetic",
      archiveKey: "archives/synthetic-v1.archive",
      oldTargetFingerprint: FP,
      newTargetFingerprint: FP2,
    },
    {
      apply: true,
      hooks: {
        loadArchive: async () => ({ startAt: START, t0: T0 }),
        stream: async () => undefined,
        verify: async () => ({ diffs: 3 }),
      },
    },
  );
  assert.equal(result.result, "stopped");
  assert.equal(result.code, "verify-diffs");
  assert.equal(result.diffs, 3);
  await db.close();
});
