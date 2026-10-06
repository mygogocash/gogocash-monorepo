// The dead-man's lag gate on a real server (#3020; plan §7.5, runbook
// section 8): a backlog more than 60 s behind Mongo's operationTime keeps the
// dead-man silent until the bridge catches up, through main() with the real
// ports (src/connect.ts) on a throwaway rs0 and an in-process PGlite. Only
// the Postgres client is swapped for PGlite, and the test ends the stream
// once the write it waits for has applied. Every value is synthetic.
//
// The backlog has to be old on the server's own clock, so the test waits
// about 62 s while it writes ticks to a database the stream does not read.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import { MongoClient, type Db } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { decodeEvent } from "../../src/capture/decode.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import { preOpenCheck } from "../../src/capture/preopen.ts";
import type { StreamBatch } from "../../src/capture/stream.ts";
import { connectPorts } from "../../src/connect.ts";
import { EXIT, main, type Alert, type Ports } from "../../src/main.ts";
import { testRegistry } from "../support/applier-suite.ts";
import { pgliteSqlClient, pgliteWriterLock } from "../support/pglite.ts";
import { capture, endMarker, hasMarker, marker, operationTimeOf, rs0Test, type Rs0 } from "./harness.ts";

type BridgePorts = Ports<StreamBatch, TxnGroup>;

/** Never connected: the targets below hand the bridge PGlite instead. */
const PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";

/** The replica set's loopback host:port, as a URI authority. */
function authorityOf(rs: Rs0): string {
  const first = rs.client.options.hosts[0];
  assert.ok(first?.host !== undefined && first.host !== null && first.port !== undefined);
  return `${first.host.includes(":") ? `[${first.host}]` : first.host}:${first.port}`;
}

/** A tick in `clock`, a database no stream here reads: it moves the cluster time on. Returns its operationTime. */
async function tick(clock: Db, n: number): Promise<OplogTs> {
  return operationTimeOf(await clock.command({ insert: "ticks", documents: [{ _id: n }] }));
}

async function insert(db: Db, id: string): Promise<OplogTs> {
  return operationTimeOf(await db.command({ insert: "widgets", documents: [{ _id: id, n: 1 }] }));
}

rs0Test("a real stream's batches carry the server's operationTime and the clusterTime of their postBatchResumeToken", async (rs) => {
  const db = rs.database("lag_fields");
  await rs.createCollection(db, "c");
  const begin = await marker(db);
  const writes: OplogTs[] = [];
  for (let n = 0; n < 5; n += 1) writes.push(operationTimeOf(await db.command({ insert: "c", documents: [{ _id: `c-${n}` }] })));
  const end = await endMarker(db);
  const { batches } = await capture(db, { kind: "archive", startAt: begin.at }, (groups) => hasMarker(groups, db, end.id), { batchSize: 2 });

  assert.ok(batches.length >= 3, `small batches (${batches.length})`);
  let checkedLastEvent = 0;
  for (const [k, batch] of batches.entries()) {
    assert.ok(batch.operationTime, `batch ${k} carries an operationTime`);
    assert.ok(batch.resumeClusterTime, `batch ${k} carries its token's clusterTime`);
    assert.ok(compareTs(batch.resumeClusterTime, batch.operationTime) <= 0, `batch ${k}: the token is not past operationTime`);
    assert.ok(compareTs(batch.operationTime, begin.at) >= 0, `batch ${k}: operationTime is not before the start`);
    const last = batch.events.at(-1);
    if (last === undefined || batch.postBatchResumeToken === null) continue;
    const decoded = decodeEvent(last);
    if (Buffer.from(decoded.token).equals(Buffer.from(batch.postBatchResumeToken))) {
      // The token is the last event's _id: it encodes that event's clusterTime.
      assert.deepEqual(batch.resumeClusterTime, decoded.clusterTime, `batch ${k}`);
      checkedLastEvent += 1;
    }
  }
  assert.ok(checkedLastEvent > 0, "at least one batch ends on its token's event");
  // The newest write is in no batch's future.
  assert.ok(compareTs(batches.at(-1)!.operationTime!, writes.at(-1)!) >= 0);
});

rs0Test(
  "a backlog more than 60 s behind operationTime keeps the dead-man silent until the bridge catches up (plan §7.5)",
  async (rs) => {
    const db = rs.database("lag");
    await rs.createCollection(db, "widgets");
    // Throwaway set only: an image window that covers the archive start.
    await rs.setImageExpiry(3600);

    const clock = rs.database("lag_clock");
    // The archive ends just before the backlog: the stream starts there.
    const archiveEnd = await tick(clock, 0);
    const backlog: OplogTs[] = [];
    for (let n = 0; n < 5; n += 1) backlog.push(await insert(db, `old-${n}`));
    const backlogEnd = backlog.at(-1)!;

    // Wait until the server's cluster time is 62 s past the backlog.
    const deadline = Date.now() + 120_000;
    for (let n = 1; compareTs(await tick(clock, n), { t: backlogEnd.t + 62, i: 0 }) <= 0; n += 1) {
      assert.ok(Date.now() < deadline, "the cluster time did not move 62 s past the backlog in time");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const fresh = await insert(db, "fresh");
    // One more write, so the fresh group closes on the key change.
    await insert(db, "fresh-tail");

    const pg = new PGlite();
    const sql = pgliteSqlClient(pg);
    const log: string[] = [];
    const alerts: Alert[] = [];
    let output = "";
    const meta = JSON.stringify({
      schema: "archive-meta/v1",
      namespaces: [],
      oplog: { entries: 1, first_ts: archiveEnd, last_ts: archiveEnd },
    });
    const run = (argv: readonly string[]) =>
      main<StreamBatch, TxnGroup>(argv, {
        env: { SYNC_BRIDGE_MONGO_URI: `mongodb://${authorityOf(rs)}/${db.databaseName}?directConnection=true`, SYNC_BRIDGE_PG_URL: PG_URL },
        stdout: { write: (chunk: string) => (output += chunk) },
        stderr: { write: (chunk: string) => (output += chunk) },
        readFile: async () => meta,
        now: () => new Date(),
        connect: async (config) => {
          const ports: BridgePorts = await connectPorts(config, {
            registry: () => testRegistry(),
            targets: (target) => ({
              mongo: new MongoClient(target.mongo.uri, { serverSelectionTimeoutMS: 10_000 }),
              // PGlite outlives each run; the test closes it.
              sql: { ...sql, end: async () => undefined },
              lock: pgliteWriterLock(pg),
            }),
            now: () => new Date(),
          });
          let done = false;
          return {
            ...ports,
            // Margin 0: a set minutes old holds no 24 h of oplog.
            preOpen: (start, options) => preOpenCheck(rs.client, start, new Date(), { marginSeconds: 0, resumeAt: options?.resumeAt ?? null }),
            applier: {
              apply: async (group) => {
                const outcome = await ports.applier.apply(group);
                const old = compareTs(group.maxClusterTime, backlogEnd) <= 0;
                log.push(old ? "apply:backlog" : "apply:fresh");
                if (compareTs(group.maxClusterTime, fresh) >= 0) done = true;
                return outcome;
              },
              resumeFrom: (token, epoch) => ports.applier.resumeFrom(token, epoch),
            },
            // Ends once the fresh write has applied, or after 30 s.
            stream: (start) =>
              (async function* () {
                const until = Date.now() + 30_000;
                for await (const batch of ports.stream(start)) {
                  yield batch;
                  if (done || Date.now() > until) return;
                }
              })(),
          };
        },
        alerts: { send: async (alert) => void alerts.push(alert) },
        heartbeat: { beat: () => void log.push("beat"), stop: () => void log.push("stop") },
      });

    try {
      assert.equal(await run(["init", "--archive-meta", "/evidence/archive.meta.json"]), EXIT.OK, output);
      assert.equal(await run(["run"]), EXIT.OK, output);

      const applied = log.filter((entry) => entry.startsWith("apply:"));
      assert.deepEqual(applied.slice(0, backlog.length), Array(backlog.length).fill("apply:backlog"), "every backlog group applied first");
      assert.ok(applied.includes("apply:fresh"), "the fresh write applied");
      // Silent through the whole backlog, pinged once caught up.
      const firstBeat = log.indexOf("beat");
      assert.ok(firstBeat > log.lastIndexOf("apply:backlog"), `no ping before the backlog is applied: ${log.join(" ")}`);
      assert.ok(log.slice(log.indexOf("apply:fresh")).includes("beat"), "the caught-up commit pings");
      assert.equal(log.at(-1), "stop");
      // The backlog's apply lag (over 60 s) pages lag-high once in the window.
      assert.deepEqual(alerts, [{ kind: "lag-high", code: "apply-lag-p99-high", ns: null }]);
      assert.match(output, /alert lag-high \(apply-lag-p99-high\); the apply-lag p99 over the last 5 min is above 15 s/);
    } finally {
      await pg.close();
    }
  },
  { timeout: 240_000 },
);
