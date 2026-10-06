/**
 * The real-engine crash harness (#3018 C2; plan §14.2-B), shared by the e2e
 * tier and the kill-and-resume soak (#3020 S5).
 *
 * - The replica set is test/rs0/replica-set.ts's: SYNC_BRIDGE_TEST_MONGOD or
 *   SYNC_BRIDGE_TEST_MONGO_URI (./e2e-test.ts registers tests on it; the
 *   soak CLI opens its own). Nothing here imports node:test.
 * - The SQL backend is a fresh database on SYNC_BRIDGE_TEST_PG_URL per
 *   scenario (required with SYNC_BRIDGE_REQUIRE_PG=1), or else a file-backed
 *   PGlite directory under the temp directory. The bridge itself runs in
 *   test/support/stage-child.ts processes, which the tests kill and restart.
 * - The workload is synthetic and deterministic, and covers the plan's
 *   shapes: 3 updates in one transaction, insert then update, insert then
 *   delete, an unordered insertMany batch, updateMany, replace, delete, a
 *   createIndexes, a collection created inside a transaction, a contracted
 *   collection (typed rows), an excluded one and one without images (every
 *   update is rebuilt from its delta).
 * - The outage helpers stop and start the engine containers that
 *   SYNC_BRIDGE_TEST_PG_CONTAINER and SYNC_BRIDGE_TEST_MONGO_CONTAINER name
 *   (the conformance workflow's), under a child that stopped itself at a cut
 *   (--pause-at) or was stopped from outside (./outage.e2e.test.ts).
 * - The oracle compares the targets with the source as of the last
 *   committed group, so it holds after every restart, not only at the end:
 *   raw.docs bytes equal a raw snapshot find of every source document at that
 *   clusterTime; the typed rows match raw.docs; every delete is in delete_log;
 *   stream_counts equal the per-(ns, op) counts of an independent change
 *   stream read; unmapped_events hold each expanded event once; history never
 *   goes back and repeats no token; the checkpoint is at the last history
 *   row's token.
 *
 * Every report is value-free: counts, codes, namespaces and timestamps.
 */

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import { BSON, Long, ObjectId, Timestamp, type ClientSession, type Db, type Document } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { equivalentV1 } from "../../../../packages/data-model/src/index.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { createPgSqlClient } from "../../src/sql/pg.ts";
import { int64ToTs, snapshotSrcTs, tsToInt64 } from "../../src/state/store.ts";
import { prepareContractTables } from "../support/applier-suite.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { PAUSED_LINE, parseStageSpec } from "../support/stages.ts";
import { marker, type Rs0 } from "../rs0/replica-set.ts";

const STAGE_CHILD = fileURLToPath(new URL("../support/stage-child.ts", import.meta.url));
const execFileAsync = promisify(execFile);

const PG_BASE = process.env.SYNC_BRIDGE_TEST_PG_URL;
export const PG_REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";
export const ON_PG = PG_BASE !== undefined && PG_BASE !== "";

/** The workload's collections; an excluded one is written nowhere, so the oracle expects no row. */
export const COLLECTIONS = {
  /** Images on, no contract: raw.docs only. */
  docs: { images: true },
  /** Images off: every update arrives without a post-image and is rebuilt from its delta. */
  plain: { images: false },
  /** Images on, the code contract: typed rows in identity.siwenonces as well. */
  siwenonces: { images: true },
  /** exclude-ephemeral in testRegistry(): written nowhere. */
  rate_limit_hits: { images: true },
} as const;
const EXCLUDED = new Set(["rate_limit_hits"]);
/** Created inside the widest transaction, so its create event is part of that group. */
const FRESH = "fresh";

// ------------------------------------------------------------------ backend

export interface Backend {
  /** The stage child's target, by environment variable. */
  readonly childEnv: Readonly<Record<string, string>>;
  /** Runs `fn` on the backend. PGlite opens the directory for it, so no child may be running. */
  read<T>(fn: (sql: SqlClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

async function openBackend(): Promise<Backend> {
  if (ON_PG) {
    // Disposable local engines only: the tests create and drop databases.
    assert.ok(LOOPBACK.has(new URL(PG_BASE!).hostname), "SYNC_BRIDGE_TEST_PG_URL must name a loopback host");
    const admin = createPgSqlClient({ connectionString: PG_BASE!, applicationName: "sync-bridge-e2e-admin", max: 1 });
    const name = `sync_bridge_e2e_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(PG_BASE!);
    url.pathname = `/${name}`;
    const sql = createPgSqlClient({ connectionString: url.toString(), applicationName: "sync-bridge-e2e-oracle", max: 1 });
    return {
      childEnv: { SYNC_BRIDGE_E2E_PG_URL: url.toString() },
      read: (fn) => fn(sql),
      async close() {
        await sql.end();
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await admin.end();
      },
    };
  }
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-e2e-"));
  return {
    childEnv: { SYNC_BRIDGE_E2E_PGLITE_DIR: dir },
    async read(fn) {
      const db = new PGlite(dir);
      try {
        return await fn(pgliteSqlClient(db));
      } finally {
        await db.close();
      }
    },
    close: async () => rmSync(dir, { recursive: true, force: true }),
  };
}

// ------------------------------------------------------------------ scenario

export interface ChildOptions {
  readonly killAt?: string;
  /** The child stops itself (SIGSTOP) at this cut, once: see ChildProcessHandle.paused(). */
  readonly pauseAt?: string;
  readonly fault?: string;
  readonly redeliver?: boolean;
  /** End the stream once the group at this clusterTime is committed. */
  readonly until?: OplogTs;
  readonly trace?: string;
  readonly batchSize?: number;
  /** The parent's own limit; the child is SIGKILLed past it (default 120 s). */
  readonly timeoutMs?: number;
  /** More environment for the child, for example ../support/https-stub.ts's childEnv(). */
  readonly env?: Readonly<Record<string, string>>;
}

export interface ChildResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  /** stdout then stderr; value-free by the bridge's own rules. */
  readonly output: string;
}

/** A running child: SIGKILL it from outside, send it another signal (SIGSTOP, SIGCONT), or wait for it. */
export interface ChildProcessHandle {
  kill(): void;
  signal(signal: NodeJS.Signals): void;
  /**
   * Resolves with the first match of `pattern` (not global) in the child's
   * output so far or to come; fails once the child has exited without it, or
   * after `timeoutMs`.
   */
  waitForOutput(pattern: RegExp, timeoutMs: number): Promise<RegExpExecArray>;
  /** Resolves once the child is stopped (SIGSTOP), as ps reports it; fails once it has exited, or after `timeoutMs`. */
  stopped(timeoutMs: number): Promise<void>;
  /** Resolves once the child has stopped itself at its pauseAt cut. */
  paused(timeoutMs: number): Promise<void>;
  readonly done: Promise<ChildResult>;
}

export interface Scenario {
  readonly rs: Rs0;
  readonly db: Db;
  readonly backend: Backend;
  /** The stream start and T0: the init marker's clusterTime. Every workload write is after it. */
  readonly startAt: OplogTs;
  /** Starts one stage child on this scenario's targets. */
  start(argv: readonly string[], options?: ChildOptions): ChildProcessHandle;
  /** Runs one stage child to its end. */
  run(argv: readonly string[], options?: ChildOptions): Promise<ChildResult>;
  close(): Promise<void>;
}

/** host:port of the replica set, as a URI authority. */
function authorityOf(rs: Rs0): string {
  const first = rs.client.options.hosts[0];
  assert.ok(first?.host !== undefined && first.host !== null && first.port !== undefined);
  return `${first.host.includes(":") ? `[${first.host}]` : first.host}:${first.port}`;
}

const formatTs = (ts: OplogTs) => `${ts.t}.${ts.i}`;
const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash("sha256").update(bytes).digest());

/**
 * A fresh database with the workload's collections and an init marker (the
 * start and T0), and a store on a fresh backend: the loader's snapshot row
 * for the marker, then the bridge's own `init`.
 */
export async function openScenario(rs: Rs0, label: string, options: { readonly imageExpiryS?: number } = {}): Promise<Scenario> {
  const db = rs.database(label);
  for (const [name, { images }] of Object.entries(COLLECTIONS)) await rs.createCollection(db, name, { images });
  // An archive start needs a finite image window (PREIMAGE_EXPIRY_OFF otherwise).
  await rs.setImageExpiry(options.imageExpiryS ?? 3600);
  const { at: startAt } = await marker(db);
  return attachStore(rs, db, startAt);
}

/** A second store over the same database and start, for a dry run beside the scenario's own. */
export function twinOf(scenario: Scenario): Promise<Scenario> {
  return attachStore(scenario.rs, scenario.db, scenario.startAt);
}

async function attachStore(rs: Rs0, db: Db, startAt: OplogTs): Promise<Scenario> {
  const backend = await openBackend();
  try {
    await backend.read((sql) => prepareContractTables(sql));
    // The loader's snapshot: every document as of T0 (here only the init
    // marker) is in raw.docs at the start (snapshotSrcTs), and the T0 rule
    // skips its group in the stream.
    const snapshot = await sourceAt(db, "_markers", startAt);
    await backend.read(async (sql) => {
      for (const [id, doc] of snapshot) {
        await sql.query(
          `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256)
           VALUES ($1::text, $2::bytea, $3::bytea, $4::bigint, $5::bytea, $6::bytea)`,
          [`${db.databaseName}._markers`, Buffer.from(id, "hex"), doc, snapshotSrcTs({ startAt }), new Uint8Array([5, 0, 0, 0, 0]), sha256(doc)],
        );
      }
    });
    const meta = JSON.stringify({
      schema: "archive-meta/v1",
      namespaces: [],
      oplog: { entries: 1, first_ts: startAt, last_ts: startAt },
    });
    const mongoUri = `mongodb://${authorityOf(rs)}/${db.databaseName}?directConnection=true`;

    const start = (argv: readonly string[], options: ChildOptions = {}): ChildProcessHandle => {
      const flags = [
        ...(options.killAt === undefined ? [] : ["--kill-at", options.killAt]),
        ...(options.pauseAt === undefined ? [] : ["--pause-at", options.pauseAt]),
        ...(options.fault === undefined ? [] : ["--fault", options.fault]),
        ...(options.redeliver === true ? ["--redeliver"] : []),
      ];
      const child = spawn(process.execPath, [STAGE_CHILD, ...flags, "--", ...argv], {
        env: {
          ...process.env,
          ...backend.childEnv,
          SYNC_BRIDGE_E2E_MONGO_URI: mongoUri,
          SYNC_BRIDGE_E2E_ARCHIVE_META: meta,
          ...(options.until === undefined ? {} : { SYNC_BRIDGE_E2E_UNTIL: formatTs(options.until) }),
          ...(options.trace === undefined ? {} : { SYNC_BRIDGE_E2E_TRACE: options.trace }),
          ...(options.batchSize === undefined ? {} : { SYNC_BRIDGE_E2E_BATCH_SIZE: String(options.batchSize) }),
          ...options.env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      let timedOut = false;
      let exited = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, options.timeoutMs ?? 120_000);
      const done = new Promise<ChildResult>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => {
          exited = true;
          clearTimeout(timer);
          resolve({ code, signal, timedOut, output: stdout + stderr });
        });
      });
      /** Polls `ready` until it answers, failing once the child has exited or after `timeoutMs`. */
      const poll = async <T>(ready: () => Promise<T | null>, timeoutMs: number, what: string): Promise<T> => {
        const deadline = performance.now() + timeoutMs;
        for (;;) {
          const value = await ready();
          if (value !== null) return value;
          assert.ok(!exited, `${what}: the child exited first\n${stdout + stderr}`);
          assert.ok(performance.now() < deadline, `${what} within ${timeoutMs} ms\n${stdout + stderr}`);
          await sleep(100);
        }
      };
      const waitForOutput = (pattern: RegExp, timeoutMs: number) =>
        poll(async () => pattern.exec(stdout + stderr), timeoutMs, `the child's output matches ${pattern}`);
      const stopped = async (timeoutMs: number) => {
        await poll(async () => ((await processStopped(child.pid!)) ? true : null), timeoutMs, "the child is stopped");
      };
      return {
        kill: () => void child.kill("SIGKILL"),
        signal: (signal) => void child.kill(signal),
        waitForOutput,
        stopped,
        async paused(timeoutMs) {
          assert.ok(options.pauseAt !== undefined, "paused() needs pauseAt");
          const line = PAUSED_LINE(parseStageSpec(options.pauseAt));
          await poll(async () => (stderr.split("\n").includes(line) ? true : null), timeoutMs, `the child paused at ${options.pauseAt}`);
          await stopped(timeoutMs);
        },
        done,
      };
    };

    const scenario: Scenario = {
      rs,
      db,
      backend,
      startAt,
      start,
      run: (argv, options) => start(argv, options).done,
      close: () => backend.close(),
    };
    const init = await scenario.run(["init", "--archive-meta", "/e2e/archive.meta.json"]);
    assert.equal(init.code, 0, init.output);
    return scenario;
  } catch (error) {
    await backend.close();
    throw error;
  }
}

/** A child that ended by its own SIGKILL at the armed cut. */
export function assertKilled(result: ChildResult, what: string): void {
  assert.ok(!result.timedOut, `${what}: the child timed out\n${result.output}`);
  assert.equal(result.signal, "SIGKILL", `${what}: the child ended with ${result.code ?? result.signal}\n${result.output}`);
}

export function assertExit(result: ChildResult, code: number, what: string): void {
  assert.ok(!result.timedOut, `${what}: the child timed out\n${result.output}`);
  assert.equal(result.code, code, `${what}: the child ended with ${result.code ?? result.signal}\n${result.output}`);
}

/** The stored state and reason, read without touching anything else. */
export async function storeState(scenario: Scenario): Promise<{ state: string; reason: string | null }> {
  return scenario.backend.read(async (sql) => {
    const { rows } = await sql.query<{ state: string; reason: string | null }>("SELECT state, reason FROM sync.checkpoint WHERE id = 1");
    assert.ok(rows[0], "the store is initialised");
    return { state: rows[0].state, reason: rows[0].reason };
  });
}

/**
 * Brings the bridge to the end, as an operator would: run until `until` is
 * committed; on a HALTED store (exit 4), clear the halt on preview with the
 * stored reason, then run again. Returns how many clears it took.
 */
export async function recover(scenario: Scenario, until: OplogTs, options: { readonly batchSize?: number } = {}): Promise<number> {
  let clears = 0;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const run = await scenario.run(["run"], { until, ...options });
    if (run.code === 0) return clears;
    assertExit(run, 4, "a recovery run ends at the end or on a halt");
    const { state, reason } = await storeState(scenario);
    assert.equal(state, "HALTED");
    assert.ok(reason !== null);
    const clear = await scenario.run(["clear-halt", "--reason", reason, "--operator", "e2e", "--environment", "preview"]);
    assertExit(clear, 0, `clear-halt of ${reason}`);
    clears += 1;
  }
  assert.fail("the bridge did not reach the end within 4 runs");
}

// ------------------------------------------------------------------ workload

export interface Workload {
  /** The end marker: every workload write is before it. */
  readonly end: OplogTs;
  /**
   * The write after the end marker, which closes the end marker's group.
   * Its own group may apply too, so the reference reads through it.
   */
  readonly tail: OplogTs;
}

/** An end marker and the write after it. */
export async function writeEnd(db: Db): Promise<{ end: OplogTs; tail: OplogTs }> {
  const { at: end } = await marker(db);
  const { at: tail } = await marker(db);
  return { end, tail };
}

/** A document keyed by a string _id, as every raw-only workload collection is. */
type Keyed = { _id: string } & Record<string, unknown>;

const oid = (n: number) => new ObjectId(n.toString(16).padStart(24, "0"));

/** A siwenonces document in the contract's column order, so it binds without an envelope. */
export function siwe(n: number, nonce: string): Document {
  const createdAt = new Date(1_759_000_000_000 + n * 1000);
  return { _id: oid(n), __v: 0, address: `0xsynthetic${n}`, createdAt, nonce, updatedAt: new Date(createdAt.getTime() + 1) };
}


/** Runs `body` as one transaction. */
export async function transaction(db: Db, body: (session: ClientSession) => Promise<void>): Promise<void> {
  const session = db.client.startSession();
  try {
    session.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    await body(session);
    await session.commitTransaction();
  } finally {
    await session.endSession();
  }
}

/**
 * The fixed workload. The widest transaction touches every kind of write
 * the applier makes: a folded upsert (3 updates), insert then update, insert
 * then delete, a delete, a delta rebuild, typed upserts and a typed delete,
 * an excluded document, and a collection created inside it.
 */
export async function writeWorkload(db: Db): Promise<Workload> {
  const docs = db.collection<Keyed>("docs");
  const plain = db.collection<Keyed>("plain");
  const siwes = db.collection("siwenonces");
  const excluded = db.collection<Keyed>("rate_limit_hits");

  for (let n = 1; n <= 4; n += 1) await docs.insertOne({ _id: `d-${n}`, n, arr: [n], s: `seed-${n}` });
  await plain.insertOne({ _id: "p-1", n: 1, o: { a: 1 }, arr: [1, 2] });
  await siwes.insertOne(siwe(1, "nonce-1"));
  await siwes.insertOne(siwe(2, "nonce-2"));
  await docs.createIndex({ n: 1 });
  // One unordered batch: on 8.x its events share one clusterTime and no lsid.
  await docs.insertMany(
    [10, 11, 12, 13, 14].map((n) => ({ _id: `d-${n}`, n, grp: n <= 12 ? "burst" : "calm" })),
    { ordered: false },
  );
  await docs.updateMany({ grp: "burst" }, { $inc: { n: 100 } } as Document);
  await docs.replaceOne({ _id: "d-2" }, { n: 2, replaced: true });
  await docs.deleteOne({ _id: "d-3" });
  await plain.updateOne({ _id: "p-1" }, { $set: { "o.b": 2 }, $inc: { n: 1 } } as Document);
  await excluded.insertOne({ _id: "r-0", hits: 1 });
  await docs.updateOne({ _id: "d-1" }, { $set: { s: "before-wide" } });

  await transaction(db, async (session) => {
    await docs.updateOne({ _id: "d-1" }, { $set: { a: 1 } }, { session });
    await docs.updateOne({ _id: "d-1" }, { $inc: { n: 10 } } as Document, { session });
    await docs.updateOne({ _id: "d-1" }, { $push: { arr: 99 } as Document }, { session });
    await docs.insertOne({ _id: "d-20", n: 20 }, { session });
    await docs.updateOne({ _id: "d-20" }, { $set: { touched: true } }, { session });
    await docs.insertOne({ _id: "d-21", n: 21 }, { session });
    await docs.deleteOne({ _id: "d-21" }, { session });
    await docs.deleteOne({ _id: "d-4" }, { session });
    await plain.updateOne({ _id: "p-1" }, { $set: { s: "wide" }, $unset: { "o.a": "" } }, { session });
    await siwes.updateOne({ _id: oid(1) }, { $set: { nonce: "nonce-1-wide" } }, { session });
    await siwes.deleteOne({ _id: oid(2) }, { session });
    await siwes.insertOne(siwe(3, "nonce-3"), { session });
    await excluded.insertOne({ _id: "r-1", hits: 2 }, { session });
    await db.collection<Keyed>(FRESH).insertOne({ _id: "f-1", n: 1 }, { session });
  });

  await plain.updateOne({ _id: "p-1" }, { $push: { arr: 3 } as Document });
  await docs.insertOne({ _id: "d-30", n: 30 });
  await siwes.replaceOne({ _id: oid(3) }, siwe(3, "nonce-3-replaced"));
  return writeEnd(db);
}

/** More writes after a workload, ending with a new end marker and its tail. */
export async function writeMore(db: Db, tag: string): Promise<{ end: OplogTs; tail: OplogTs }> {
  const docs = db.collection<Keyed>("docs");
  for (let n = 1; n <= 3; n += 1) await docs.insertOne({ _id: `${tag}-${n}`, n });
  await docs.updateOne({ _id: `${tag}-1` }, { $set: { more: true } });
  await db.collection<Keyed>("plain").updateOne({ _id: "p-1" }, { $inc: { n: 1 } } as Document);
  return writeEnd(db);
}

// ------------------------------------------------------------------ reference

export interface RefEvent {
  readonly ns: string | null;
  readonly op: string;
  readonly ct: bigint;
  /** The documentKey as raw bytes, for CRUD events. */
  readonly id: Uint8Array | null;
}

const CRUD = new Set(["insert", "update", "replace", "delete"]);

/**
 * Every event of `db`'s change stream from `startAt` through `until`, read
 * with the plain driver: the reference the bridge's counts are checked
 * against. It shares nothing with the bridge's capture code.
 */
export async function readReference(db: Db, startAt: OplogTs, until: OplogTs): Promise<RefEvent[]> {
  const stream = db.watch([], {
    startAtOperationTime: new Timestamp({ t: startAt.t, i: startAt.i }),
    showExpandedEvents: true,
    maxAwaitTimeMS: 500,
  });
  const events: RefEvent[] = [];
  const last = tsToInt64(until);
  const deadline = Date.now() + 60_000;
  try {
    while (Date.now() < deadline) {
      const change = (await stream.tryNext()) as Document | null;
      if (change === null) continue;
      const time = change.clusterTime as Timestamp;
      const ct = tsToInt64({ t: time.t, i: time.i });
      if (ct > last) return events;
      const ns = change.ns as { db?: string; coll?: string } | undefined;
      const op = change.operationType as string;
      events.push({
        ns: ns?.db === undefined ? null : ns.coll === undefined ? ns.db : `${ns.db}.${ns.coll}`,
        op,
        ct,
        id: CRUD.has(op) ? new Uint8Array(BSON.serialize(change.documentKey as Document)) : null,
      });
      if (ct === last) return events;
    }
    assert.fail("the reference stream did not reach the end marker in time");
  } finally {
    await stream.close();
  }
}

// ------------------------------------------------------------------ oracle

export interface OracleReport {
  /** The last committed group's clusterTime, or null before the first. */
  readonly resumeAt: OplogTs | null;
  readonly state: string;
  readonly groups: number;
  readonly compared: number;
  /** Documents whose raw.docs bytes differ from the source's. */
  readonly diffs: number;
  /** Of those, the ones equivalentV1 also calls different. */
  readonly v1Diffs: number;
  readonly missing: number;
  readonly extra: number;
  readonly typedMismatches: number;
  readonly rebuilt: number;
  /** Value-free descriptions of every failed check. */
  readonly problems: readonly string[];
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

/**
 * The `cursor` document of a raw reply, parsed with its batch left as raw
 * documents. The driver returns a raw reply either whole, as bytes, or with
 * the top level parsed and `cursor` left as bytes.
 */
function cursorOf(reply: unknown): { batch: Uint8Array[]; id: Long } {
  const raw = { fieldsAsRaw: { firstBatch: true, nextBatch: true }, promoteLongs: false } as const;
  const bytes = reply instanceof Uint8Array ? reply : (reply as { cursor?: unknown }).cursor;
  assert.ok(bytes instanceof Uint8Array, "a raw cursor reply");
  const parsed = BSON.deserialize(bytes, raw) as { cursor?: Document } & Document;
  const cursor = (reply instanceof Uint8Array ? parsed.cursor : parsed) as { firstBatch?: Uint8Array[]; nextBatch?: Uint8Array[]; id: Long };
  return { batch: cursor.firstBatch ?? cursor.nextBatch ?? [], id: cursor.id };
}

/** Every document of `coll` as the source held it at `at`: documentKey hex to raw bytes. */
export async function sourceAt(db: Db, coll: string, at: OplogTs): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const session = db.client.startSession();
  const add = (batch: readonly Uint8Array[]) => {
    for (const doc of batch) {
      const bytes = new Uint8Array(doc);
      const { _id } = BSON.deserialize(bytes, { promoteValues: false }) as { _id: unknown };
      out.set(hex(BSON.serialize({ _id })), bytes);
    }
  };
  try {
    let cursor = cursorOf(
      await db.command(
        { find: coll, filter: {}, batchSize: 5000, readConcern: { level: "snapshot", atClusterTime: new Timestamp({ t: at.t, i: at.i }) } },
        { raw: true, session },
      ),
    );
    add(cursor.batch);
    while (!cursor.id.isZero()) {
      cursor = cursorOf(await db.command({ getMore: cursor.id, collection: coll, batchSize: 5000 }, { raw: true, session }));
      add(cursor.batch);
    }
  } finally {
    await session.endSession();
  }
  return out;
}

export interface OracleOptions {
  /** The state the store must be in (default STREAMING). */
  readonly state?: "STREAMING" | "HALTED";
  /** The end marker: the last committed group must be at or after it. */
  readonly final?: OplogTs;
  /** The collections to compare (default: the workload's, the fresh one and the markers). */
  readonly collections?: readonly string[];
}

/**
 * Checks the backend against the source as of the last committed group.
 * `reference` must reach at least that clusterTime.
 */
export async function oracle(scenario: Scenario, reference: readonly RefEvent[], options: OracleOptions = {}): Promise<OracleReport> {
  const { db, backend } = scenario;
  const prefix = `${db.databaseName}.`;
  const t0 = tsToInt64(scenario.startAt);
  const collections = options.collections ?? [...Object.keys(COLLECTIONS), FRESH, "_markers"];
  const problems: string[] = [];
  let compared = 0;
  let diffs = 0;
  let v1Diffs = 0;
  let missing = 0;
  let extra = 0;
  let typedMismatches = 0;

  const stored = await backend.read(async (sql) => {
    const checkpoint = (await sql.query<{ state: string; resume_token: Uint8Array | null; last_seq: bigint | null }>(
      "SELECT state, resume_token, last_seq FROM sync.checkpoint WHERE id = 1",
    )).rows[0];
    const history = (await sql.query<{ seq: bigint; ct: bigint; token: Uint8Array }>(
      "SELECT seq, group_max_cluster_time AS ct, resume_token AS token FROM sync.checkpoint_history ORDER BY seq",
    )).rows;
    const raw = (await sql.query<{ ns: string; id: Uint8Array; doc: Uint8Array; ct: bigint }>(
      "SELECT ns, id, doc, cluster_time AS ct FROM raw.docs ORDER BY ns, id",
    )).rows;
    const counts = (await sql.query<{ ns: string; op: string; events: bigint }>("SELECT ns, op, events FROM sync.stream_counts")).rows;
    const unmapped = (await sql.query<{ ns: string | null; op: string; ct: bigint; token: Uint8Array }>(
      "SELECT ns, operation_type AS op, cluster_time AS ct, token FROM sync.unmapped_events",
    )).rows;
    const deletes = (await sql.query<{ ns: string; id: Uint8Array; ct: bigint }>("SELECT ns, id, cluster_time AS ct FROM sync.delete_log")).rows;
    const rebuilt = Number((await sql.query<{ n: bigint }>("SELECT count(*)::bigint AS n FROM sync.image_rebuilds")).rows[0]!.n);
    const typed = (await sql.query<{ id: string; nonce: string; src: bigint }>(
      "SELECT id, nonce, _src_ts AS src FROM identity.siwenonces",
    )).rows;
    return { checkpoint, history, raw, counts, unmapped, deletes, rebuilt, typed };
  });

  const { checkpoint, history } = stored;
  if (checkpoint === undefined) {
    problems.push("checkpoint-missing");
    return report(null, "missing");
  }
  if (checkpoint.state !== (options.state ?? "STREAMING")) problems.push(`state ${checkpoint.state}`);
  const last = history.at(-1);
  if (last === undefined) {
    if (checkpoint.resume_token !== null) problems.push("token-without-history");
  } else {
    if (checkpoint.resume_token === null || !same(checkpoint.resume_token, last.token)) problems.push("checkpoint-token-not-last-history-token");
    if (checkpoint.last_seq !== last.seq) problems.push("checkpoint-seq-not-last-history-seq");
  }
  const tokens = new Set<string>();
  for (let k = 0; k < history.length; k += 1) {
    const row = history[k]!;
    if (k > 0 && row.ct < history[k - 1]!.ct) problems.push(`history-regressed at row ${k}`);
    const token = hex(row.token);
    if (tokens.has(token)) problems.push(`history-token-repeated at row ${k}`);
    tokens.add(token);
  }
  const resumeAt = last === undefined ? null : last.ct;
  // Before the first group the targets hold the loader's snapshot, as of T0.
  const asOf = resumeAt ?? t0;
  const upTo = (ct: bigint) => ct > t0 && ct <= asOf;
  if (options.final !== undefined && (resumeAt === null || resumeAt < tsToInt64(options.final))) problems.push("end-not-reached");
  const lastRef = reference.at(-1);
  if (resumeAt !== null && (lastRef === undefined || lastRef.ct < resumeAt)) problems.push("reference-too-short");

  // raw.docs against the source at resumeAt.
  const rawByNs = new Map<string, Map<string, Uint8Array>>();
  for (const row of stored.raw) {
    let rows = rawByNs.get(row.ns);
    if (rows === undefined) rawByNs.set(row.ns, (rows = new Map()));
    rows.set(hex(row.id), row.doc);
  }
  for (const ns of rawByNs.keys()) {
    if (!ns.startsWith(prefix) || !collections.includes(ns.slice(prefix.length)) || EXCLUDED.has(ns.slice(prefix.length))) {
      extra += rawByNs.get(ns)!.size;
      problems.push(`raw.docs rows in ${ns}`);
    }
  }
  {
    for (const coll of collections) {
      if (EXCLUDED.has(coll)) continue;
      const source = await sourceAt(db, coll, int64ToTs(asOf));
      const target = rawByNs.get(`${prefix}${coll}`) ?? new Map<string, Uint8Array>();
      for (const [id, doc] of source) {
        const mirrored = target.get(id);
        if (mirrored === undefined) {
          missing += 1;
          continue;
        }
        compared += 1;
        if (!same(doc, mirrored)) {
          diffs += 1;
          if (!equivalentV1(doc, mirrored).equal) v1Diffs += 1;
        }
      }
      for (const id of target.keys()) if (!source.has(id)) extra += 1;
    }
  }
  if (diffs > 0) problems.push(`${diffs} raw.docs rows differ from the source`);
  if (missing > 0) problems.push(`${missing} source documents missing from raw.docs`);
  if (extra > 0) problems.push(`${extra} raw.docs rows not in the source`);

  // Typed rows match raw.docs for the contracted collection.
  const siweRaw = rawByNs.get(`${prefix}siwenonces`) ?? new Map<string, Uint8Array>();
  const typedById = new Map(stored.typed.map((row) => [row.id, row]));
  const rawCt = new Map(stored.raw.filter((row) => row.ns === `${prefix}siwenonces`).map((row) => [hex(row.id), row.ct]));
  for (const [id, doc] of siweRaw) {
    const parsed = BSON.deserialize(doc) as { _id: ObjectId; nonce: string };
    const row = typedById.get(parsed._id.toHexString());
    if (row === undefined || row.nonce !== parsed.nonce || row.src !== rawCt.get(id)) typedMismatches += 1;
  }
  if (stored.typed.length !== siweRaw.size) typedMismatches += Math.abs(stored.typed.length - siweRaw.size);
  if (typedMismatches > 0) problems.push(`${typedMismatches} typed rows do not match raw.docs`);

  // Exact stream counts, one per CRUD event the stream delivered.
  const expected = new Map<string, bigint>();
  for (const event of reference) {
    if (!CRUD.has(event.op) || !upTo(event.ct) || event.ns === null) continue;
    const key = `${event.ns} ${event.op}`;
    expected.set(key, (expected.get(key) ?? 0n) + 1n);
  }
  const actual = new Map(stored.counts.map((row) => [`${row.ns} ${row.op}`, row.events]));
  for (const key of new Set([...expected.keys(), ...actual.keys()])) {
    if ((expected.get(key) ?? 0n) !== (actual.get(key) ?? 0n)) problems.push(`stream_counts ${key}: ${actual.get(key) ?? 0n} for ${expected.get(key) ?? 0n} events`);
  }

  // Every expanded event once.
  const seen = new Set<string>();
  for (const row of stored.unmapped) {
    const key = `${row.ns} ${row.op} ${row.ct} ${hex(row.token)}`;
    if (seen.has(key)) problems.push(`unmapped_events repeats ${row.op} in ${row.ns}`);
    seen.add(key);
  }
  const expanded = reference.filter((event) => !CRUD.has(event.op) && upTo(event.ct)).length;
  if (stored.unmapped.length !== expanded) problems.push(`unmapped_events ${stored.unmapped.length} for ${expanded} expanded events`);

  // Every delete in delete_log, nothing else.
  const logged = new Set(stored.deletes.map((row) => `${row.ns} ${hex(row.id)} ${row.ct}`));
  const deletes = reference.filter((event) => event.op === "delete" && upTo(event.ct) && event.ns !== null && !EXCLUDED.has(event.ns.slice(prefix.length)));
  for (const event of deletes) {
    if (!logged.has(`${event.ns} ${hex(event.id!)} ${event.ct}`)) problems.push(`a delete in ${event.ns} is missing from delete_log`);
  }
  if (stored.deletes.length !== deletes.length) problems.push(`delete_log ${stored.deletes.length} for ${deletes.length} deletes`);

  return report(resumeAt === null ? null : int64ToTs(resumeAt), checkpoint.state);

  function report(at: OplogTs | null, state: string): OracleReport {
    return {
      resumeAt: at,
      state,
      groups: history.length,
      compared,
      diffs,
      v1Diffs,
      missing,
      extra,
      typedMismatches,
      rebuilt: stored.rebuilt,
      problems,
    };
  }
}

/** The oracle, failing on any problem. */
export async function assertOracle(
  scenario: Scenario,
  reference: readonly RefEvent[],
  what: string,
  options: OracleOptions = {},
): Promise<OracleReport> {
  const result = await oracle(scenario, reference, options);
  assert.deepEqual(result.problems, [], `${what}: the oracle failed`);
  return result;
}

/**
 * A digest of everything the applier writes except the checkpoint row:
 * raw.docs, the history, the counts, the unmapped events, the delete log and
 * the typed rows. Equal digests mean nothing was written in between.
 */
export async function writtenDigest(scenario: Scenario): Promise<string> {
  return scenario.backend.read(async (sql) => {
    const hash = createHash("sha256");
    for (const query of [
      "SELECT ns, id, doc, cluster_time, token FROM raw.docs ORDER BY ns, id",
      "SELECT seq, group_max_cluster_time, resume_token FROM sync.checkpoint_history ORDER BY seq",
      "SELECT ns, op, events FROM sync.stream_counts ORDER BY ns, op",
      "SELECT ns, operation_type, cluster_time, token FROM sync.unmapped_events ORDER BY seq",
      "SELECT ns, id, cluster_time FROM sync.delete_log ORDER BY ns, id, cluster_time",
      "SELECT ns, id, cluster_time FROM sync.image_rebuilds ORDER BY ns, id, cluster_time",
      "SELECT id, nonce, _src_ts FROM identity.siwenonces ORDER BY id",
    ]) {
      const { rows } = await sql.query(query);
      for (const row of rows) {
        for (const value of Object.values(row)) {
          hash.update(value instanceof Uint8Array ? hex(value) : String(value));
          hash.update("\u0000");
        }
        hash.update("\n");
      }
    }
    return hash.digest("hex");
  });
}

/** Sets the stored token to the history row `back` rows before the last (0: the last row's own). */
export async function rewindCheckpoint(scenario: Scenario, back: number): Promise<void> {
  await scenario.backend.read(async (sql) => {
    const { rowCount } = await sql.query(
      `UPDATE sync.checkpoint SET resume_token =
         (SELECT resume_token FROM sync.checkpoint_history ORDER BY seq DESC OFFSET $1::bigint LIMIT 1)
       WHERE id = 1`,
      [BigInt(back)],
    );
    assert.equal(rowCount, 1);
  });
}

// ------------------------------------------------------------------ outages

/**
 * The engine containers ./outage.e2e.test.ts stops and starts, by name: the
 * conformance workflow's postgres:18 and rs0 mongod. Without one, the cases
 * that need it skip, unless SYNC_BRIDGE_REQUIRE_OUTAGE=1 fails them instead.
 */
export const PG_CONTAINER = process.env.SYNC_BRIDGE_TEST_PG_CONTAINER || undefined;
export const MONGO_CONTAINER = process.env.SYNC_BRIDGE_TEST_MONGO_CONTAINER || undefined;
export const OUTAGE_REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_OUTAGE === "1";

/** Disposable engines only: the workflow's containers are named sync-bridge-*. */
const CONTAINER_NAME = /^sync-bridge-[a-z0-9][a-z0-9_.-]{0,62}$/;
/** docker stop waits up to 60 s for a clean shutdown before it kills; the rest is a loaded runner. */
const DOCKER_TIMEOUT_MS = 180_000;

export interface EngineContainer {
  /**
   * docker stop: the engine shuts down (postgres:18 stops on SIGINT, a fast
   * shutdown that ends every session; mongod on SIGTERM, cleanly) and the
   * container's published port closes, so a new connection is refused.
   */
  stop(): Promise<void>;
  /** docker start: the same container, volume and port again. A no-op on a running one; the engine may still be starting. */
  start(): Promise<void>;
}

export function engineContainer(name: string): EngineContainer {
  assert.ok(CONTAINER_NAME.test(name), "an outage container must be one of the workflow's sync-bridge-* containers");
  const docker = async (args: readonly string[]) => {
    await execFileAsync("docker", [...args, name], { timeout: DOCKER_TIMEOUT_MS });
  };
  return {
    stop: () => docker(["stop", "--time", "60"]),
    start: () => docker(["start"]),
  };
}

/** Whether ps reports `pid` stopped (state T); false once it is gone. */
async function processStopped(pid: number): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "stat=", "-p", String(pid)]);
    return stdout.trim().startsWith("T");
  } catch {
    return false;
  }
}

/** Polls `ready` until it holds, failing with `what` after `timeoutMs`. Errors in `ready` count as not yet. */
async function eventually(ready: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    if (await ready().catch(() => false)) return;
    assert.ok(performance.now() < deadline, `${what} within ${timeoutMs} ms`);
    await sleep(250);
  }
}

/** Waits until the replica set answers hello as a writable primary again, as after a restart. */
export async function waitForPrimary(rs: Rs0, timeoutMs = 120_000): Promise<void> {
  await eventually(
    async () => (await rs.client.db("admin").command({ hello: 1 })).isWritablePrimary === true,
    timeoutMs,
    "a writable primary",
  );
}

/**
 * Waits until the scenario's Postgres answers a statement again, as after a
 * restart: the first ones may meet a closed port, a starting server or a
 * pooled connection the shutdown ended.
 */
export async function waitForPg(scenario: Scenario, timeoutMs = 120_000): Promise<void> {
  await eventually(
    async () => {
      await scenario.backend.read((sql) => sql.query("SELECT 1"));
      return true;
    },
    timeoutMs,
    "Postgres answers",
  );
}

/** sync.checkpoint.writer_epoch: the epoch the last writer-lock claim took. */
export async function writerEpoch(scenario: Scenario): Promise<bigint> {
  return scenario.backend.read(async (sql) => {
    const { rows } = await sql.query<{ writer_epoch: bigint }>("SELECT writer_epoch FROM sync.checkpoint WHERE id = 1");
    assert.ok(rows[0], "the store is initialised");
    return rows[0].writer_epoch;
  });
}

/**
 * Waits until a group at or after `at` is committed. Postgres only: a
 * PGlite directory cannot be read while the child has it open.
 */
export async function waitApplied(scenario: Scenario, at: OplogTs, timeoutMs = 120_000): Promise<void> {
  assert.ok(ON_PG, "waitApplied reads the store while a child runs: Postgres only");
  const target = tsToInt64(at);
  await eventually(
    () =>
      scenario.backend.read(async (sql) => {
        const { rows } = await sql.query<{ ct: bigint | null }>("SELECT max(group_max_cluster_time) AS ct FROM sync.checkpoint_history");
        const ct = rows[0]?.ct ?? null;
        return ct !== null && ct >= target;
      }),
    timeoutMs,
    "the group committed",
  );
}
