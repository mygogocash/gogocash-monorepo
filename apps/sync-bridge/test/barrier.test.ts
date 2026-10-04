// The lag-0 barrier wait (src/flip/barrier.ts; #3016, plan §8 step 2, §8.1
// flip step 1 and §9.4 T+15) on PGlite: the real applier commits the
// barrier's group, and the wait reads raw.docs and the checkpoint the way the
// running bridge leaves them. Clocks are fakes, so the timeout tests take no
// real time. Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { BSON } from "mongodb";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { createApplier } from "../src/apply/applier.ts";
import { createTransformRegistry } from "../src/apply/transform-registry.ts";
import type { BridgeFoldResult } from "../src/capture/fold.ts";
import {
  BARRIER_COLLECTION,
  BarrierError,
  MAX_BARRIER_WAIT_MS,
  parseOperationTime,
  waitForBarrier,
  type Barrier,
  type BarrierWaitOptions,
} from "../src/flip/barrier.ts";
import { SqlError, type SqlQueryable } from "../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore, tsToInt64 } from "../src/state/store.ts";
import { START, T0, ct, groupOf, testRegistry } from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const DB = "gogocash";
const NS = `${DB}.${BARRIER_COLLECTION}`;
/** The shape ops-run's sync-barrier step writes and prints. */
const ID = "barrier-20261004T101500Z-3f9a0c12";
const AT = ct(20, 3);

/** The barrier's insert as the stream folds it: raw.docs is keyed by the BSON of {_id: <id>}. */
function barrierUpsert(id = ID, ns = NS): BridgeFoldResult {
  return {
    kind: "upsert",
    ns,
    documentKey: BSON.serialize({ _id: id }),
    postImage: BSON.serialize({ _id: id, at: new Date("2026-10-04T10:15:00.123Z") }),
  };
}

/** Another collection's write, so the checkpoint can move without the barrier. */
function widgetUpsert(n: number): BridgeFoldResult {
  return {
    kind: "upsert",
    ns: `${DB}.widgets`,
    documentKey: BSON.serialize({ _id: `w-${n}` }),
    postImage: BSON.serialize({ _id: `w-${n}`, n }),
  };
}

async function fresh() {
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  await applySyncSchema(sql);
  const store = createCheckpointStore(sql);
  await store.init({ startAt: START, t0: T0 });
  return { pg, sql, store, applier: createApplier({ sql, registry: testRegistry() }) };
}

/**
 * A clock that moves only when the wait sleeps. Each read's own bound is a
 * real timer for what the fake clock has left, so the numbers leave every
 * read seconds of real time on a loaded machine.
 */
function fakeClock(timeoutMs = 20_000, intervalMs = 5_000) {
  let at = 1_000_000;
  const slept: number[] = [];
  const options: BarrierWaitOptions = {
    timeoutMs,
    intervalMs,
    now: () => at,
    sleep: async (ms) => {
      slept.push(ms);
      at += ms;
    },
  };
  return { slept, options };
}

const barrier = (clusterTime: OplogTs = AT, id = ID): Barrier => ({ database: DB, id, clusterTime });

function assertBarrierError(code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof BarrierError, `not a BarrierError: ${String(error)}`);
    assert.equal(error.code, code);
    // Value-free: the message is the code alone, never the id or a time.
    assert.equal(error.message, code);
    return true;
  };
}

test("sync_barrier has no code contract, so the real registry writes it to raw.docs only", () => {
  const registry = createTransformRegistry();
  assert.equal(registry.resolve(NS), "raw-only");
  assert.equal(registry.resolve(`another_db.${BARRIER_COLLECTION}`), "raw-only");
});

test("lag 0 as soon as the barrier's group commits: its raw.docs row at its clusterTime, the checkpoint at or past it", async () => {
  const { pg, sql, applier } = await fresh();
  try {
    await applier.apply(groupOf(AT, 1, [barrierUpsert()]));
    const clock = fakeClock();
    assert.deepEqual(await waitForBarrier(sql, barrier(), clock.options), {
      lag: 0,
      appliedAt: AT,
      checkpointAt: AT,
      waitedMs: 0,
      polls: 1,
    });
    assert.deepEqual(clock.slept, []);

    // A later group moves the checkpoint past the barrier; still lag 0.
    await applier.apply(groupOf(ct(25), 2, [widgetUpsert(1)]));
    const later = await waitForBarrier(sql, barrier(), fakeClock().options);
    assert.deepEqual([later.appliedAt, later.checkpointAt], [AT, ct(25)]);

    // raw-only: one raw.docs row, keyed by the BSON of {_id: <id>}.
    const { rows } = await sql.query<{ id: Uint8Array; cluster_time: bigint }>(
      "SELECT id, cluster_time FROM raw.docs WHERE ns = $1::text",
      [NS],
    );
    assert.equal(rows.length, 1);
    assert.deepEqual(BSON.deserialize(rows[0]!.id), { _id: ID });
    assert.equal(rows[0]!.cluster_time, tsToInt64(AT));
  } finally {
    await pg.close();
  }
});

test("the wait polls until the barrier's group commits, and never reports lag 0 before it", async () => {
  const { pg, sql, applier } = await fresh();
  try {
    // The bridge is streaming and has committed an earlier group, but not the barrier's.
    await applier.apply(groupOf(ct(10), 1, [widgetUpsert(1)]));
    let committed = false;
    let sleeps = 0;
    let now = 0;
    const result = await waitForBarrier(sql, barrier(), {
      timeoutMs: 10_000,
      intervalMs: 500,
      now: () => now,
      sleep: async (ms) => {
        sleeps += 1;
        now += ms;
        if (sleeps === 2) {
          await applier.apply(groupOf(AT, 2, [barrierUpsert()]));
          committed = true;
        }
      },
    });
    assert.ok(committed);
    assert.deepEqual(result, { lag: 0, appliedAt: AT, checkpointAt: AT, waitedMs: 1_000, polls: 3 });
  } finally {
    await pg.close();
  }
});

test("a barrier row is not lag 0 while the checkpoint is behind it, and a row older than the barrier is not the barrier", async () => {
  const { pg, sql, applier } = await fresh();
  try {
    await applier.apply(groupOf(ct(10), 1, [widgetUpsert(1)]));
    // A row the stream did not write (a loader or a hand-written row) at the
    // barrier's clusterTime, with the checkpoint still at ct(10).
    const doc = BSON.serialize({ _id: ID });
    await sql.query(
      `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256)
       VALUES ($1::text, $2::bytea, $3::bytea, $4::bigint, $5::bytea, $6::bytea)`,
      [NS, doc, doc, tsToInt64(AT), new Uint8Array([5, 0, 0, 0, 0]), new Uint8Array(32)],
    );
    await assert.rejects(waitForBarrier(sql, barrier(), fakeClock().options), assertBarrierError("barrier-timeout"));

    // The checkpoint passes the barrier, but the row is older than it: a
    // barrier at ct(25) with the checkpoint at ct(30) and the row at ct(20, 3).
    // Only the raw.docs half of the check stops lag 0 here.
    await applier.apply(groupOf(ct(30), 2, [widgetUpsert(2)]));
    await assert.rejects(waitForBarrier(sql, barrier(ct(25)), fakeClock().options), assertBarrierError("barrier-timeout"));
  } finally {
    await pg.close();
  }
});

test("a barrier in a database the bridge did not mirror it from is not lag 0, however far the checkpoint has moved", async () => {
  const { pg, sql, applier } = await fresh();
  try {
    // The barrier's group committed in DB, and a later group moved the
    // checkpoint past it. A wait naming another database (a wrong founder
    // configuration, or a database the bridge does not stream) must not see it.
    await applier.apply(groupOf(AT, 1, [barrierUpsert()]));
    await applier.apply(groupOf(ct(30), 2, [widgetUpsert(1)]));
    assert.equal((await waitForBarrier(sql, barrier(), fakeClock().options)).lag, 0);
    await assert.rejects(
      waitForBarrier(sql, { ...barrier(), database: "otherdb" }, fakeClock().options),
      assertBarrierError("barrier-timeout"),
    );
  } finally {
    await pg.close();
  }
});

test("a stopped bridge times out with the value-free code barrier-timeout, bounded by timeoutMs even when the clock stalls", async () => {
  const { pg, sql } = await fresh();
  try {
    const clock = fakeClock(20_000, 5_000);
    await assert.rejects(waitForBarrier(sql, barrier(), clock.options), assertBarrierError("barrier-timeout"));
    assert.deepEqual(clock.slept, [5_000, 5_000, 5_000, 5_000]);

    // A clock that never moves: the pauses taken still bound the wait.
    const stalled: number[] = [];
    await assert.rejects(
      waitForBarrier(sql, barrier(), { timeoutMs: 30_000, intervalMs: 12_000, now: () => 0, sleep: async (ms) => void stalled.push(ms) }),
      assertBarrierError("barrier-timeout"),
    );
    assert.deepEqual(stalled, [12_000, 12_000, 6_000]);
  } finally {
    await pg.close();
  }
});

test("a read that never answers (a partition, a lock queued behind DDL) still ends at timeoutMs with barrier-timeout", { timeout: 60_000 }, async () => {
  let reads = 0;
  const silent: SqlQueryable = {
    query: () => {
      reads += 1;
      return new Promise(() => undefined);
    },
  };
  const started = Date.now();
  await assert.rejects(waitForBarrier(silent, barrier(), { timeoutMs: 200, intervalMs: 50 }), assertBarrierError("barrier-timeout"));
  assert.equal(reads, 1);
  // Generous: the machine may be loaded, but an unbounded read never returns.
  assert.ok(Date.now() - started < 30_000);

  // A read that answers only after the bound is dropped: its late error
  // neither replaces barrier-timeout nor surfaces as an unhandled rejection.
  const late: SqlQueryable = {
    query: () => new Promise((_, reject) => setTimeout(() => reject(new SqlError("57014")), 300)),
  };
  await assert.rejects(waitForBarrier(late, barrier(), { timeoutMs: 100, intervalMs: 50 }), assertBarrierError("barrier-timeout"));
  await new Promise((resolve) => setTimeout(resolve, 400));

  // With a fake clock, the read's budget is what the pauses left of the bound.
  let answered = 0;
  const slow: SqlQueryable = {
    query: async <Row,>() => {
      answered += 1;
      if (answered === 1) return { rows: [{ state: "STREAMING", checkpoint_ct: null, barrier_ct: null }] as Row[], rowCount: 1 };
      return new Promise<never>(() => undefined);
    },
  };
  const clock = fakeClock(1_000, 900);
  await assert.rejects(waitForBarrier(slow, barrier(), clock.options), assertBarrierError("barrier-timeout"));
  assert.deepEqual(clock.slept, [900]);
  assert.equal(answered, 2);
});

test("a HALTED or RESEED_REQUIRED store fails at once, even with the barrier applied: the flip must not go on", async () => {
  const { pg, sql, store, applier } = await fresh();
  try {
    await applier.apply(groupOf(AT, 1, [barrierUpsert()]));
    await store.markHalted("transform-failed", "apply");
    const halted = fakeClock();
    await assert.rejects(waitForBarrier(sql, barrier(), halted.options), assertBarrierError("barrier-halted"));
    assert.deepEqual(halted.slept, []);

    await store.markReseedRequired("ChangeStreamHistoryLost");
    const reseed = fakeClock();
    await assert.rejects(waitForBarrier(sql, barrier(), reseed.options), assertBarrierError("barrier-reseed-required"));
    assert.deepEqual(reseed.slept, []);
  } finally {
    await pg.close();
  }
});

test("an uninitialised store is barrier-not-initialised, and a store without the schema surfaces its SQLSTATE only", async () => {
  const empty = new PGlite();
  try {
    const sql = pgliteSqlClient(empty);
    await assert.rejects(
      waitForBarrier(sql, barrier(), fakeClock().options),
      (error: unknown) => error instanceof SqlError && error.sqlState === "42P01",
    );
    await applySyncSchema(sql);
    await assert.rejects(waitForBarrier(sql, barrier(), fakeClock().options), assertBarrierError("barrier-not-initialised"));
  } finally {
    await empty.close();
  }
});

test("a database, id, clusterTime or bound outside its shape is refused before any read", async () => {
  let reads = 0;
  const counting: SqlQueryable = {
    query: async () => {
      reads += 1;
      throw new Error("no read was expected");
    },
  };
  const valid = fakeClock().options;
  const cases: Array<[string, Barrier, BarrierWaitOptions]> = [
    ["the admin database", { ...barrier(), database: "admin" }, valid],
    ["the local database", { ...barrier(), database: "local" }, valid],
    ["a database with a dot", { ...barrier(), database: "a.b" }, valid],
    ["an empty database", { ...barrier(), database: "" }, valid],
    ["a 24-hex id", barrier(AT, "0123456789abcdef01234567"), valid],
    ["an id of another shape", barrier(AT, `${ID}"`), valid],
    ["a clusterTime past 2038", barrier({ t: 2 ** 31, i: 0 }), valid],
    ["a zero clusterTime", barrier({ t: 0, i: 0 }), valid],
    ["a fractional clusterTime", barrier({ t: 1.5, i: 0 }), valid],
    ["no timeout", barrier(), { ...valid, timeoutMs: 0 }],
    ["a timeout over the bound", barrier(), { ...valid, timeoutMs: MAX_BARRIER_WAIT_MS + 1 }],
    ["a fractional timeout", barrier(), { ...valid, timeoutMs: 1.5 }],
    ["a zero interval", barrier(), { ...valid, intervalMs: 0 }],
  ];
  for (const [what, input, options] of cases) {
    await assert.rejects(waitForBarrier(counting, input, options), assertBarrierError("barrier-invalid"), what);
  }
  assert.equal(reads, 0);
});

test("parseOperationTime reads exactly the operation_time ops-run prints, Timestamp(<t>, <i>)", () => {
  assert.deepEqual(parseOperationTime("Timestamp(1759572901, 7)"), { t: 1_759_572_901, i: 7 });
  assert.deepEqual(parseOperationTime("Timestamp(1, 0)"), { t: 1, i: 0 });
  for (const text of [
    "Timestamp(1759572901,7)",
    "Timestamp(1759572901, 7) ",
    "timestamp(1759572901, 7)",
    "Timestamp(0, 0)",
    "Timestamp(2147483648, 0)",
    "Timestamp(1, 4294967296)",
    "Timestamp(01, 7)",
    "{ t: 1759572901, i: 7 }",
    "",
  ]) {
    assert.throws(() => parseOperationTime(text), assertBarrierError("barrier-invalid"), text);
  }
});
