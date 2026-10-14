// The caught-up heartbeat (W1 S4a; apps/admin-api README gaps 1 and 10): the
// bridge stamps sync.checkpoint.caught_up_at with the database clock of the
// writing statement and caught_up_through with the cluster time it attests,
// only under the writer epoch it claimed, only while STREAMING and never
// backwards, and every change of state clears both. The admin session
// snapshot ages the stamp on the database clock alone (packages/db
// src/ddl/admin-session.ts), so a quiet database reads as fresh and a stopped
// or crashed bridge closes the admin gate. PGlite only; every value is
// synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { EXIT, main } from "../src/main.ts";
import type { SqlClient, SqlParam, SqlQueryable } from "../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore, StoreError, tsToInt64 } from "../src/state/store.ts";
import { pgliteSqlClient, pgliteWriterLock } from "./support/pglite.ts";

const START: OplogTs = { t: 1_759_000_000, i: 7 };
const T0: OplogTs = { t: 1_759_000_600, i: 2 };
const AT: OplogTs = { t: 1_759_000_700, i: 3 };
const LATER: OplogTs = { t: 1_759_000_701, i: 1 };

async function fresh() {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  return { db, sql, store: createCheckpointStore(sql) };
}

/** Claims the next writer epoch, as the writer lock does. */
const claim = async (sql: SqlQueryable) =>
  (await sql.query<{ writer_epoch: bigint }>("UPDATE sync.checkpoint SET writer_epoch = writer_epoch + 1 WHERE id = 1 RETURNING writer_epoch"))
    .rows[0]!.writer_epoch;

/** The database clock now, in whole epoch microseconds. */
const dbNowUs = async (sql: SqlQueryable) =>
  (await sql.query<{ us: bigint }>("SELECT (extract(epoch FROM statement_timestamp()) * 1000000)::bigint AS us")).rows[0]!.us;

/** The heartbeat columns (the stamp in epoch microseconds), the state and updated_at. */
async function rowOf(sql: SqlQueryable) {
  const { rows } = await sql.query<{ state: string; at_us: bigint | null; through: bigint | null; updated_at: unknown }>(
    `SELECT state, (extract(epoch FROM caught_up_at) * 1000000)::bigint AS at_us,
            caught_up_through AS through, updated_at::text AS updated_at
     FROM sync.checkpoint WHERE id = 1`,
  );
  return rows[0]!;
}

/** The heartbeat's age as the admin snapshot reads it: the database clock minus the stamp, in whole ms. */
const ageMsOf = async (sql: SqlQueryable) =>
  (
    await sql.query<{ age_ms: bigint | null }>(
      "SELECT floor(extract(epoch FROM statement_timestamp() - caught_up_at) * 1000)::bigint AS age_ms FROM sync.checkpoint WHERE id = 1",
    )
  ).rows[0]!.age_ms;

/** Sets the heartbeat columns directly, as a row the store did not write. */
const stampDirectly = (sql: SqlQueryable) =>
  sql.query("UPDATE sync.checkpoint SET caught_up_at = statement_timestamp(), caught_up_through = $1::bigint WHERE id = 1", [tsToInt64(AT)]);

const isEpochFenced = (error: unknown) => error instanceof StoreError && error.code === "writer-epoch-fenced";

test("markCaughtUp stamps the database clock of its own statement and the attested cluster time, and sends no time of its own", async () => {
  const { db, sql } = await fresh();
  const sent: Array<{ text: string; params: readonly SqlParam[] }> = [];
  const recording: SqlClient = {
    query: (text, params) => {
      sent.push({ text, params: params ?? [] });
      return sql.query(text, params);
    },
    transaction: (fn) => sql.transaction(fn),
  };
  const store = createCheckpointStore(recording);
  await store.init({ startAt: START, t0: T0 });
  const epoch = await claim(sql);
  const updatedBefore = (await rowOf(sql)).updated_at;

  const before = await dbNowUs(sql);
  sent.length = 0;
  assert.equal(await store.markCaughtUp(AT, { epoch }), true);
  const after = await dbNowUs(sql);

  const row = await rowOf(sql);
  assert.equal(row.state, "STREAMING");
  assert.equal(row.through, tsToInt64(AT), "(t << 32) | i, as the sync tables hold a cluster time");
  assert.ok(row.at_us !== null && before <= row.at_us && row.at_us <= after, "stamped between the database clock reads around it");
  assert.equal(row.updated_at, updatedBefore, "updated_at keeps meaning: the state or the token changed");
  // One statement, two parameters: the mark and the epoch. No clock value
  // crosses from the bridge, so only the database clock is ever compared.
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]!.params, [tsToInt64(AT), epoch]);
  assert.match(sent[0]!.text, /caught_up_at = statement_timestamp\(\)/);
  await db.close();
});

test("the stamp is the statement's own time, never an enclosing transaction's start", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  const epoch = await claim(sql);
  const { began, before } = await sql.transaction(async (tx) => {
    const began = (await tx.query<{ us: bigint }>("SELECT (extract(epoch FROM transaction_timestamp()) * 1000000)::bigint AS us"))
      .rows[0]!.us;
    await tx.query("SELECT pg_sleep(0.05)");
    const before = await dbNowUs(tx);
    const inside: SqlClient = { query: (text, params) => tx.query(text, params), transaction: async (fn) => fn(tx) };
    assert.equal(await createCheckpointStore(inside).markCaughtUp(AT, { epoch }), true);
    return { began, before };
  });
  const row = await rowOf(sql);
  assert.ok(row.at_us !== null && row.at_us >= before, "statement_timestamp(), read when the statement ran");
  assert.ok(row.at_us - began >= 50_000n, "not now(): that would be the transaction's start, 50 ms earlier");
  await db.close();
});

test("markCaughtUp writes nothing and answers false: no row, HALTED, RESEED_REQUIRED, another writer epoch, or a mark older than the stored one", async () => {
  const { db, sql, store } = await fresh();
  assert.equal(await store.markCaughtUp(AT, { epoch: 1n }), false, "no checkpoint row");
  await store.init({ startAt: START, t0: T0 });
  const first = await claim(sql);

  await store.markHalted("image-missing", "apply");
  assert.equal(await store.markCaughtUp(AT, { epoch: first }), false, "HALTED");
  assert.deepEqual([(await rowOf(sql)).at_us, (await rowOf(sql)).through], [null, null]);
  await store.clearHalt({ reason: "image-missing", operator: "ops" });

  assert.equal(await store.markCaughtUp(AT, { epoch: first }), true);
  const written = await rowOf(sql);

  // Another process claimed the lock: the old holder's heartbeat is refused.
  const second = await claim(sql);
  assert.equal(await store.markCaughtUp(LATER, { epoch: first }), false, "another writer epoch");
  assert.deepEqual(await rowOf(sql), written);

  // Never backwards: an older mark is refused; the same mark stamps again.
  assert.equal(await store.markCaughtUp(LATER, { epoch: second }), true);
  const latest = await rowOf(sql);
  assert.equal(await store.markCaughtUp(AT, { epoch: second }), false, "a mark older than the stored one");
  assert.deepEqual(await rowOf(sql), latest);
  await sql.query("SELECT pg_sleep(0.01)");
  assert.equal(await store.markCaughtUp(LATER, { epoch: second }), true, "the same mark");
  const again = await rowOf(sql);
  assert.equal(again.through, tsToInt64(LATER));
  assert.ok(again.at_us! > latest.at_us!, "a new stamp");

  await store.markReseedRequired("ChangeStreamHistoryLost");
  assert.equal(await store.markCaughtUp({ t: LATER.t + 1, i: 1 }, { epoch: second }), false, "RESEED_REQUIRED");
  assert.deepEqual([(await rowOf(sql)).at_us, (await rowOf(sql)).through], [null, null]);
  await db.close();
});

test("markCaughtUp rejects, writing nothing, for a mark the int64 column cannot order and for a SQL failure", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  const epoch = await claim(sql);
  await assert.rejects(store.markCaughtUp({ t: 2 ** 31, i: 0 }, { epoch }), (error: unknown) => error instanceof StoreError && error.code === "ts-out-of-range");
  assert.deepEqual([(await rowOf(sql)).at_us, (await rowOf(sql)).through], [null, null]);
  // A store without the columns (applied before control-schema.sql had them) is a failure, not a refusal.
  await sql.query("ALTER TABLE sync.checkpoint DROP COLUMN caught_up_at");
  await assert.rejects(store.markCaughtUp(AT, { epoch }), { name: "SqlError", sqlState: "42703" });
  await db.close();
});

test("every change of state clears both columns in the same UPDATE: markHalted, markReseedRequired, clearHalt and completeReseed", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  const epoch = await claim(sql);
  const cleared = async (label: string) => {
    const row = await rowOf(sql);
    assert.deepEqual([row.at_us, row.through], [null, null], label);
  };

  // markHalted, unfenced (clear-halt's paths) and fenced by the current epoch (run's).
  assert.equal(await store.markCaughtUp(AT, { epoch }), true);
  await store.markHalted("image-missing", "apply");
  await cleared("markHalted");
  await store.clearHalt({ reason: "image-missing", operator: "ops" });
  assert.equal(await store.markCaughtUp(AT, { epoch }), true);
  await store.markHalted("image-missing", "apply", { epoch });
  await cleared("markHalted with the writer's fence");

  // clearHalt: a HALTED row that still carries a stamp (one the store did not write).
  await stampDirectly(sql);
  await store.clearHalt({ reason: "image-missing", operator: "ops" });
  assert.equal((await rowOf(sql)).state, "STREAMING");
  await cleared("clearHalt");

  // markReseedRequired, fenced by the current epoch.
  assert.equal(await store.markCaughtUp(AT, { epoch }), true);
  await store.markReseedRequired("ChangeStreamHistoryLost", { epoch });
  await cleared("markReseedRequired");

  // completeReseed: a RESEED_REQUIRED row that still carries a stamp.
  await stampDirectly(sql);
  await store.completeReseed({ startAt: LATER, t0: LATER, operator: "ops.synthetic" });
  assert.equal((await rowOf(sql)).state, "STREAMING");
  await cleared("completeReseed: the new start must attest again");
  await db.close();
});

test("a mark the writer epoch refuses leaves the holder's heartbeat, and a halt over RESEED_REQUIRED changes nothing", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  const old = await claim(sql);
  const holder = await claim(sql);
  assert.equal(await store.markCaughtUp(AT, { epoch: holder }), true);
  const before = await rowOf(sql);
  await assert.rejects(store.markHalted("image-missing", "apply", { epoch: old }), isEpochFenced);
  await assert.rejects(store.markReseedRequired("ChangeStreamHistoryLost", { epoch: old }), isEpochFenced);
  assert.deepEqual(await rowOf(sql), before, "the superseded writer's marks change nothing, the heartbeat included");

  await store.markReseedRequired("ChangeStreamHistoryLost", { epoch: holder });
  const reseed = await rowOf(sql);
  await store.markHalted("image-missing", "apply", { epoch: holder });
  assert.deepEqual(await rowOf(sql), reseed);
  await db.close();
});

test("the admin snapshot's age, on the database clock: from the stamp, growing while nothing writes, null once a halt clears it", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  const epoch = await claim(sql);
  assert.equal(await ageMsOf(sql), null, "no heartbeat before the first attestation");
  assert.equal(await store.markCaughtUp(AT, { epoch }), true);
  const fresh1 = await ageMsOf(sql);
  assert.ok(fresh1 !== null && fresh1 >= 0n && fresh1 < 5_000n, `a fresh heartbeat (${fresh1} ms)`);
  await sql.query("SELECT pg_sleep(0.1)");
  const aged = await ageMsOf(sql);
  assert.ok(aged !== null && aged - fresh1 >= 100n, "a bridge that stops writing ages on the database clock alone");
  await store.markHalted("image-missing", "apply", { epoch });
  assert.equal(await ageMsOf(sql), null);
  await db.close();
});

// ------------------------------------------------------------ through main(), with the real store

/** Satisfies the config's rules; nothing connects to either (the ports are injected). */
const ENV = {
  SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:27017/gogocash?replicaSet=rs0",
  SYNC_BRIDGE_PG_URL: "postgresql://127.0.0.1:5432/gogocash?sslmode=verify-full",
};

/** An idle batch, as src/capture/stream.ts yields one: its reply's operationTime and its token's clusterTime. */
interface IdleBatch {
  readonly operationTime: OplogTs;
  readonly resumeClusterTime: OplogTs;
}

/**
 * `run` over the real store and the PGlite writer lock: the stream yields one
 * idle batch at the run's clock, caught up, then ends or throws `fails`.
 */
async function runOnce(db: PGlite, sql: SqlClient, fails?: unknown) {
  let output = "";
  let attested: OplogTs | null = null;
  const lock = pgliteWriterLock(db);
  const code = await main<IdleBatch, never>(["run"], {
    env: ENV,
    stdout: { write: (chunk: string) => (output += chunk) },
    stderr: { write: (chunk: string) => (output += chunk) },
    readFile: async () => {
      throw new Error("run reads no file");
    },
    now: () => new Date(),
    connect: async () => ({
      store: createCheckpointStore(sql),
      writerLock: lock,
      preOpen: async () => ({ ok: true as const }),
      stream: () =>
        (async function* () {
          const now = { t: Math.floor(Date.now() / 1000), i: 1 };
          attested = now;
          yield { operationTime: now, resumeClusterTime: now };
          if (fails !== undefined) throw fails;
        })(),
      grouper: () => ({ push: () => [], open: false }),
      applier: {
        apply: async () => {
          throw new Error("no group closes");
        },
        resumeFrom: () => undefined,
      },
      probe: async () => {
        throw new Error("run never probes");
      },
      close: () => lock.close(),
    }),
  });
  return { code, output, attested: attested as OplogTs | null };
}

test("run attests an idle caught-up stream on the database clock under the epoch its lock claimed, and a halt in a later run clears it", async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  await createCheckpointStore(sql).init({ startAt: START, t0: T0 });

  const before = await dbNowUs(sql);
  const first = await runOnce(db, sql);
  const after = await dbNowUs(sql);
  assert.equal(first.code, EXIT.OK, first.output);
  assert.doesNotMatch(first.output, /caught-up heartbeat/);
  const row = await rowOf(sql);
  assert.equal(row.state, "STREAMING");
  assert.equal(row.through, tsToInt64(first.attested!), "the idle batch's token clusterTime");
  assert.ok(row.at_us !== null && before <= row.at_us && row.at_us <= after, "stamped on the database clock during the run");
  const epoch = (await sql.query<{ writer_epoch: bigint }>("SELECT writer_epoch FROM sync.checkpoint WHERE id = 1")).rows[0]!.writer_epoch;
  assert.equal(epoch, 1n, "the epoch the run's lock claimed");

  const halt = Object.assign(new Error("SENTINEL"), { name: "HaltError", code: "transform-failed", ns: null });
  const second = await runOnce(db, sql, halt);
  assert.equal(second.code, EXIT.HALTED, second.output);
  const halted = await rowOf(sql);
  assert.equal(halted.state, "HALTED");
  assert.deepEqual([halted.at_us, halted.through], [null, null], "a halted bridge attests nothing");
  assert.doesNotMatch(first.output + second.output, /SENTINEL/);
  await db.close();
});

// Security review L1 (W1 S4a): the bridge clears a stamp whose write finished
// after its evidence went stale. Only this writer's stamp at exactly that mark.
test("clearCaughtUp nulls only this writer's stamp at exactly that mark, and keeps the mark", async () => {
  const { db, sql, store } = await fresh();
  await store.init({ startAt: START, t0: T0 });
  const epoch = await claim(sql);
  assert.equal(await store.markCaughtUp(AT, { epoch }), true);

  assert.equal(await store.clearCaughtUp(LATER, { epoch }), false, "another mark: a newer stamp stands");
  assert.notEqual((await rowOf(sql)).at_us, null);
  assert.equal(await store.clearCaughtUp(AT, { epoch: epoch + 1n }), false, "another writer epoch");
  assert.notEqual((await rowOf(sql)).at_us, null);

  assert.equal(await store.clearCaughtUp(AT, { epoch }), true);
  const row = await rowOf(sql);
  assert.equal(row.at_us, null, "the snapshot then reads no heartbeat, so the gate refuses");
  assert.equal(row.through, tsToInt64(AT), "the mark stays, so it still never moves back");
  assert.equal(await store.markCaughtUp(AT, { epoch }), true, "the next heartbeat stamps again");
  assert.notEqual((await rowOf(sql)).at_us, null);
  await db.close();
});
