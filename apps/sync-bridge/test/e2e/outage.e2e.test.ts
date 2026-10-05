// Engine outages on the real engines (#3018; plan §14.2-B "a compute restart
// mid-group", which Amendment A1 makes a primary failover mid-group). A stage
// child runs the bridge's real composition on rs0 and Postgres 17, and the
// test stops and starts the engine containers under it (docker stop, then
// docker start, of the containers SYNC_BRIDGE_TEST_PG_CONTAINER and
// SYNC_BRIDGE_TEST_MONGO_CONTAINER name). pg_terminate_backend, the direct
// half of a failover, is ./commit-ambiguity.e2e.test.ts's.
//
// - Postgres stopped mid-group: the child stops itself inside a group's apply
//   transaction, after its 4th statement, and the postgres:17 container is
//   stopped under it: the fast shutdown ends every session, the writer
//   lock's with it. Continued, the group's next statement fails and the lock
//   is gone, so the bridge marks nothing. It waits for the writer lock while
//   the port refuses connections (cause ECONNREFUSED), takes it again in the
//   same process once the container is started, with the next writer epoch,
//   and resumes from the stored token. The one process lives through it and
//   exits 0 at the end marker; nothing is HALTED or RESEED_REQUIRED, and the
//   oracle is exact.
// - Postgres stopped while the bridge holds the lock and nothing is in
//   flight: the same from an idle bridge, stopped from outside; a transaction
//   written after the restart applies in the same process.
// - mongod restarted mid-group: the child stops itself once the group before
//   a 40-event transaction has closed. That group closes only when the
//   transaction's first event arrives, and a batch holds 4 events, so the
//   grouper holds the start of the transaction. The single-member rs0 mongod
//   is restarted and the child continued: the closed group commits, the
//   stream's cursor died with the server, and the run halts on a server code
//   (exit 4, never RESEED) with nothing of the open transaction applied. One
//   clear-halt and the next run resume from the stored token: no gap and no
//   duplicate. A halt is the bridge's rule for a lost stream today: a
//   transient driver error halts as network-error (src/main.ts
//   classifyError), and nothing resumes the stream in process.
//
// SIGSTOP holds the child still while an engine goes down, so the child meets
// the outage only once it is complete: its first new connection is refused,
// as in a failover window, rather than racing the server's shutdown.
//
// The Postgres cases need SYNC_BRIDGE_TEST_PG_URL and the Postgres container;
// the mongod case runs on either backend and needs the mongod container.
// Without its container a case skips, unless SYNC_BRIDGE_REQUIRE_OUTAGE=1 (the
// conformance workflow) fails it instead. Every case starts its container
// again, whatever happened.
//
// Run with --test-concurrency=1 (npm run test:e2e). Synthetic data only.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Db, Document } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { int64ToTs, tsToInt64 } from "../../src/state/store.ts";
import { operationTimeOf, type Rs0 } from "../rs0/harness.ts";
import {
  assertExit,
  assertOracle,
  engineContainer,
  MONGO_CONTAINER,
  ON_PG,
  openScenario,
  OUTAGE_REQUIRED,
  PG_CONTAINER,
  readReference,
  siwe,
  storeState,
  transaction,
  waitApplied,
  waitForPg,
  waitForPrimary,
  writeEnd,
  writerEpoch,
  writeWorkload,
  type ChildProcessHandle,
  type ChildResult,
  type EngineContainer,
  type RefEvent,
  type Scenario,
} from "./harness.ts";
import { e2eTest } from "./e2e-test.ts";

/** Small batches, so a transaction spans several of them. */
const BATCH = 4;
/** Generous: node, the driver and an engine restart on a loaded runner. */
const CHILD_TIMEOUT_MS = 420_000;
/** Each wait for the child or an engine. */
const STEP_MS = 120_000;
const TEST_TIMEOUT_MS = 600_000;

/** Inside the 6th group's apply transaction, after its 4th statement (./commit-ambiguity's failover cut). */
const MID_GROUP = "tx-stmt-3:6";
/** A refused lock session's wait line (src/main.ts takeWriterLock). */
const REFUSED_WAIT = /waiting for the writer lock \(attempt \d+, cause ECONNREFUSED\)/;
const RETAKEN = /took the writer lock again(?: after (\d+) attempts?)? \(writer epoch (\d+)\)/;
/** What any halt or re-seed prints (src/main.ts); an outage the bridge waits out prints neither. */
const MARKED = /RESEED_REQUIRED|marked HALTED|halted \(/;
/**
 * What the run halts on when its cursor's server restarted: the restarted
 * server no longer knows the cursor, or the driver lost the connection.
 */
const RESTART_CODES = new Set(["CursorNotFound", "network-error"]);

type Keyed = { _id: string } & Document;

/** Why a case cannot run here, or null. */
function missing(needs: "pg" | "mongo"): string | null {
  if (needs === "mongo") return MONGO_CONTAINER === undefined ? "SYNC_BRIDGE_TEST_MONGO_CONTAINER is not set" : null;
  if (!ON_PG) return "needs a Postgres backend (SYNC_BRIDGE_TEST_PG_URL): PGlite has no server to stop";
  return PG_CONTAINER === undefined ? "SYNC_BRIDGE_TEST_PG_CONTAINER is not set" : null;
}

/** Registers an outage case: skipped without its engine, failed instead under SYNC_BRIDGE_REQUIRE_OUTAGE=1. */
function outageTest(name: string, needs: "pg" | "mongo", body: (rs: Rs0, engine: EngineContainer) => Promise<void>): void {
  const why = missing(needs);
  if (why !== null && !OUTAGE_REQUIRED) {
    test(name, { skip: why }, () => {});
    return;
  }
  e2eTest(
    name,
    async (rs) => {
      if (why !== null) assert.fail(`SYNC_BRIDGE_REQUIRE_OUTAGE=1 but ${why}`);
      await body(rs, engineContainer(needs === "pg" ? PG_CONTAINER! : MONGO_CONTAINER!));
    },
    TEST_TIMEOUT_MS,
  );
}

/**
 * Stops Postgres under the stopped child and continues it, waits until the
 * child's re-take is refused, starts Postgres and waits for the re-take.
 */
async function postgresOutage(scenario: Scenario, postgres: EngineContainer, child: ChildProcessHandle): Promise<void> {
  await postgres.stop();
  child.signal("SIGCONT");
  await child.waitForOutput(REFUSED_WAIT, STEP_MS);
  await postgres.start();
  await waitForPg(scenario, STEP_MS);
  await child.waitForOutput(RETAKEN, STEP_MS);
}

/**
 * The one child lived through the outage: it waited out the refused port,
 * took the lock again once with the next epoch, resumed from the stored
 * token, marked nothing, and ended at its end marker.
 */
function assertRetaken(result: ChildResult, epochBefore: bigint, what: string): void {
  assertExit(result, 0, what);
  const { output } = result;
  assert.match(output, REFUSED_WAIT, `${what}: the re-take waited while the port refused connections`);
  assert.match(output, /taking the writer lock again, then resuming from the stored checkpoint/, `${what}: the lost lock was noticed`);
  const retakes = [...output.matchAll(new RegExp(RETAKEN, "g"))];
  assert.equal(retakes.length, 1, `${what}: one in-process re-take\n${output}`);
  assert.equal(BigInt(retakes[0]![2]!), epochBefore + 1n, `${what}: the re-take claimed the next writer epoch`);
  // The first pass started at the archive start, so only the pass after the re-take resumes.
  assert.match(output, /resuming from the stored token/, `${what}: the pass after the re-take resumed from the stored token`);
  assert.doesNotMatch(output, MARKED, `${what}: nothing was marked HALTED or RESEED_REQUIRED`);
  assert.match(output, /the stream ended after \d+ batches; \d+ groups applied/, `${what}: the same process reached the end marker`);
}

/** The clusterTime of the last event strictly between `after` and `before`: the group written in between. */
function groupBetween(reference: readonly RefEvent[], after: OplogTs, before: OplogTs): OplogTs {
  const [low, high] = [tsToInt64(after), tsToInt64(before)];
  const inside = reference.filter((event) => event.ct > low && event.ct < high);
  assert.ok(inside.length > 0, "the reference holds the group");
  return int64ToTs(inside.reduce((max, event) => (event.ct > max ? event.ct : max), 0n));
}

outageTest(
  "Postgres stopped mid-group, then started: the bridge waits out ECONNREFUSED, takes the writer lock again in process with the next epoch, never exits, and the oracle is exact",
  "pg",
  async (rs, postgres) => {
    const scenario = await openScenario(rs, "pg_outage_group");
    let child: ChildProcessHandle | null = null;
    try {
      const workload = await writeWorkload(scenario.db);
      const reference = await readReference(scenario.db, scenario.startAt, workload.tail);
      child = scenario.start(["run"], { pauseAt: MID_GROUP, until: workload.end, batchSize: BATCH, timeoutMs: CHILD_TIMEOUT_MS });
      await child.paused(STEP_MS);
      // The paused transaction holds the checkpoint row FOR UPDATE; a plain read does not wait for it.
      const epoch = await writerEpoch(scenario);
      await postgresOutage(scenario, postgres, child);
      const result = await child.done;
      child = null;

      assertRetaken(result, epoch, "Postgres stopped mid-group");
      assert.equal((await storeState(scenario)).state, "STREAMING");
      assert.equal(await writerEpoch(scenario), epoch + 1n, "one claim after the outage");
      const report = await assertOracle(scenario, reference, "the end after Postgres stopped mid-group", { final: workload.end });
      assert.equal(report.diffs, 0);
    } finally {
      child?.kill();
      await child?.done;
      await postgres.start();
      await waitForPg(scenario, STEP_MS);
      await scenario.close();
    }
  },
);

/** Writes before the idle outage: a base for each collection the transaction after it touches. */
async function writeBeforeOutage(db: Db): Promise<{ end: OplogTs; tail: OplogTs }> {
  const docs = db.collection<Keyed>("docs");
  await docs.insertOne({ _id: "b-1", n: 1 });
  await docs.insertOne({ _id: "b-2", n: 2 });
  await db.collection<Keyed>("plain").insertOne({ _id: "bp-1", n: 1, o: { a: 1 } });
  await db.collection("siwenonces").insertOne(siwe(30, "before-outage-30"));
  return writeEnd(db);
}

/** One transaction over every base the outage left behind (plain's update is rebuilt from its delta), then an end marker. */
async function writeAfterRestart(db: Db): Promise<{ end: OplogTs; tail: OplogTs }> {
  const docs = db.collection<Keyed>("docs");
  await transaction(db, async (session) => {
    await docs.insertOne({ _id: "a-1", n: 1 }, { session });
    await docs.updateOne({ _id: "b-1" }, { $set: { after: true } }, { session });
    await docs.deleteOne({ _id: "b-2" }, { session });
    await db.collection<Keyed>("plain").updateOne({ _id: "bp-1" }, { $set: { "o.b": 2 }, $inc: { n: 1 } } as Document, { session });
    await db.collection("siwenonces").updateOne({ _id: siwe(30, "")._id }, { $set: { nonce: "after-restart-30" } }, { session });
  });
  return writeEnd(db);
}

outageTest(
  "Postgres stopped while the bridge holds the writer lock and nothing is in flight, then started: it waits out ECONNREFUSED, takes the lock again in process with the next epoch, and applies the writes after the restart",
  "pg",
  async (rs, postgres) => {
    const scenario = await openScenario(rs, "pg_outage_idle");
    let child: ChildProcessHandle | null = null;
    try {
      const before = await writeBeforeOutage(scenario.db);
      // The run ends at the first group committed past this second: the
      // transaction written after the restart, seconds later.
      const until: OplogTs = { t: before.tail.t + 1, i: 0 };
      child = scenario.start(["run"], { until, batchSize: BATCH, timeoutMs: CHILD_TIMEOUT_MS });
      await waitApplied(scenario, before.end, STEP_MS);
      const epoch = await writerEpoch(scenario);
      child.signal("SIGSTOP");
      await child.stopped(STEP_MS);
      await postgresOutage(scenario, postgres, child);

      const after = await writeAfterRestart(scenario.db);
      const reference = await readReference(scenario.db, scenario.startAt, after.tail);
      const written = groupBetween(reference, before.tail, after.end);
      assert.ok(tsToInt64(written) >= tsToInt64(until), "the transaction after the restart is past the run's end");
      const result = await child.done;
      child = null;

      assertRetaken(result, epoch, "Postgres stopped while idle");
      assert.equal((await storeState(scenario)).state, "STREAMING");
      assert.equal(await writerEpoch(scenario), epoch + 1n, "one claim after the outage");
      // final: the transaction written after the restart is applied (the
      // end marker after it may be too, when one batch closes both).
      const collections = ["docs", "plain", "siwenonces", "_markers"];
      const report = await assertOracle(scenario, reference, "the end after Postgres stopped while idle", { final: written, collections });
      assert.equal(report.diffs, 0);
    } finally {
      child?.kill();
      await child?.done;
      await postgres.start();
      await waitForPg(scenario, STEP_MS);
      await scenario.close();
    }
  },
);

/** The groups before the closing one in writeOpenGroupWorkload. */
const GROUPS_BEFORE = 5;
/** More events than a batch holds, so no batch can close it whole. */
const OPEN_EVENTS = 40;

/**
 * Five single-write groups, a delete (group 6, the one paused after), then
 * one 40-event transaction whose first event closes group 6, then an end
 * marker. Returns group 6's clusterTime.
 */
async function writeOpenGroupWorkload(db: Db): Promise<{ closed: OplogTs; end: OplogTs; tail: OplogTs }> {
  const docs = db.collection<Keyed>("docs");
  const plain = db.collection<Keyed>("plain");
  const siwes = db.collection("siwenonces");
  for (let n = 1; n <= 3; n += 1) await docs.insertOne({ _id: `m-${n}`, n });
  await plain.insertOne({ _id: "mp-1", n: 1, arr: [1] });
  const nonce = siwe(10, "open-group-10");
  await siwes.insertOne(nonce);
  const closed = operationTimeOf(await db.command({ delete: "docs", deletes: [{ q: { _id: "m-3" }, limit: 1 }] }));
  // 30 + 5 + 5 = OPEN_EVENTS events.
  await transaction(db, async (session) => {
    for (let n = 1; n <= 30; n += 1) await docs.insertOne({ _id: `w-${n}`, n }, { session });
    for (let n = 1; n <= 5; n += 1) await docs.updateOne({ _id: `w-${n}` }, { $inc: { n: 100 } } as Document, { session });
    await docs.deleteOne({ _id: "w-6" }, { session });
    await docs.updateOne({ _id: "m-1" }, { $set: { touched: true } }, { session });
    // No images: rebuilt from its delta, and checked against the source at
    // the transaction's clusterTime, which is before the restart.
    await plain.updateOne({ _id: "mp-1" }, { $push: { arr: 2 } } as Document, { session });
    await siwes.updateOne({ _id: nonce._id }, { $set: { nonce: "open-group-10-w" } }, { session });
    await siwes.insertOne(siwe(11, "open-group-11"), { session });
  });
  return { closed, ...(await writeEnd(db)) };
}

outageTest(
  "the rs0 mongod restarted mid-group: the run halts on a server code, never RESEED, with nothing of the open transaction applied; one clear-halt resumes from the stored token with no gap and no duplicate",
  "mongo",
  async (rs, mongod) => {
    const scenario = await openScenario(rs, "mongod_restart");
    let child: ChildProcessHandle | null = null;
    try {
      const workload = await writeOpenGroupWorkload(scenario.db);
      const reference = await readReference(scenario.db, scenario.startAt, workload.tail);
      const open = reference.filter((event) => event.ct > tsToInt64(workload.closed) && event.ct < tsToInt64(workload.end));
      assert.equal(open.length, OPEN_EVENTS, "the open transaction's events, between the closed group and the end marker");
      const collections = ["docs", "plain", "siwenonces", "_markers"];
      child = scenario.start(["run"], {
        pauseAt: `after-group-closed:${GROUPS_BEFORE + 1}`,
        until: workload.end,
        batchSize: BATCH,
        timeoutMs: CHILD_TIMEOUT_MS,
      });
      await child.paused(STEP_MS);
      await mongod.stop();
      await mongod.start();
      await waitForPrimary(rs, STEP_MS);
      child.signal("SIGCONT");
      const halted = await child.done;
      child = null;

      assertExit(halted, 4, "the run after the mongod restart");
      const { state, reason } = await storeState(scenario);
      assert.equal(state, "HALTED", "a halt, never RESEED_REQUIRED");
      assert.ok(reason !== null && RESTART_CODES.has(reason), `the halt is the restart's (${reason})\n${halted.output}`);
      // The closed group was the run's last: the open transaction never closed.
      assert.match(halted.output, new RegExp(`halted \\(${reason}\\) after \\d+ batches; ${GROUPS_BEFORE + 1} groups applied`));
      const atHalt = await assertOracle(scenario, reference, "halted by the mongod restart", { state: "HALTED", collections });
      assert.deepEqual(atHalt.resumeAt, workload.closed, "the closed group committed and nothing of the open transaction did");

      // The operator's recovery: clear-halt on preview with the stored reason, then run.
      const clear = await scenario.run(["clear-halt", "--reason", reason, "--operator", "e2e", "--environment", "preview"]);
      assertExit(clear, 0, `clear-halt of ${reason}`);
      const resumed = await scenario.run(["run"], { until: workload.end, batchSize: BATCH, timeoutMs: CHILD_TIMEOUT_MS });
      assertExit(resumed, 0, "the run after the clear");
      assert.match(resumed.output, /resuming from the stored token/, "the run resumed from the stored token");
      const report = await assertOracle(scenario, reference, "the end after the mongod restart", { final: workload.end, collections });
      assert.equal(report.diffs, 0);
    } finally {
      child?.kill();
      await child?.done;
      await mongod.start();
      await waitForPrimary(rs, STEP_MS);
      await scenario.close();
    }
  },
);
