// The checkpoint store's control columns (#3020 S4): the start mode, the halt
// kind, the Route C stale mark, the clear-halt compare-and-set and the resume
// point read from the history. PGlite only; every value is synthetic.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  applySyncSchema,
  createCheckpointStore,
  snapshotSrcTs,
  StoreError,
  tsToInt64,
} from "../src/state/store.ts";
import { statementsOf } from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const START = { t: 1_759_000_000, i: 7 };
const T0 = { t: 1_759_000_600, i: 2 };

async function fresh() {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  return { db, sql, store: createCheckpointStore(sql) };
}

async function controlRow(sql: ReturnType<typeof pgliteSqlClient>) {
  const { rows } = await sql.query<Record<string, unknown>>(
    `SELECT state, reason, halt_kind, start_mode,
            route_c_stale_since IS NOT NULL AS stale, route_c_stale_reason,
            cleared_at IS NOT NULL AS cleared, cleared_reason, cleared_by
     FROM sync.checkpoint WHERE id = 1`,
  );
  return rows[0]!;
}

const isHaltChanged = (error: unknown) => error instanceof StoreError && error.code === "halt-changed";

test("init persists the start mode; the default is archive-oplog", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  assert.equal((await store.loadControl())?.startMode, "archive-oplog");
  assert.equal((await controlRow(sql)).start_mode, "archive-oplog");
  await db.close();

  const fallback = await fresh();
  await fallback.store.init({ startAt: START, t0: START, mode: "empty-oplog-fallback" });
  assert.equal((await fallback.store.loadControl())?.startMode, "empty-oplog-fallback");
  // load() keeps its shape: the mode is read through loadControl only.
  assert.deepEqual(await fallback.store.load(), { state: "STREAMING", reason: null, token: null, startAt: START, t0: START });
  await fallback.db.close();
});

test("loadControl is null before init, and a bad start mode is refused before any write", async () => {
  const { db, store } = await fresh();
  assert.equal(await store.loadControl(), null);
  await assert.rejects(store.init({ startAt: START, t0: T0, mode: "now" as never }), { code: "bad-start-mode" });
  assert.equal(await store.load(), null);
  await db.close();
});

test("markHalted persists the halt kind, and null when none is given", async () => {
  const { db, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  for (const kind of ["pre-open", "server", "capture", "apply", "unexpected"] as const) {
    await store.markHalted("image-missing", kind);
    const control = await store.loadControl();
    assert.equal(control?.haltKind, kind);
  }
  await store.markHalted("image-missing");
  assert.equal((await store.loadControl())?.haltKind, null);
  await assert.rejects(store.markHalted("image-missing", "network" as never), { code: "bad-halt-kind" });
  await db.close();
});

test("markReseedRequired sets the Route C stale mark once; markHalted never sets it", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  await store.markHalted("transform-failed", "apply");
  let row = await controlRow(sql);
  assert.equal(row.stale, false);
  assert.equal(row.route_c_stale_reason, null);
  assert.equal((await store.loadControl())?.routeCStaleSince, null);

  await store.markReseedRequired("START_BEFORE_OPLOG");
  row = await controlRow(sql);
  assert.equal(row.state, "RESEED_REQUIRED");
  assert.equal(row.stale, true);
  assert.equal(row.route_c_stale_reason, "START_BEFORE_OPLOG");
  assert.equal(row.halt_kind, null, "a re-seed is not a halt");
  const since = (await store.loadControl())?.routeCStaleSince;
  assert.ok(since instanceof Date && Number.isFinite(since.getTime()));

  // A later mark keeps the first time and reason: readers went stale then.
  await sql.query("SELECT pg_sleep(0.01)");
  await store.markReseedRequired("ChangeStreamHistoryLost");
  row = await controlRow(sql);
  assert.equal(row.reason, "ChangeStreamHistoryLost");
  assert.equal(row.route_c_stale_reason, "START_BEFORE_OPLOG");
  assert.equal((await store.loadControl())?.routeCStaleSince?.getTime(), since.getTime());

  // A halt over RESEED_REQUIRED changes nothing, the stale mark included.
  await store.markHalted("image-missing", "apply");
  row = await controlRow(sql);
  assert.equal(row.state, "RESEED_REQUIRED");
  assert.equal(row.route_c_stale_reason, "START_BEFORE_OPLOG");
  await db.close();
});

test("clearHalt is a compare-and-set on HALTED with the same reason, and records who cleared it", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  await store.markHalted("transform-failed", "apply");

  await assert.rejects(store.clearHalt({ reason: "image-missing", operator: "kunanon" }), isHaltChanged);
  assert.equal((await controlRow(sql)).state, "HALTED", "a different reason clears nothing");

  await store.clearHalt({ reason: "transform-failed", operator: "kunanon" });
  const row = await controlRow(sql);
  assert.equal(row.state, "STREAMING");
  assert.equal(row.reason, null);
  assert.equal(row.halt_kind, null);
  assert.equal(row.cleared, true);
  assert.equal(row.cleared_reason, "transform-failed");
  assert.equal(row.cleared_by, "kunanon");
  assert.equal(row.stale, false);
  assert.deepEqual(await store.load(), { state: "STREAMING", reason: null, token: null, startAt: START, t0: T0 });

  // Clearing again finds no halt.
  await assert.rejects(store.clearHalt({ reason: "transform-failed", operator: "kunanon" }), isHaltChanged);
  await db.close();
});

test("clearHalt never acts over RESEED_REQUIRED, STREAMING or an uninitialised store", async () => {
  const { db, sql, store } = await fresh();
  await assert.rejects(store.clearHalt({ reason: "x", operator: "kunanon" }), isHaltChanged);
  await store.init({ startAt: START, t0: T0 });
  await assert.rejects(store.clearHalt({ reason: "x", operator: "kunanon" }), isHaltChanged);

  await store.markReseedRequired("ChangeStreamHistoryLost");
  const before = await controlRow(sql);
  await assert.rejects(store.clearHalt({ reason: "ChangeStreamHistoryLost", operator: "kunanon" }), isHaltChanged);
  assert.deepEqual(await controlRow(sql), before, "RESEED_REQUIRED and its stale mark stay as they were");
  await db.close();
});

test("completeReseed returns RESEED_REQUIRED to STREAMING on fresh bounds and clears Route C stale", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  await store.markReseedRequired("ChangeStreamHistoryLost");
  assert.ok((await store.loadControl())?.routeCStaleSince instanceof Date);

  const next = { t: START.t + 60, i: 1 };
  await store.completeReseed({ startAt: next, t0: next, operator: "ops.synthetic" });
  const point = await store.load();
  assert.equal(point?.state, "STREAMING");
  assert.equal(point?.reason, null);
  assert.equal(point?.token, null);
  assert.deepEqual(point?.startAt, next);
  assert.deepEqual(point?.t0, next);
  assert.equal((await store.loadControl())?.routeCStaleSince, null);

  const row = await controlRow(sql);
  assert.equal(row.cleared_reason, "reseed-complete");
  assert.equal(row.cleared_by, "ops.synthetic");

  await assert.rejects(store.completeReseed({ startAt: next, t0: next, operator: "ops.synthetic" }), {
    code: "not-reseed-required",
  });
  await db.close();
});

test("clearHalt refuses a reason or operator that is not a value-free name", async () => {
  const { db, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  await store.markHalted("transform-failed", "apply");
  for (const reason of ["", "has space", "x".repeat(65)]) {
    await assert.rejects(store.clearHalt({ reason, operator: "kunanon" }), { code: "bad-reason" });
  }
  for (const operator of ["", "Upper", "a@b.co", "o".repeat(65)]) {
    await assert.rejects(store.clearHalt({ reason: "transform-failed", operator }), { code: "bad-operator" });
  }
  assert.equal((await store.load())?.state, "HALTED");
  await db.close();
});

test("loadControl's resumeAt is the group_max_cluster_time of the last history row", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  assert.equal((await store.loadControl())?.resumeAt, null, "no group committed yet");
  const insert = (seq: number, t: number, i: number) =>
    sql.query(
      `INSERT INTO sync.checkpoint_history (seq, group_max_cluster_time, resume_token, lsn_before)
       VALUES ($1::bigint, $2::bigint, $3::bytea, '0/16B3748'::pg_lsn)`,
      [BigInt(seq), tsToInt64({ t, i }), new Uint8Array([5, 0, 0, 0, 0])],
    );
  await insert(1, 1_759_000_700, 1);
  await insert(2, 1_759_000_800, 4);
  assert.deepEqual((await store.loadControl())?.resumeAt, { t: 1_759_000_800, i: 4 });
  await db.close();
});

test("snapshotSrcTs is the start as the int64 the sync tables hold", () => {
  assert.equal(snapshotSrcTs({ startAt: START }), tsToInt64(START));
  assert.equal(snapshotSrcTs({ startAt: { t: 1_759_000_000, i: 0 } }), 1_759_000_000n << 32n);
  assert.throws(() => snapshotSrcTs({ startAt: { t: 2 ** 31, i: 0 } }), { code: "ts-out-of-range" });
});

test("applySyncSchema stays idempotent with the control columns, and upgrades a row written before them", async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  // A store created by the S0-S3 schema alone, before the control columns.
  const base = readFileSync(new URL("../src/state/sync-schema.sql", import.meta.url), "utf8");
  for (const statement of statementsOf(base)) await sql.query(statement);
  await sql.query(
    `INSERT INTO sync.checkpoint (id, state, start_at, t0) VALUES (1, 'HALTED', $1::bigint, $2::bigint)`,
    [tsToInt64(START), tsToInt64(T0)],
  );

  const columns = async () =>
    (
      await sql.query<{ name: string }>(
        `SELECT column_name AS name FROM information_schema.columns
         WHERE table_schema = 'sync' AND table_name = 'checkpoint' ORDER BY ordinal_position`,
      )
    ).rows.map((row) => row.name);
  const tables = async () =>
    (
      await sql.query<{ name: string }>(
        `SELECT table_schema || '.' || table_name AS name FROM information_schema.tables
         WHERE table_schema IN ('sync', 'raw') ORDER BY 1`,
      )
    ).rows.map((row) => row.name);
  const constraints = async () =>
    Number(
      (
        await sql.query<{ n: bigint }>(
          "SELECT count(*) AS n FROM pg_constraint WHERE conrelid = 'sync.checkpoint'::regclass",
        )
      ).rows[0]!.n,
    );
  const baseColumns = await columns();
  const baseTables = await tables();

  await applySyncSchema(sql);
  const once = await constraints();
  await applySyncSchema(sql);
  await applySyncSchema(sql);
  assert.equal(await constraints(), once, "a repeat adds no constraint");
  assert.deepEqual(await columns(), [
    ...baseColumns,
    "start_mode",
    "halt_kind",
    "route_c_stale_since",
    "route_c_stale_reason",
    "cleared_at",
    "cleared_reason",
    "cleared_by",
    "writer_epoch",
    "caught_up_at",
    "caught_up_through",
  ]);
  assert.deepEqual(await tables(), baseTables, "the control columns add no table");
  const epoch = await sql.query<{ writer_epoch: bigint }>("SELECT writer_epoch FROM sync.checkpoint WHERE id = 1");
  assert.equal(epoch.rows[0]!.writer_epoch, 0n, "an existing row reads writer epoch 0");
  const control = await createCheckpointStore(sql).loadControl();
  assert.equal(control?.startMode, "archive-oplog", "an existing row reads as an archive-oplog start");
  assert.equal(control?.haltKind, null);

  // The CHECKs refuse what the store would never write.
  await assert.rejects(sql.query("UPDATE sync.checkpoint SET halt_kind = 'other' WHERE id = 1"), { sqlState: "23514" });
  await assert.rejects(sql.query("UPDATE sync.checkpoint SET start_mode = 'now' WHERE id = 1"), { sqlState: "23514" });
  await assert.rejects(sql.query("UPDATE sync.checkpoint SET writer_epoch = -1 WHERE id = 1"), { sqlState: "23514" });
  await db.close();
});

// ------------------------------------------------------------ writer epoch (#3020, #3012)

const isEpochFenced = (error: unknown) => error instanceof StoreError && error.code === "writer-epoch-fenced";
const claim = async (sql: ReturnType<typeof pgliteSqlClient>) =>
  (await sql.query<{ writer_epoch: bigint }>("UPDATE sync.checkpoint SET writer_epoch = writer_epoch + 1 WHERE id = 1 RETURNING writer_epoch"))
    .rows[0]!.writer_epoch;

test("a mark fenced by a writer epoch lands only while that epoch is current: a superseded writer's mark throws writer-epoch-fenced and changes nothing", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  const mine = await claim(sql);
  await store.markHalted("image-missing", "apply", { epoch: mine });
  assert.equal((await controlRow(sql)).state, "HALTED");
  await store.clearHalt({ reason: "image-missing", operator: "ops" });

  // Another process claimed the lock since.
  await claim(sql);
  const before = await controlRow(sql);
  await assert.rejects(store.markHalted("group-regressed", "apply", { epoch: mine }), isEpochFenced);
  await assert.rejects(store.markReseedRequired("ChangeStreamHistoryLost", { epoch: mine }), isEpochFenced);
  assert.deepEqual(await controlRow(sql), before, "neither mark changed the row");
  assert.equal((await controlRow(sql)).stale, false, "no Route C stale mark either");
  await db.close();
});

test("an unfenced mark (clear-halt's paths) and a fenced mark over RESEED_REQUIRED behave as before", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  await claim(sql);
  // No fence: any epoch.
  await store.markReseedRequired("ChangeStreamHistoryLost");
  assert.equal((await controlRow(sql)).state, "RESEED_REQUIRED");
  // The current epoch over RESEED_REQUIRED: the halt matches no row and changes nothing, without an error.
  await store.markHalted("image-missing", "apply", { epoch: 1n });
  assert.equal((await controlRow(sql)).state, "RESEED_REQUIRED");
  // Before init, a fenced mark is not-initialised, as an unfenced one is.
  const empty = await fresh();
  await assert.rejects(empty.store.markHalted("x", "apply", { epoch: 1n }), (error: unknown) => error instanceof StoreError && error.code === "not-initialised");
  await empty.db.close();
  await db.close();
});
