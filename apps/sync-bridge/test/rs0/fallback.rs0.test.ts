// The empty-oplog fallback, the §7.3 drill and a real clear-halt, end to end
// through main() with the real ports (src/connect.ts) on a throwaway rs0 and
// an in-process PGlite (#3020 S4; plan §6.1, §7 errors and §7.3). Only the
// Postgres client is swapped for PGlite, and the stream is ended by the test
// once the write it waits for has applied. Every value is synthetic.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import { BSON, MongoClient, type Db } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { preOpenCheck } from "../../src/capture/preopen.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import type { StreamBatch } from "../../src/capture/stream.ts";
import { connectPorts } from "../../src/connect.ts";
import { EXIT, main, type Alert, type Ports } from "../../src/main.ts";
import { createCheckpointStore, snapshotSrcTs, tsToInt64 } from "../../src/state/store.ts";
import { testRegistry } from "../support/applier-suite.ts";
import { pgliteSqlClient, pgliteWriterLock } from "../support/pglite.ts";
import { operationTimeOf, rs0Test, type Rs0 } from "./harness.ts";

const ledgerCheck = (await import(new URL("../../../../scripts/check-migration-ledger.mjs", import.meta.url).href)) as {
  validateEntry(text: string): string[];
};

type BridgePorts = Ports<StreamBatch, TxnGroup>;

const EMPTY_META = JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 0, first_ts: null, last_ts: null } });
/** The label of every fallback key here; it must never be printed. */
const KEY_LABEL = "rs0-fallback-sentinel";
/** Never connected: the targets below hand the bridge PGlite instead. */
const PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";

/** The ts of the live oplog's first entry. */
async function firstOplogEntry(rs: Rs0): Promise<OplogTs> {
  const reply = await rs.client.db("local").command({
    find: "oplog.rs",
    filter: {},
    sort: { $natural: 1 },
    projection: { ts: 1, _id: 0 },
    limit: 1,
    singleBatch: true,
  });
  const ts = reply.cursor?.firstBatch?.[0]?.ts as { t: number; i: number } | undefined;
  assert.ok(ts, "the replica set has an oplog entry");
  return { t: ts.t, i: ts.i };
}

/** A final backup key, mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz, stamped at `seconds`. */
function keyAt(seconds: number): string {
  const iso = new Date(seconds * 1000).toISOString();
  return `mongo/${KEY_LABEL}-${iso.slice(0, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z.archive.gz`;
}

/** The replica set's loopback host:port, as a URI authority. */
function authorityOf(rs: Rs0): string {
  const first = rs.client.options.hosts[0];
  assert.ok(first?.host !== undefined && first.host !== null && first.port !== undefined);
  return `${first.host.includes(":") ? `[${first.host}]` : first.host}:${first.port}`;
}

const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash("sha256").update(bytes).digest());

interface Bridge {
  readonly sql: ReturnType<typeof pgliteSqlClient>;
  readonly alerts: Alert[];
  /** Heartbeat calls in order: "beat" or "stop". */
  readonly heartbeat: string[];
  output(): string;
  stdout(): string;
  /** main() with the real ports, optionally adjusted by the test. */
  main(argv: readonly string[], adjust?: (ports: BridgePorts) => BridgePorts): Promise<number>;
  close(): Promise<void>;
}

/** One bridge over the rs0 database `database` and a fresh PGlite, kept across runs. */
function bridge(rs: Rs0, database: string, meta: string): Bridge {
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  const env = {
    SYNC_BRIDGE_MONGO_URI: `mongodb://${authorityOf(rs)}/${database}?directConnection=true`,
    SYNC_BRIDGE_PG_URL: PG_URL,
  };
  const alerts: Alert[] = [];
  const heartbeat: string[] = [];
  let stdout = "";
  let stderr = "";
  return {
    sql,
    alerts,
    heartbeat,
    output: () => stdout + stderr,
    stdout: () => stdout,
    main: (argv, adjust) =>
      main<StreamBatch, TxnGroup>(argv, {
        env,
        stdout: { write: (chunk: string) => (stdout += chunk) },
        stderr: { write: (chunk: string) => (stderr += chunk) },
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
            // The synthetic database holds no contracted collection; test/rs0/checks.rs0.test.ts covers that assertion.
            contracted: () => [],
          });
          return adjust === undefined ? ports : adjust(ports);
        },
        alerts: { send: async (alert) => void alerts.push(alert) },
        heartbeat: { beat: () => void heartbeat.push("beat"), stop: () => void heartbeat.push("stop") },
      }),
    close: () => pg.close(),
  };
}

/** The write's operationTime: insert or $set one document of `widgets`. */
async function write(db: Db, id: string, n: number, insert: boolean): Promise<OplogTs> {
  const reply = insert
    ? await db.command({ insert: "widgets", documents: [{ _id: id, n }] })
    : await db.command({ update: "widgets", updates: [{ q: { _id: id }, u: { $set: { n } } }] });
  return operationTimeOf(reply);
}

/**
 * Ports whose pre-open check uses margin 0 (a set minutes old holds no 24 h of
 * oplog) and whose stream ends once a group at or after `until` has applied,
 * or after 30 s.
 */
function untilApplied(rs: Rs0, until: OplogTs): (ports: BridgePorts) => BridgePorts {
  return (ports) => {
    let done = false;
    return {
      ...ports,
      preOpen: (start, options) => preOpenCheck(rs.client, start, new Date(), { marginSeconds: 0, resumeAt: options?.resumeAt ?? null }),
      applier: {
        apply: async (group) => {
          const outcome = await ports.applier.apply(group);
          if (compareTs(group.maxClusterTime, until) >= 0) done = true;
          return outcome;
        },
        resumeFrom: (token, epoch) => ports.applier.resumeFrom(token, epoch),
      },
      stream: (start) =>
        (async function* () {
          const deadline = Date.now() + 30_000;
          for await (const batch of ports.stream(start)) {
            yield batch;
            if (done || Date.now() > deadline) return;
          }
        })(),
    };
  };
}

/** Waits, writing to a database no stream here reads, until the cluster time is past `ts`. */
async function clockPast(rs: Rs0, ts: OplogTs): Promise<void> {
  const clock = rs.database("fallback_clock");
  const deadline = Date.now() + 10_000;
  for (let n = 0; ; n += 1) {
    const at = operationTimeOf(await clock.command({ insert: "ticks", documents: [{ _id: n }] }));
    if (compareTs(at, ts) > 0) return;
    assert.ok(Date.now() < deadline, "the cluster time did not pass the start in time");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Each raw.docs row of `ns`: its _id, its n and its cluster_time. */
async function widgets(sql: Bridge["sql"], ns: string) {
  const { rows } = await sql.query<Record<string, unknown>>(
    "SELECT id, doc, cluster_time FROM raw.docs WHERE ns = $1::text ORDER BY id",
    [ns],
  );
  return rows.map((row) => {
    const key = BSON.deserialize(row.id as Uint8Array) as { _id: string };
    const doc = BSON.deserialize(row.doc as Uint8Array) as { n: number };
    return { id: key._id, n: doc.n, ct: row.cluster_time as bigint };
  });
}

async function count(sql: Bridge["sql"], table: string): Promise<number> {
  const { rows } = await sql.query<{ n: bigint }>(`SELECT count(*)::bigint AS n FROM ${table}`);
  return Number(rows[0]!.n);
}

/** Fallback init, a snapshot row as the loader seeds it, and a first run that applies the writes. */
async function streamedFallback(rs: Rs0) {
  const db = rs.database("fallback");
  await rs.createCollection(db, "widgets");
  const ns = `${db.databaseName}.widgets`;
  const first = await firstOplogEntry(rs);
  // Throwaway set only: an image window that covers the start.
  await rs.setImageExpiry(Math.max(3600, Math.floor(Date.now() / 1000) - first.t + 3600));

  // A key stamped 10 minutes and 1 second after the first oplog entry puts
  // the fallback start 1 second after it.
  const key = keyAt(first.t + 1 + 600);
  const start: OplogTs = { t: first.t + 1, i: 0 };
  const b = bridge(rs, db.databaseName, EMPTY_META);
  assert.equal(await b.main(["init", "--archive-meta", "/evidence/archive.meta.json", "--archive-key", key]), EXIT.OK);
  assert.match(b.stdout(), new RegExp(`initialised \\(empty-oplog-fallback\\): start Timestamp\\(${start.t}, 0\\), T0 Timestamp\\(${start.t}, 0\\)`));
  const store = createCheckpointStore(b.sql);
  const point = await store.load();
  assert.deepEqual([point?.startAt, point?.t0], [start, start]);
  assert.equal((await store.loadControl())?.startMode, "empty-oplog-fallback");

  // The snapshot row the loader would write for a document in the archive.
  const snapshot = BSON.serialize({ _id: "w-1", n: 0 });
  await b.sql.query(
    `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256)
     VALUES ($1::text, $2::bytea, $3::bytea, $4::bigint, $5::bytea, $6::bytea)`,
    [ns, BSON.serialize({ _id: "w-1" }), snapshot, snapshotSrcTs({ startAt: start }), new Uint8Array([5, 0, 0, 0, 0]), sha256(snapshot)],
  );

  // On a set started moments ago the first entry and the first writes can
  // share a second, which would put them before the start; the writes must
  // come after it, as they do after a real archive's key time.
  await clockPast(rs, start);
  await write(db, "w-1", 1, true);
  const updated = await write(db, "w-1", 2, false);
  // One more write, so the update's group closes on the key change.
  await write(db, "w-2", 1, true);
  assert.equal(await b.main(["run"], untilApplied(rs, updated)), EXIT.OK, b.output());
  return { db, ns, b, start, key, updated };
}

rs0Test("an empty-oplog fallback start just after the live oplog's first entry streams and applies a later write", async (rs) => {
  const { ns, b, start, key, updated } = await streamedFallback(rs);
  try {
    assert.match(b.stdout(), new RegExp(`starting at the archive start Timestamp\\(${start.t}, 0\\)`));
    // The streamed update applied over the snapshot row: no src-ts-regressed.
    const rows = await widgets(b.sql, ns);
    const w1 = rows.find((row) => row.id === "w-1");
    assert.deepEqual(w1, { id: "w-1", n: 2, ct: tsToInt64(updated) });
    assert.ok(w1.ct > snapshotSrcTs({ startAt: start }));
    const point = await createCheckpointStore(b.sql).load();
    assert.equal(point?.state, "STREAMING");
    assert.ok(point?.token instanceof Uint8Array, "the token advanced");
    assert.ok((await count(b.sql, "sync.checkpoint_history")) >= 2);
    // Healthy: beats after commits, one stop at the end. The collection's
    // create is the one page (plan §7.1); it carries the namespace only.
    assert.ok(b.heartbeat.includes("beat"));
    assert.equal(b.heartbeat.at(-1), "stop");
    assert.deepEqual(
      b.alerts.map((alert) => ({ kind: alert.kind, code: alert.code, ns: alert.ns })),
      [{ kind: "collection-created", code: "create", ns }],
    );
    assert.ok(!b.output().includes(key) && !b.output().includes(KEY_LABEL), "the archive key is never printed");
  } finally {
    await b.close();
  }
});

rs0Test("a createIndexes, dropIndexes and collMod during a resumed run each page index-drift once", async (rs) => {
  const { db, ns, b } = await streamedFallback(rs);
  try {
    await db.collection("widgets").createIndex({ n: 1 }, { name: "n_1" });
    await db.collection("widgets").dropIndex("n_1");
    await db.command({ collMod: "widgets", validator: { $jsonSchema: { bsonType: "object" } } });
    const closed = await write(db, "w-5", 1, true);
    await write(db, "w-6", 1, true);
    assert.equal(await b.main(["run"], untilApplied(rs, closed)), EXIT.OK, b.output());
    assert.deepEqual(
      b.alerts.filter((alert) => alert.kind === "index-drift").map((alert) => ({ code: alert.code, ns: alert.ns })),
      [
        { code: "createIndexes", ns },
        { code: "dropIndexes", ns },
        { code: "modify", ns },
      ],
    );
    const again = await write(db, "w-7", 1, true);
    await write(db, "w-8", 1, true);
    assert.equal(await b.main(["run"], untilApplied(rs, again)), EXIT.OK, b.output());
    assert.equal(b.alerts.filter((alert) => alert.kind === "index-drift").length, 3);
  } finally {
    await b.close();
  }
});

rs0Test("clear-halt on the real ports: the probe resumes the stored token, applies the next group, rolls it back, then clears", async (rs) => {
  const { db, ns, b } = await streamedFallback(rs);
  try {
    const store = createCheckpointStore(b.sql);
    const before = await store.load();
    const historyBefore = await count(b.sql, "sync.checkpoint_history");
    await store.markHalted("transform-failed", "apply");
    // The next group the probe will read.
    await write(db, "w-3", 1, true);
    await write(db, "w-4", 1, true);

    const argv = ["clear-halt", "--reason", "transform-failed", "--operator", "rs0-drill", "--environment", "preview"];
    assert.equal(await b.main(argv), EXIT.OK, b.output());

    // Rolled back: the token, the history and raw.docs are as the halt left them.
    const after = await store.load();
    assert.equal(after?.state, "STREAMING");
    assert.equal(after?.reason, null);
    assert.deepEqual(after?.token, before?.token);
    assert.equal(await count(b.sql, "sync.checkpoint_history"), historyBefore);
    assert.ok(!(await widgets(b.sql, ns)).some((row) => row.id === "w-3"), "the probe's group was rolled back");
    const { rows } = await b.sql.query<Record<string, unknown>>(
      "SELECT halt_kind, cleared_reason, cleared_by, cleared_at IS NOT NULL AS cleared FROM sync.checkpoint WHERE id = 1",
    );
    assert.deepEqual({ ...rows[0] }, { halt_kind: null, cleared_reason: "transform-failed", cleared_by: "rs0-drill", cleared: true });

    // The run already paged the collection create. A set minutes old is under
    // the 24 h oplog margin: paged, and still cleared.
    assert.deepEqual(
      b.alerts.map((alert) => alert.kind),
      ["collection-created", "margin-low", "halt-cleared"],
    );
    const draft = b.stdout().slice(b.stdout().indexOf("---\n"));
    assert.match(draft, /^step_id: d4-clear-halt$/m);
    assert.deepEqual(ledgerCheck.validateEntry(draft), []);
  } finally {
    await b.close();
  }
});

rs0Test("the §7.3 drill: run from Timestamp(1,1) on the real ports exits 3, marks RESEED_REQUIRED and Route C stale, and opens no stream", async (rs) => {
  const db = rs.database("drill");
  await write(db, "d-1", 1, true);
  const meta = JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 1, first_ts: { t: 1, i: 1 }, last_ts: { t: 1, i: 1 } } });
  const b = bridge(rs, db.databaseName, meta);
  try {
    assert.equal(await b.main(["init", "--archive-meta", "/evidence/archive.meta.json"]), EXIT.OK);
    let streams = 0;
    const counted = (ports: BridgePorts): BridgePorts => ({
      ...ports,
      stream: (start) => {
        streams += 1;
        return ports.stream(start);
      },
    });
    assert.equal(await b.main(["run"], counted), EXIT.RESEED_REQUIRED, b.output());
    assert.equal(streams, 0, "no stream is opened");

    const store = createCheckpointStore(b.sql);
    const point = await store.load();
    assert.equal(point?.state, "RESEED_REQUIRED");
    assert.equal(point?.reason, "START_BEFORE_OPLOG");
    const control = await store.loadControl();
    assert.ok(control?.routeCStaleSince instanceof Date, "route_c_stale_since is set");
    const { rows } = await b.sql.query<{ route_c_stale_reason: string }>("SELECT route_c_stale_reason FROM sync.checkpoint WHERE id = 1");
    assert.equal(rows[0]!.route_c_stale_reason, "START_BEFORE_OPLOG");
    assert.deepEqual(b.alerts, [
      { kind: "reseed-required", code: "START_BEFORE_OPLOG", ns: null },
      { kind: "route-c-stale", code: "START_BEFORE_OPLOG", ns: null },
    ]);
    assert.ok(!b.heartbeat.includes("beat"), "a re-seed verdict never beats");

    // A second run refuses at start without a new page, and clear-halt never clears it.
    assert.equal(await b.main(["run"], counted), EXIT.RESEED_REQUIRED);
    const clear = ["clear-halt", "--reason", "START_BEFORE_OPLOG", "--operator", "rs0-drill", "--environment", "preview"];
    assert.equal(await b.main(clear), EXIT.RESEED_REQUIRED);
    assert.equal(streams, 0);
    assert.equal(b.alerts.length, 2);
    assert.equal((await store.load())?.state, "RESEED_REQUIRED");
    assert.equal((await store.loadControl())?.routeCStaleSince?.getTime(), control.routeCStaleSince.getTime());
  } finally {
    await b.close();
  }
});
