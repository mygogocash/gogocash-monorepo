// The lag-0 barrier wait (src/flip/barrier.ts; #3016, #3014; plan §8 step 2,
// §8.1 flip step 1 and §9.4 T+15) against the forward bridge running through
// main() on the real ports (src/connect.ts), a throwaway rs0 and an
// in-process PGlite, as test/rs0/fallback.rs0.test.ts runs it. The barrier is
// inserted exactly as ops-run's sync-barrier step inserts it: one {_id, at}
// document into sync_barrier with w: "majority", its operationTime being the
// clusterTime the wait compares.
//
// While the bridge runs, the barrier's group is held before it is applied:
// the wait keeps polling and does not report lag 0 until the group commits.
// Once the bridge has stopped, a new barrier times out with the value-free
// code barrier-timeout. Every value is synthetic.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { PGlite } from "@electric-sql/pglite";
import { MongoClient, type Db } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { preOpenCheck } from "../../src/capture/preopen.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import type { StreamBatch } from "../../src/capture/stream.ts";
import { connectPorts } from "../../src/connect.ts";
import { BarrierError, waitForBarrier } from "../../src/flip/barrier.ts";
import { EXIT, main, type Ports } from "../../src/main.ts";
import { tsToInt64 } from "../../src/state/store.ts";
import { testRegistry } from "../support/applier-suite.ts";
import { pgliteSqlClient, pgliteWriterLock } from "../support/pglite.ts";
import { keyIs, operationTimeOf, rs0Test, type Rs0 } from "./harness.ts";

type BridgePorts = Ports<StreamBatch, TxnGroup>;

/** Never connected: the targets below hand the bridge PGlite instead. */
const PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";

/** The replica set's loopback host:port, as a URI authority. */
function authorityOf(rs: Rs0): string {
  const first = rs.client.options.hosts[0];
  assert.ok(first?.host !== undefined && first.host !== null && first.port !== undefined);
  return `${first.host.includes(":") ? `[${first.host}]` : first.host}:${first.port}`;
}

/** A barrier _id of the shape ops-run writes: the UTC second and 32 random bits. */
function barrierId(): string {
  const iso = new Date().toISOString();
  const second = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return `barrier-${second}-${randomBytes(4).toString("hex")}`;
}

/** The insert ops-run's sync-barrier step sends; returns its operationTime. */
async function writeBarrier(db: Db, id: string): Promise<OplogTs> {
  const reply = await db.command({
    insert: "sync_barrier",
    documents: [{ _id: id, at: new Date() }],
    ordered: true,
    writeConcern: { w: "majority" },
  });
  return operationTimeOf(reply);
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

rs0Test("with the forward bridge running, the wait returns lag 0 only after the barrier's group commits; a stopped bridge times out with barrier-timeout", async (rs) => {
  const db = rs.database("barrier");
  await rs.createCollection(db, "sync_barrier");
  await rs.createCollection(db, "widgets");
  const ns = `${db.databaseName}.sync_barrier`;
  // Throwaway set only: an image window that covers the start.
  await rs.setImageExpiry(3600);
  const start = operationTimeOf(await db.command({ insert: "widgets", documents: [{ _id: "w-0", n: 0 }] }));
  const meta = JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 1, first_ts: start, last_ts: start } });

  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  let output = "";
  const write = { write: (chunk: string) => (output += chunk) };
  const id = barrierId();
  const gate = deferred();
  const reached = deferred();
  let committed = false;
  let stop = false;

  // The real ports, with a pre-open margin of 0 (a set minutes old holds no
  // 24 h of oplog), the barrier's group held at the gate until released, and
  // a stream that ends on the first batch after `stop`.
  const adjust = (ports: BridgePorts): BridgePorts => ({
    ...ports,
    preOpen: (from, options) => preOpenCheck(rs.client, from, new Date(), { marginSeconds: 0, resumeAt: options?.resumeAt ?? null }),
    applier: {
      apply: async (group) => {
        const barrierGroup = group.results.some((result) => result.ns === ns && keyIs(result.documentKey, id));
        if (barrierGroup) {
          reached.resolve();
          await gate.promise;
        }
        const outcome = await ports.applier.apply(group);
        if (barrierGroup) committed = true;
        return outcome;
      },
      resumeFrom: (token, epoch) => ports.applier.resumeFrom(token, epoch),
    },
    stream: (from) =>
      (async function* () {
        const deadline = Date.now() + 90_000;
        for await (const batch of ports.stream(from)) {
          yield batch;
          if (stop || Date.now() > deadline) return;
        }
      })(),
  });
  const run = (argv: readonly string[], ports?: (ports: BridgePorts) => BridgePorts) =>
    main<StreamBatch, TxnGroup>(argv, {
      env: {
        SYNC_BRIDGE_MONGO_URI: `mongodb://${authorityOf(rs)}/${db.databaseName}?directConnection=true`,
        SYNC_BRIDGE_PG_URL: PG_URL,
      },
      stdout: write,
      stderr: write,
      readFile: async () => meta,
      now: () => new Date(),
      connect: async (config) => {
        const real: BridgePorts = await connectPorts(config, {
          registry: () => testRegistry(),
          targets: (target) => ({
            mongo: new MongoClient(target.mongo.uri, { serverSelectionTimeoutMS: 10_000 }),
            // PGlite outlives each run; the test closes it.
            sql: { ...sql, end: async () => undefined },
            lock: pgliteWriterLock(pg),
          }),
          now: () => new Date(),
        });
        return ports === undefined ? real : ports(real);
      },
      alerts: { send: async () => undefined },
      heartbeat: { beat: () => undefined, stop: () => undefined },
    });

  let running: Promise<number> | undefined;
  try {
    assert.equal(await run(["init", "--archive-meta", "/evidence/archive.meta.json"]), EXIT.OK, output);
    running = run(["run"], adjust);

    const at = await writeBarrier(db, id);
    // One more write, so the barrier's group closes on the key change at once.
    await db.command({ insert: "widgets", documents: [{ _id: "w-1", n: 1 }] });

    let settled = false;
    const waiting = waitForBarrier(sql, { database: db.databaseName, id, clusterTime: at }, { timeoutMs: 90_000, intervalMs: 100 }).then(
      (result) => {
        settled = true;
        assert.ok(committed, "lag 0 was reported before the barrier's group committed");
        return result;
      },
    );
    // A bridge that stops, or a wait that ends, before the group is reached
    // fails here at once rather than at the test timeout.
    const bridge = running;
    await Promise.race([
      reached.promise,
      bridge.then((code) => assert.fail(`the bridge exited ${code} before the barrier's group: ${output}`)),
      waiting.then(() => assert.fail("lag 0 was reported before the barrier's group was reached")),
    ]);
    // The group is held: the wait keeps polling and must not see lag 0.
    await sleep(1_500);
    assert.equal(settled, false, "lag 0 was reported while the barrier's group was held");
    gate.resolve();

    const result = await waiting;
    assert.equal(result.lag, 0);
    assert.deepEqual(result.appliedAt, at);
    assert.ok(compareTs(result.checkpointAt, at) >= 0);
    assert.ok(result.polls > 1, "the wait polled while the group was held");

    // raw-only: one raw.docs row at the insert's operationTime, no typed table.
    const { rows } = await sql.query<{ cluster_time: bigint }>("SELECT cluster_time FROM raw.docs WHERE ns = $1::text", [ns]);
    assert.deepEqual(rows.map((row) => row.cluster_time), [tsToInt64(at)]);
    const { rows: tables } = await sql.query<{ n: bigint }>(
      "SELECT count(*)::bigint AS n FROM information_schema.tables WHERE table_name LIKE '%sync_barrier%'",
    );
    assert.equal(tables[0]!.n, 0n);

    // Stop the bridge: one more write delivers the batch that ends the stream.
    stop = true;
    await db.command({ insert: "widgets", documents: [{ _id: "w-2", n: 2 }] });
    assert.equal(await bridge, EXIT.OK, output);

    // With the bridge stopped, a new barrier is never applied: the wait ends
    // at its bound with a code alone.
    const later = barrierId();
    const laterAt = await writeBarrier(db, later);
    await assert.rejects(
      waitForBarrier(sql, { database: db.databaseName, id: later, clusterTime: laterAt }, { timeoutMs: 1_500, intervalMs: 100 }),
      (error: unknown) => error instanceof BarrierError && error.code === "barrier-timeout" && error.message === "barrier-timeout",
    );
    assert.ok(!output.includes(id) && !output.includes(later), "the bridge never prints a barrier id");
  } finally {
    // A failed assertion must not close PGlite under a running bridge: the
    // stream ends on its next batch, at most one await period away.
    gate.resolve();
    stop = true;
    await running?.catch(() => undefined);
    await pg.close();
  }
});
