import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { createApplier, HaltError } from "../src/apply/applier.ts";
import {
  applySyncSchema,
  createCheckpointStore,
  int64ToTs,
  StoreError,
  tsToInt64,
} from "../src/state/store.ts";
import {
  checkpointOf,
  ct,
  groupOf,
  historyOf,
  prepareDatabase,
  RAW_NS,
  rawDocsOf,
  testRegistry,
  tokenOf,
  upsertOf,
} from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

async function fresh() {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  return { db, sql, store: createCheckpointStore(sql) };
}

const START = { t: 1_759_000_000, i: 7 };
const T0 = { t: 1_759_000_600, i: 4_294_967_295 };

test("an OplogTs is (t << 32) | i and orders as the timestamp does", () => {
  assert.equal(tsToInt64({ t: 1, i: 2 }), (1n << 32n) | 2n);
  assert.deepEqual(int64ToTs(tsToInt64(T0)), T0);
  assert.ok(tsToInt64({ t: 5, i: 4_294_967_295 }) < tsToInt64({ t: 6, i: 0 }));
  // Past 2038 the high word would set the sign bit of the bigint column.
  assert.throws(() => tsToInt64({ t: 2 ** 31, i: 0 }), { code: "ts-out-of-range" });
  assert.throws(() => tsToInt64({ t: 1, i: -1 }), { code: "ts-out-of-range" });
  assert.throws(() => tsToInt64({ t: 1.5, i: 0 }), { code: "ts-out-of-range" });
});

test("applySyncSchema is idempotent", async () => {
  const { db, sql } = await fresh();
  await applySyncSchema(sql);
  const { rows } = await sql.query<{ name: string }>(
    `SELECT table_schema || '.' || table_name AS name FROM information_schema.tables
     WHERE table_schema IN ('sync', 'raw') ORDER BY 1`,
  );
  assert.deepEqual(
    rows.map((row) => row.name),
    [
      "raw.docs",
      "sync.checkpoint",
      "sync.checkpoint_history",
      "sync.delete_log",
      "sync.erasure_ledger",
      "sync.image_rebuilds",
      "sync.stream_counts",
      "sync.unmapped_events",
    ],
  );
  await db.close();
});

test("init then load round-trips the start bounds, STREAMING with no token", async () => {
  const { db, store } = await fresh();
  assert.equal(await store.load(), null);
  await store.init({ startAt: START, t0: T0 });
  assert.deepEqual(await store.load(), {
    state: "STREAMING",
    reason: null,
    token: null,
    startAt: START,
    t0: T0,
  });
  await db.close();
});

test("a second init throws already-initialised and changes nothing", async () => {
  const { db, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  await assert.rejects(
    store.init({ startAt: { t: 1, i: 1 }, t0: { t: 2, i: 2 } }),
    (error: unknown) =>
      error instanceof StoreError && error.code === "already-initialised",
  );
  assert.deepEqual((await store.load())?.startAt, START);
  await db.close();
});

test("init refuses a start after T0", async () => {
  const { db, store } = await fresh();
  await assert.rejects(store.init({ startAt: T0, t0: START }), {
    code: "bad-bounds",
  });
  assert.equal(await store.load(), null);
  await db.close();
});

test("markReseedRequired and markHalted persist, and load returns them", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });

  await store.markHalted("image-missing");
  let point = await createCheckpointStore(sql).load();
  assert.equal(point?.state, "HALTED");
  assert.equal(point?.reason, "image-missing");

  await store.markReseedRequired("token-expired");
  point = await createCheckpointStore(sql).load();
  assert.equal(point?.state, "RESEED_REQUIRED");
  assert.equal(point?.reason, "token-expired");
  assert.deepEqual(point?.startAt, START);
  await db.close();
});

test("a halt never downgrades RESEED_REQUIRED", async () => {
  const { db, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  await store.markReseedRequired("token-expired");
  await store.markHalted("image-missing");
  const point = await store.load();
  assert.equal(point?.state, "RESEED_REQUIRED");
  assert.equal(point?.reason, "token-expired");
  await db.close();
});

test("marks take every code src/main.ts forwards: pre-open codes and server code names", async () => {
  const { db, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  // src/main.ts passes a pre-open code (src/capture/preopen.ts), a
  // MongoServerError codeName, or a HaltError or CaptureError code. A code
  // the store refused would turn a RESEED_REQUIRED exit into a halt.
  for (const code of ["ChangeStreamHistoryLost", "PREIMAGE_EXPIRY_OFF", "src-ts-regressed"]) {
    await store.markHalted(code);
    assert.deepEqual(await store.load().then((point) => [point?.state, point?.reason]), [
      "HALTED",
      code,
    ]);
  }
  await store.markReseedRequired("START_BEFORE_OPLOG");
  assert.deepEqual(await store.load().then((point) => [point?.state, point?.reason]), [
    "RESEED_REQUIRED",
    "START_BEFORE_OPLOG",
  ]);
  await db.close();
});

test("marks need an initialised checkpoint and a value-free code", async () => {
  const { db, store } = await fresh();
  await assert.rejects(store.markHalted("image-missing"), {
    code: "not-initialised",
  });
  await store.init({ startAt: START, t0: T0 });
  for (const code of ["", "Has Space", "user@example.com", "x".repeat(65)]) {
    await assert.rejects(store.markHalted(code), { code: "bad-reason" });
  }
  assert.equal((await store.load())?.state, "STREAMING");
  await db.close();
});

test("apply refuses unless the state is STREAMING, and writes nothing", async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await prepareDatabase(sql);
  const applier = createApplier({ sql, registry: testRegistry() });
  const doc = new Uint8Array([5, 0, 0, 0, 0]);
  await applier.apply(groupOf(ct(1), 1, []));
  for (const mark of ["markHalted", "markReseedRequired"] as const) {
    await createCheckpointStore(sql)[mark]("operator-stop");
    await assert.rejects(
      applier.apply(groupOf(ct(2), 2, [upsertOf(RAW_NS, "65a000000000000000000001", doc)])),
      (error: unknown) =>
        error instanceof HaltError && error.code === "checkpoint-not-streaming",
    );
    assert.equal((await rawDocsOf(sql)).length, 0);
    assert.equal((await historyOf(sql)).length, 1);
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
  }
  await db.close();
});
