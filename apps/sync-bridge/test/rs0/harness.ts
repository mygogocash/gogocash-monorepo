/**
 * Shared harness for the capture rs0 suites (#3020 S3). Each suite file gets
 * one disposable single-node replica set, in one of two ways:
 *
 * - SYNC_BRIDGE_TEST_MONGOD names a mongod binary (8.0.28 locally:
 *   ~/Developer/gogocash-worktrees/mongodb/mongodb-macos-aarch64--8.0.28/bin/mongod).
 *   The harness starts `mongod --replSet rs0 --dbpath <mkdtemp> --port
 *   <random> --bind_ip 127.0.0.1`, initiates rs0 through the driver, waits
 *   for a writable primary, and after the suite kills the process and removes
 *   the directory.
 * - Otherwise SYNC_BRIDGE_TEST_MONGO_URI names a loopback replica set (for
 *   example the e2e rs0). With SYNC_BRIDGE_TEST_MONGO_INITIATE=1 a set that
 *   reports NotYetInitialized is initiated first.
 *
 * With neither, the suites skip; with SYNC_BRIDGE_REQUIRE_MONGO=1 they fail
 * instead, so CI cannot pass by skipping. Run with --test-concurrency=1.
 *
 * Every test works in its own database, dropped afterwards. Collections are
 * created with changeStreamPreAndPostImages enabled unless a test asks
 * otherwise. Documents are synthetic; nothing here prints a value.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";

import { BSON, MongoClient, MongoServerError, type Db, type Document } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { Grouper, type TxnGroup } from "../../src/capture/grouper.ts";
import { openChangeStream, type StreamBatch, type StreamStart } from "../../src/capture/stream.ts";

const MONGOD = process.env.SYNC_BRIDGE_TEST_MONGOD;
const URI = process.env.SYNC_BRIDGE_TEST_MONGO_URI;
const INITIATE = process.env.SYNC_BRIDGE_TEST_MONGO_INITIATE === "1";
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_MONGO === "1";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** NotYetInitialized. */
const NOT_YET_INITIALIZED = 94;

export interface Rs0 {
  readonly client: MongoClient;
  /** A fresh database for one test; dropped by `dropDatabases`. */
  database(prefix: string): Db;
  /** Creates `name`, with changeStreamPreAndPostImages unless `images` is false. */
  createCollection(db: Db, name: string, options?: { readonly images?: boolean }): Promise<void>;
  /** Sets preAndPostImages.expireAfterSeconds; the suite restores the original value. */
  setImageExpiry(value: number | "off"): Promise<void>;
  close(): Promise<void>;
}

interface Process {
  readonly child: ChildProcess;
  readonly dir: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === "object") resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

async function startMongod(binary: string): Promise<{ process: Process; uri: string; host: string }> {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-rs0-"));
  const port = await freePort();
  const child = spawn(
    binary,
    [
      "--replSet",
      "rs0",
      "--dbpath",
      dir,
      "--port",
      String(port),
      "--bind_ip",
      "127.0.0.1",
      "--logpath",
      join(dir, "mongod.log"),
      "--wiredTigerCacheSizeGB",
      "0.25",
      // On an idle set the postBatchResumeToken only moves past the last
      // event when the oplog advances; the no-op writer does that every 10 s
      // by default. 1 s keeps the PBRT-close test short.
      "--setParameter",
      "periodicNoopIntervalSecs=1",
    ],
    { stdio: "ignore" },
  );
  // A crashed test run must not leave the server behind.
  process.once("exit", () => child.kill("SIGKILL"));
  const host = `127.0.0.1:${port}`;
  return { process: { child, dir }, uri: `mongodb://${host}/?directConnection=true`, host };
}

async function stopMongod({ child, dir }: Process): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    await exited;
    clearTimeout(timer);
  }
  rmSync(dir, { recursive: true, force: true });
}

/** Waits for a writable primary, initiating rs0 first when asked. */
async function ensurePrimary(client: MongoClient, host: string, initiate: boolean): Promise<void> {
  const admin = client.db("admin");
  try {
    await admin.command({ replSetGetStatus: 1 });
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== NOT_YET_INITIALIZED || !initiate) throw error;
    await admin.command({ replSetInitiate: { _id: "rs0", members: [{ _id: 0, host }] } });
  }
  // Awaitable hello: the server answers when its topology changes, so this
  // waits for the election without a client-side sleep.
  const deadline = Date.now() + 60_000;
  let topologyVersion: Document | undefined;
  while (Date.now() < deadline) {
    // promoteLongs off: topologyVersion.counter must go back as an int64.
    const hello = await admin.command(
      topologyVersion ? { hello: 1, topologyVersion, maxAwaitTimeMS: 1000 } : { hello: 1 },
      { promoteLongs: false },
    );
    if (hello.isWritablePrimary === true) return;
    topologyVersion = hello.topologyVersion as Document | undefined;
  }
  assert.fail("the replica set did not elect a primary in time");
}

function assertLoopback(uri: string): string {
  const client = new MongoClient(uri);
  const hosts = client.options.hosts;
  const first = hosts[0];
  assert.ok(first !== undefined && hosts.every((h) => h.socketPath === undefined && LOOPBACK.has(h.host ?? "")),
    "SYNC_BRIDGE_TEST_MONGO_URI must name loopback hosts only");
  return `${first.host}:${first.port}`;
}

let shared: Promise<Rs0> | null = null;

async function openRs0(): Promise<Rs0> {
  let owned: Process | null = null;
  let uri: string;
  let host: string;
  if (MONGOD) {
    const started = await startMongod(MONGOD);
    owned = started.process;
    uri = started.uri;
    host = started.host;
  } else {
    uri = URI!;
    host = assertLoopback(uri);
  }
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 30_000 });
  try {
    await client.connect();
    await ensurePrimary(client, host, owned !== null || INITIATE);
  } catch (error) {
    await client.close();
    if (owned) await stopMongod(owned);
    throw error;
  }

  const admin = client.db("admin");
  const original = (await admin.command({ getClusterParameter: "changeStreamOptions" })) as Document;
  const originalExpiry: unknown = original.clusterParameters?.[0]?.preAndPostImages?.expireAfterSeconds ?? "off";
  let expiryChanged = false;
  const created = new Set<string>();
  let seq = 0;

  const setExpiry = (value: unknown) =>
    admin.command({ setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: value } } } });

  return {
    client,
    database(prefix) {
      seq += 1;
      const name = `sb_${prefix}_${process.pid}_${seq}`;
      created.add(name);
      return client.db(name);
    },
    async createCollection(db, name, options = {}) {
      await db.createCollection(name, options.images === false ? {} : { changeStreamPreAndPostImages: { enabled: true } });
    },
    async setImageExpiry(value) {
      expiryChanged = true;
      await setExpiry(value);
    },
    async close() {
      try {
        for (const name of created) await client.db(name).dropDatabase();
        if (expiryChanged) await setExpiry(originalExpiry);
      } finally {
        await client.close();
        if (owned) await stopMongod(owned);
      }
    },
  };
}

/** The suite's replica set, started on first use. */
function rs0(): Promise<Rs0> {
  shared ??= openRs0();
  return shared;
}

// Registered at load, so it runs once after the whole file; a hook registered
// inside a test would run after that test alone. A failed start has already
// failed the tests that awaited it.
if (MONGOD || URI) {
  after(async () => {
    if (shared !== null) await shared.then((rs) => rs.close(), () => undefined);
  });
}

/**
 * Registers `body` as an rs0 test: run against the suite's replica set, or
 * skipped without a target unless one is required, in which case the missing
 * target fails the run.
 */
export function rs0Test(name: string, body: (rs: Rs0, t: TestContext) => Promise<void>): void {
  if (MONGOD || URI) {
    test(name, { timeout: 120_000 }, async (t) => body(await rs0(), t));
  } else if (REQUIRED) {
    test(name, () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_MONGO=1 but neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_MONGO_URI is set.");
    });
  } else {
    test(name, { skip: "neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_MONGO_URI is set" }, () => {});
  }
}

/** The operationTime of a write: a stream opened at it sees that write (inclusive). */
export function operationTimeOf(reply: Document): OplogTs {
  const time = reply.operationTime as { t: number; i: number } | undefined;
  assert.ok(time, "the reply carries an operationTime");
  return { t: time.t, i: time.i };
}

let markerSeq = 0;

/** Inserts a marker document outside any session; returns its operationTime and _id. */
export async function marker(db: Db): Promise<{ at: OplogTs; id: string }> {
  markerSeq += 1;
  const id = `marker-${markerSeq}`;
  const reply = await db.command({ insert: "_markers", documents: [{ _id: id }] });
  return { at: operationTimeOf(reply), id };
}

/**
 * An end marker followed by one more write, so the end marker's group closes
 * on the key change at once instead of waiting for the PBRT to move past it
 * (which on an idle set waits for the server's periodic no-op write).
 */
export async function endMarker(db: Db): Promise<{ at: OplogTs; id: string }> {
  const end = await marker(db);
  await marker(db);
  return end;
}

export interface Capture {
  readonly groups: TxnGroup[];
  readonly batches: StreamBatch[];
  readonly grouper: Grouper;
}

/**
 * Reads `db`'s stream from `start` through a Grouper until `until` holds for
 * the groups so far, then ends the stream (which kills its cursor).
 */
export async function capture(
  db: Db,
  start: StreamStart,
  until: (groups: readonly TxnGroup[]) => boolean,
  options: { readonly grouper?: Grouper; readonly batchSize?: number; readonly maxAwaitTimeMS?: number } = {},
): Promise<Capture> {
  const grouper = options.grouper ?? new Grouper();
  const groups: TxnGroup[] = [];
  const batches: StreamBatch[] = [];
  const deadline = Date.now() + 60_000;
  for await (const batch of openChangeStream(db, start, {
    batchSize: options.batchSize ?? 100,
    maxAwaitTimeMS: options.maxAwaitTimeMS ?? 200,
  })) {
    batches.push(batch);
    groups.push(...grouper.push(batch));
    if (until(groups)) return { groups, batches, grouper };
    assert.ok(Date.now() < deadline, "capture deadline passed before the expected groups arrived");
  }
  assert.fail("the stream ended before the expected groups arrived");
}

/** True once a group holds the marker document `id` of `db`. */
export function hasMarker(groups: readonly TxnGroup[], db: Db, id: string): boolean {
  const ns = `${db.databaseName}._markers`;
  return groups.some((group) => group.results.some((result) => result.ns === ns && keyIs(result.documentKey, id)));
}

/** Whether a raw documentKey is exactly { _id: <string id> }. */
export function keyIs(documentKey: Uint8Array, id: string): boolean {
  return Buffer.from(documentKey).equals(BSON.serialize({ _id: id }));
}
