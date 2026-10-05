// `sync-bridge status` on a real server (#3020; runbook sections 6.1 and 8):
// on a throwaway rs0 and an in-process PGlite, status reports a backlog's lag
// through the real source probe (src/status/ports.ts), a wait with no bridge
// running times out, and --wait-lag-zero and --wait-past return only once
// main() with the real ports has committed the backlog. Only the Postgres
// client is swapped for PGlite. Every value is synthetic.

import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

import { PGlite } from "@electric-sql/pglite";
import { MongoClient, type Db } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import { preOpenCheck } from "../../src/capture/preopen.ts";
import type { StreamBatch } from "../../src/capture/stream.ts";
import { connectPorts } from "../../src/connect.ts";
import { EXIT, main, type Ports } from "../../src/main.ts";
import { connectStatusPorts } from "../../src/status/ports.ts";
import { runStatus, STATUS_EXIT } from "../../src/status/status.ts";
import { testRegistry } from "../support/applier-suite.ts";
import { pgliteSqlClient, pgliteWriterLock } from "../support/pglite.ts";
import { operationTimeOf, rs0Test, type Rs0 } from "./harness.ts";

type BridgePorts = Ports<StreamBatch, TxnGroup>;

/** Never connected: the targets below hand both commands PGlite instead. */
const PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";

/** The replica set's loopback host:port, as a URI authority. */
function authorityOf(rs: Rs0): string {
  const first = rs.client.options.hosts[0];
  assert.ok(first?.host !== undefined && first.host !== null && first.port !== undefined);
  return `${first.host.includes(":") ? `[${first.host}]` : first.host}:${first.port}`;
}

/** A tick in `clock`, a database no stream here reads: it moves the cluster time on. */
async function tick(clock: Db, n: number): Promise<OplogTs> {
  return operationTimeOf(await clock.command({ insert: "ticks", documents: [{ _id: n }] }));
}

async function insert(db: Db, id: string): Promise<OplogTs> {
  return operationTimeOf(await db.command({ insert: "widgets", documents: [{ _id: id, n: 1 }] }));
}

rs0Test(
  "status reports a backlog's lag; --wait-lag-zero and --wait-past return only once the bridge has committed it",
  async (rs) => {
    const db = rs.database("status");
    await rs.createCollection(db, "widgets");
    // Throwaway set only: an image window that covers the archive start.
    await rs.setImageExpiry(3600);
    const clock = rs.database("status_clock");

    // The archive ends just before the backlog: the stream starts there.
    const archiveEnd = await tick(clock, 0);
    const backlog: OplogTs[] = [];
    for (let n = 0; n < 5; n += 1) backlog.push(await insert(db, `old-${n}`));
    const first = backlog[0]!;
    const last = backlog.at(-1)!;
    // The cluster time moves 2 s past the first backlog write, so the lag shows in whole seconds.
    let ticks = 1;
    const deadline = Date.now() + 60_000;
    while (compareTs(await tick(clock, ticks++), { t: first.t + 2, i: 0 }) < 0) {
      assert.ok(Date.now() < deadline, "the cluster time did not move 2 s past the backlog in time");
      await sleep(250);
    }

    const pg = new PGlite();
    const sql = pgliteSqlClient(pg);
    const authority = authorityOf(rs);
    const env = { SYNC_BRIDGE_MONGO_URI: `mongodb://${authority}/${db.databaseName}?directConnection=true`, SYNC_BRIDGE_PG_URL: PG_URL };
    const log: string[] = [];
    let bridgeOutput = "";
    let waitsDone = false;

    const status = async (argv: readonly string[]) => {
      let stdout = "";
      let stderr = "";
      const code = await runStatus(argv, {
        env,
        stdout: { write: (chunk: string) => (stdout += chunk) },
        stderr: { write: (chunk: string) => (stderr += chunk) },
        now: () => new Date(),
        sleep: (ms) => sleep(ms),
        pollMs: 250,
        connect: async (config) =>
          connectStatusPorts(config, (target) => ({
            mongo: new MongoClient(target.mongo.uri, { serverSelectionTimeoutMS: 10_000 }),
            // PGlite outlives each command; the test closes it.
            sql: { ...sql, end: async () => undefined },
          })),
      });
      for (const text of [stdout, stderr]) assert.ok(!text.includes(authority), "status never prints the host");
      return { code, stdout, stderr };
    };

    const bridge = (argv: readonly string[]) =>
      main<StreamBatch, TxnGroup>(argv, {
        env,
        stdout: { write: (chunk: string) => (bridgeOutput += chunk) },
        stderr: { write: (chunk: string) => (bridgeOutput += chunk) },
        readFile: async () =>
          JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 1, first_ts: archiveEnd, last_ts: archiveEnd } }),
        now: () => new Date(),
        connect: async (config) => {
          const ports: BridgePorts = await connectPorts(config, {
            registry: () => testRegistry(),
            targets: (target) => ({
              mongo: new MongoClient(target.mongo.uri, { serverSelectionTimeoutMS: 10_000 }),
              sql: { ...sql, end: async () => undefined },
              lock: pgliteWriterLock(pg),
            }),
            now: () => new Date(),
          });
          return {
            ...ports,
            // Margin 0: a set minutes old holds no 24 h of oplog.
            preOpen: (start, options) => preOpenCheck(rs.client, start, new Date(), { marginSeconds: 0, resumeAt: options?.resumeAt ?? null }),
            applier: {
              apply: async (group) => {
                const outcome = await ports.applier.apply(group);
                log.push(compareTs(group.maxClusterTime, last) >= 0 ? "apply:last" : "apply:backlog");
                return outcome;
              },
              resumeFrom: (token, epoch) => ports.applier.resumeFrom(token, epoch),
            },
            // Ends once both waits have returned, or after 120 s.
            stream: (start) =>
              (async function* () {
                const until = Date.now() + 120_000;
                for await (const batch of ports.stream(start)) {
                  yield batch;
                  if (waitsDone || Date.now() > until) return;
                }
              })(),
          };
        },
      });

    // Writes to the clock database move the stream's postBatchResumeToken past
    // the last backlog group, so it closes without waiting for a no-op write.
    let ticking = false;
    const ticker = setInterval(() => {
      if (ticking) return;
      ticking = true;
      void tick(clock, ticks++).finally(() => (ticking = false));
    }, 500);

    try {
      assert.equal(await bridge(["init", "--archive-meta", "/evidence/archive.meta.json"]), EXIT.OK, bridgeOutput);

      // The backlog: nothing committed, the first backlog write is pending, the lag is over 0.
      const before = await status(["status", "--json"]);
      assert.equal(before.code, STATUS_EXIT.OK, before.stderr);
      const report = JSON.parse(before.stdout);
      assert.equal(report.state, "STREAMING");
      assert.equal(report.checkpoint.cluster_time, null);
      assert.deepEqual(report.source.first_pending, first);
      assert.ok(report.source.lag_seconds >= 2, `lag ${report.source.lag_seconds} s during the backlog`);

      // With no bridge running, a wait times out.
      const timedOut = await status(["status", "--wait-lag-zero", "--timeout", "1"]);
      assert.equal(timedOut.code, STATUS_EXIT.TIMED_OUT, timedOut.stderr);
      assert.match(timedOut.stderr, /timed out after 1 s waiting until the lag is 0 s/);

      // Both waits start before the bridge, and hold while nothing is committed.
      const lagZero = status(["status", "--json", "--wait-lag-zero", "--timeout", "180"]).then((result) => {
        log.push("wait:lag-zero");
        return result;
      });
      const past = status(["status", "--json", "--wait-past", `Timestamp(${last.t}, ${last.i})`, "--timeout", "180"]).then((result) => {
        log.push("wait:past");
        return result;
      });
      const both = Promise.all([lagZero, past]).finally(() => {
        waitsDone = true;
      });
      await sleep(2_000);
      assert.equal(log.length, 0, `neither wait returns while the backlog is uncommitted: ${log.join(" ")}`);

      assert.equal(await bridge(["run"]), EXIT.OK, bridgeOutput);
      const [zero, reached] = await both;
      assert.equal(zero.code, STATUS_EXIT.OK, zero.stderr);
      assert.equal(reached.code, STATUS_EXIT.OK, reached.stderr);
      const zeroReport = JSON.parse(zero.stdout);
      assert.equal(zeroReport.source.lag_seconds, 0);
      assert.equal(zeroReport.wait.outcome, "met");
      const pastReport = JSON.parse(reached.stdout);
      assert.deepEqual(pastReport.wait, { lag_zero: false, past: last, past_reached: true, timeout_seconds: 180, outcome: "met" });

      // Each wait returned only after the group holding the last backlog write committed.
      const committed = log.indexOf("apply:last");
      assert.ok(committed !== -1, `the last backlog group applied: ${log.join(" ")}`);
      assert.deepEqual(log.slice(0, committed), Array(backlog.length - 1).fill("apply:backlog"));
      assert.ok(log.indexOf("wait:past") > committed, `--wait-past returned after the commit: ${log.join(" ")}`);
      assert.ok(log.indexOf("wait:lag-zero") > committed, `--wait-lag-zero returned after the commit: ${log.join(" ")}`);

      // Idle afterwards: operationTime moves on (the clock writes) while the
      // checkpoint stays at the last backlog write, and the lag stays 0.
      while (compareTs(await tick(clock, ticks++), { t: last.t + 2, i: 0 }) < 0) await sleep(250);
      const idle = await status(["status", "--json"]);
      assert.equal(idle.code, STATUS_EXIT.OK, idle.stderr);
      const idleReport = JSON.parse(idle.stdout);
      assert.deepEqual(idleReport.checkpoint.cluster_time, last);
      assert.equal(idleReport.source.lag_seconds, 0);
      assert.ok(idleReport.source.operation_time.t >= last.t + 2, "operationTime is past the checkpoint");

      // The text report: the last backlog write, five groups and five inserts, lag 0.
      const after = await status(["status"]);
      assert.equal(after.code, STATUS_EXIT.OK, after.stderr);
      assert.match(after.stdout, new RegExp(`^sync-bridge: checkpoint: Timestamp\\(${last.t}, ${last.i}\\), \\d+ s old, committed at \\S+, history seq 5$`, "m"));
      assert.match(after.stdout, /^sync-bridge: lag: 0 s \(operationTime Timestamp\(\d+, \d+\)\); no change event after the checkpoint up to /m);
      assert.match(after.stdout, /^sync-bridge: stream counts: 5 events in 1 namespaces \(insert 5, update 0, replace 0, delete 0\)$/m);
    } finally {
      clearInterval(ticker);
      await pg.close();
    }
  },
  { timeout: 240_000 },
);
