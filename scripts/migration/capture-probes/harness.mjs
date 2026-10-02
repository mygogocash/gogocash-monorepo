#!/usr/bin/env node
/**
 * capture-probes harness — run the plan §14.2-A change-stream probes against a
 * throwaway replica set (#3045).
 *
 * WHY. Plan §6.1 (where a stream starts and which straddling groups it skips)
 * and §7.1 (how the applier groups, reassembles and reacts to DDL) assume
 * server behaviour that must be measured on the exact mongod version before
 * the bridge (#3020) is built on it. Each probe produces the condition it
 * tests, proves with a negative control that the condition really occurred,
 * and records the variant the server showed.
 *
 * TARGETS. Exactly one of:
 *   --fresh-container   `docker run --rm` of PROBE_IMAGE (tag@sha256 only) on a
 *                       tmpfs /data/db with GLIBC_TUNABLES=glibc.pthread.rseq=1
 *                       (SERVER-121912), a unique name and a random loopback
 *                       port; rs0 is initiated through the driver.
 *   PROBE_MONGO_URI     an existing replica set on loopback (`npm run e2e:up`,
 *                       or a local mongod --replSet rs0). `--initiate` runs
 *                       replSetInitiate when it reports NotYetInitialized,
 *                       and only when getCmdLineOpts shows its dbPath under
 *                       os.tmpdir() (or PROBE_ALLOW_INITIATE names its port):
 *                       initiating writes to the node before the throwaway
 *                       check can list its databases.
 * A target that is not loopback, not a replica set, or that holds any database
 * other than admin, config, local, gogocash-e2e or capture_probes_* is refused
 * (exit 4): the probes create, rewrite and drop collections and read the oplog.
 * PROBE_TARGET_LABEL=local-binary-<os>-<arch> must equal buildInfo's
 * target_os-target_arch, or the run is refused (exit 4).
 * With no target the run is SKIPPED (exit 0), or exit 3 with
 * PROBE_REQUIRE_MONGO=1.
 *
 * CLEANUP. The container name is chosen before `docker run`; a failed run
 * removes it, and SIGINT or SIGTERM remove it before exiting 130 or 143.
 *
 * VALUES. Probes write synthetic documents only. The harness never prints a
 * document, an id, a payload, a connection string or a server error message:
 * events are reduced to metadata on read (`eventMeta`), lsids and document
 * keys are hashed with a per-run salt, payloads are compared by SHA-256, and
 * errors are reported by codeName. The results file is checked by report.mjs
 * `validateResults` before it is written.
 *
 * No sleeps. Streams open at `startAtOperationTime` from a marker write and
 * read until an end-marker write; readiness waits use the driver's server
 * selection and awaitable `hello`.
 *
 * USAGE.
 *   PROBE_MONGO_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true' \
 *     node scripts/migration/capture-probes/harness.mjs --probes 1-5 --out "${TMPDIR:-/tmp}/capture-probes.json"
 *   PROBE_IMAGE='mongo:8.0.28@sha256:…' \
 *     node scripts/migration/capture-probes/harness.mjs --fresh-container --probes 1-5
 *
 * Exit 0 every probe PASS or SKIPPED, 1 a probe FAIL or INCONCLUSIVE, 2 usage,
 * 3 no target while required, 4 the target was refused.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BSON, MongoClient, Timestamp } from "mongodb";

import { ReportError, SCHEMA, renderTable, renderTotals, validateResults } from "./report.mjs";
import probe1 from "./probe-1-txn-contiguity.probe.mjs";
import probe2 from "./probe-2-start-straddle.probe.mjs";
import probe3 from "./probe-3-insertmany-clustertime.probe.mjs";
import probe4 from "./probe-4-split-large-event.probe.mjs";
import probe5 from "./probe-5-expanded-events.probe.mjs";

const PROBES = new Map([probe1, probe2, probe3, probe4, probe5].map((probe) => [probe.probe, probe]));

/** Probe 6 (mongodump --oplog under load) is S7: deferred, see README. */
const DEFERRED = new Map([
  [
    6,
    {
      name: "dump-under-load",
      variant: "deferred",
      control: "needs mongodump and mongorestore in the runner (S7)",
    },
  ],
]);

const IMAGE_REF = /^mongo:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/;
const LOCAL_BINARY = /^local-binary-[a-z0-9_]+(?:-[a-z0-9_]+)*$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const ALLOWED_DATABASES = /^(?:admin|config|local|gogocash-e2e|capture_probes_[a-z0-9_]+)$/;
const MiB = 1024 * 1024;

class HarnessError extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** `1-5`, `1,2,4` or `2` → sorted unique probe numbers in 1..6. */
export function parseProbeList(spec) {
  const numbers = new Set();
  for (const part of String(spec).split(",")) {
    const range = /^\s*(\d)\s*(?:-\s*(\d)\s*)?$/.exec(part);
    if (!range) return null;
    const from = Number(range[1]);
    const to = range[2] === undefined ? from : Number(range[2]);
    if (from < 1 || to > 6 || from > to) return null;
    for (let n = from; n <= to; n += 1) numbers.add(n);
  }
  return [...numbers].sort((a, b) => a - b);
}

export function parseArgs(argv) {
  const args = { probes: [1, 2, 3, 4, 5], freshContainer: false, initiate: false, out: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--probes" && argv[index + 1]) {
      args.probes = parseProbeList(argv[++index]);
      if (!args.probes) return null;
    } else if (arg === "--fresh-container") args.freshContainer = true;
    else if (arg === "--initiate") args.initiate = true;
    else if (arg === "--out" && argv[index + 1]) args.out = argv[++index];
    else return null;
  }
  return args;
}

/** A per-run salted hash: stable within a run, meaningless across runs. */
export function createHasher(salt = randomBytes(16)) {
  return (value) => {
    const bytes = Buffer.isBuffer(value)
      ? value
      : value instanceof Uint8Array
        ? Buffer.from(value)
        : Buffer.from(BSON.EJSON.stringify(value, { relaxed: false }));
    return createHash("sha256").update(salt).update(bytes).digest("hex").slice(0, 16);
  };
}

const tsOf = (timestamp) => ({ t: timestamp.t, i: timestamp.i });
export const toTimestamp = ({ t, i }) => new Timestamp({ t, i });

/**
 * Reduce one raw change event to the metadata the analyzers read. The raw
 * event is not kept; nothing of its values leaves this function except
 * salted hashes of the lsid id and the documentKey.
 */
export function eventMeta(raw, batch, hash, seq) {
  return {
    seq,
    batch,
    op: raw.operationType ?? null,
    coll: raw.ns?.coll ?? null,
    ct: raw.clusterTime ? tsOf(raw.clusterTime) : null,
    lsid: raw.lsid?.id ? hash(raw.lsid.id.buffer) : null,
    txn: raw.txnNumber === undefined || raw.txnNumber === null ? null : String(raw.txnNumber),
    txnOpIndex: Object.hasOwn(raw, "txnOpIndex"),
    docKey: raw.documentKey ? hash(raw.documentKey) : null,
    split: raw.splitEvent
      ? { fragment: raw.splitEvent.fragment, of: raw.splitEvent.of }
      : null,
    hasFullDocument: raw.fullDocument !== undefined && raw.fullDocument !== null,
    hasUpdateDescription: Object.hasOwn(raw, "updateDescription"),
    hasOperationDescription: Object.hasOwn(raw, "operationDescription"),
    fields: Object.keys(raw),
  };
}

/** A server or driver error reduced to its code name, never its message. */
export function errorCode(error) {
  if (error && typeof error.codeName === "string" && /^[A-Za-z]{1,60}$/.test(error.codeName)) {
    return Number.isInteger(error.code) ? `${error.codeName}(${error.code})` : error.codeName;
  }
  if (error && Number.isInteger(error.code)) return `code(${error.code})`;
  if (error && typeof error.name === "string" && /^[A-Za-z]{1,60}$/.test(error.name)) {
    return error.name;
  }
  return "unknown";
}

function docker(args, { allowFail = false } = {}) {
  const result = spawnSync("docker", args, { encoding: "utf8", timeout: 120_000 });
  if (result.status !== 0 && !allowFail) {
    throw new HarnessError(`docker ${args[0]} failed (exit ${result.status ?? "signal"})`, 1);
  }
  return result;
}

function assertImageRef(image) {
  if (!IMAGE_REF.test(image ?? "")) {
    throw new HarnessError("PROBE_IMAGE must be mongo:<x.y.z>@sha256:<digest>", 2);
  }
}

/** A unique container name, chosen before `docker run` so cleanup knows it. */
export function containerName(runId) {
  return `capture-probe-${runId}-${randomBytes(4).toString("hex")}`.toLowerCase();
}

/**
 * Start a fresh, throwaway container named `name` and return its loopback
 * port. Any failure after `docker run` was attempted removes the container.
 */
export function startContainer(image, name) {
  assertImageRef(image);
  try {
    docker([
      "run",
      "--detach",
      "--rm",
      "--name",
      name,
      "--publish",
      "127.0.0.1::27017",
      "--tmpfs",
      "/data/db:rw,size=2g",
      "--env",
      "GLIBC_TUNABLES=glibc.pthread.rseq=1",
      image,
      "--replSet",
      "rs0",
      "--bind_ip_all",
      "--oplogSize",
      "1024",
      "--wiredTigerCacheSizeGB",
      "1",
    ]);
  } catch (error) {
    // A failed run can still leave a created container behind.
    stopContainer(name);
    throw error;
  }
  let port;
  try {
    port = /:(\d+)\s*$/m.exec(docker(["port", name, "27017/tcp"]).stdout)?.[1];
  } catch (error) {
    stopContainer(name);
    throw error;
  }
  if (!port) {
    docker(["rm", "--force", name], { allowFail: true });
    throw new HarnessError("could not read the container's loopback port", 1);
  }
  return { name, port: Number(port) };
}

export function stopContainer(name) {
  docker(["rm", "--force", name], { allowFail: true });
}

/**
 * Once-only SIGINT / SIGTERM handlers that remove the container and exit 130
 * / 143. Returns a function that uninstalls them.
 */
export function stopOnSignal(name) {
  let fired = false;
  const handlers = [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ].map(([signal, code]) => {
    const handler = () => {
      if (fired) return;
      fired = true;
      console.error(`[capture-probes] ${signal}: removing the probe container`);
      stopContainer(name);
      process.exit(code);
    };
    process.once(signal, handler);
    return [signal, handler];
  });
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}

/** `path` with symlinks resolved, also when its last segments do not exist. */
function resolvedPath(path) {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(resolvedPath(parent), basename(absolute));
  }
}

/**
 * replSetInitiate writes to the node before assertThrowaway can list its
 * databases, so `--initiate` needs other proof that the node is throwaway:
 * its absolute dbPath lies strictly under the temp dir (both resolved, as
 * macOS /tmp is /private/tmp), or PROBE_ALLOW_INITIATE names its exact port.
 */
export function assertInitiateAllowed({ dbPath, port, tmpDir = tmpdir(), allowPort }) {
  if (allowPort !== undefined && allowPort !== "") {
    if (/^\d{1,5}$/.test(allowPort) && Number(allowPort) === port) return;
    throw new HarnessError("PROBE_ALLOW_INITIATE does not name this target's port; refusing to initiate", 4);
  }
  if (typeof dbPath !== "string" || !isAbsolute(dbPath)) {
    throw new HarnessError("cannot read an absolute dbPath from the target; refusing to initiate", 4);
  }
  const rel = relative(resolvedPath(tmpDir), resolvedPath(dbPath));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new HarnessError(
      "the target's dbPath is not under the temp dir; refusing to initiate (PROBE_ALLOW_INITIATE=<port> opts one node in)",
      4,
    );
  }
}

/**
 * Wait for the member to be a writable primary, initiating rs0 if asked. A
 * node the harness did not start itself (`ownContainer`) must first pass
 * `assertInitiateAllowed`.
 */
export async function ensureReplicaSet(
  client,
  { initiate, memberHost, ownContainer = false, port, tmpDir, allowPort, deadlineMs = 90_000 },
) {
  const admin = client.db("admin");
  try {
    await admin.command({ replSetGetStatus: 1 });
  } catch (error) {
    if (error?.code !== 94 || !initiate) {
      throw new HarnessError(`target is not an initiated replica set (${errorCode(error)})`, 4);
    }
    if (!ownContainer) {
      const opts = await admin.command({ getCmdLineOpts: 1 }).catch((cause) => {
        throw new HarnessError(`cannot read the target's options (${errorCode(cause)}); refusing to initiate`, 4);
      });
      assertInitiateAllowed({ dbPath: opts?.parsed?.storage?.dbPath, port, tmpDir, allowPort });
    }
    await admin.command({
      replSetInitiate: { _id: "rs0", members: [{ _id: 0, host: memberHost }] },
    });
  }
  // Awaitable hello: the server answers when its topology changes, so this
  // waits for the election without a client-side sleep.
  const deadline = Date.now() + deadlineMs;
  let topologyVersion;
  while (Date.now() < deadline) {
    const hello = await admin.command(
      topologyVersion ? { hello: 1, topologyVersion, maxAwaitTimeMS: 1000 } : { hello: 1 },
      { promoteLongs: false },
    );
    if (hello.isWritablePrimary) return;
    topologyVersion = hello.topologyVersion;
  }
  throw new HarnessError("replica set did not elect a primary in time", 1);
}

/** Refuse a client whose seed list names anything but loopback. */
export function assertLoopback(client) {
  const hosts = client.options.hosts ?? [];
  if (hosts.length === 0 || hosts.some((host) => host.socketPath || !LOOPBACK.has(host.host))) {
    throw new HarnessError("PROBE_MONGO_URI must name loopback hosts only", 4);
  }
}

/** Refuse a target holding any database the probes did not create. */
export async function assertThrowaway(client) {
  assertLoopback(client);
  const { databases } = await client
    .db("admin")
    .command({ listDatabases: 1, nameOnly: true })
    .catch((error) => {
      throw new HarnessError(`cannot list databases (${errorCode(error)})`, 4);
    });
  const foreign = databases.filter((db) => !ALLOWED_DATABASES.test(db.name)).length;
  if (foreign > 0) {
    throw new HarnessError(`target holds ${foreign} non-probe database(s); refusing`, 4);
  }
}

/**
 * The probe context: one database per run, a hasher, marker writes, and a raw
 * change-stream reader that records getMore batch boundaries.
 */
export function createContext({ client, uri, clientOptions, dbName, hash }) {
  const extras = [];
  const db = client.db(dbName);
  let markerSeq = 0;

  const ctx = {
    client,
    db,
    dbName,
    hash,
    /** A second client (its own connection pool and sessions). */
    async connect(options = {}) {
      const other = new MongoClient(uri, { ...clientOptions, ...options });
      extras.push(other);
      await other.connect();
      return other;
    },
    async closeExtras() {
      while (extras.length > 0) await extras.pop().close().catch(() => {});
    },
    /**
     * A marker write outside any session: its operationTime opens a stream
     * (inclusive), and its hashed documentKey ends one.
     */
    async marker(label) {
      markerSeq += 1;
      const id = `${label}-${markerSeq}`;
      const reply = await db.command({ insert: "_markers", documents: [{ _id: id }] });
      return { ts: tsOf(reply.operationTime), docKey: hash({ _id: id }) };
    },
    isMarker(meta, marker) {
      return meta.coll === "_markers" && meta.docKey === marker.docKey;
    },
    /**
     * Read a database-level change stream from `start` until `until(meta)` is
     * true. `inspect(raw, meta)` may look at the raw event (probe 4 hashes a
     * payload) and must not retain it. A server error ends the read and is
     * returned as its code name.
     */
    async capture({
      start,
      until,
      options = {},
      tail = [],
      batchSize = 4,
      inspect,
      deadlineMs = 60_000,
    }) {
      const session = client.startSession();
      const events = [];
      let cursorId = null;
      let batches = 0;
      let seq = 0;
      const deadline = Date.now() + deadlineMs;
      const command = (body) => db.command(body, { session, promoteLongs: false });
      try {
        const reply = await command({
          aggregate: 1,
          pipeline: [
            { $changeStream: { ...options, startAtOperationTime: toTimestamp(start) } },
            ...tail,
          ],
          cursor: { batchSize },
        });
        cursorId = reply.cursor.id;
        let batch = reply.cursor.firstBatch;
        for (;;) {
          for (const raw of batch) {
            const meta = eventMeta(raw, batches, hash, seq++);
            if (inspect) inspect(raw, meta);
            events.push(meta);
            if (until(meta)) return { events, batches: batches + 1, error: null };
          }
          if (Date.now() > deadline) {
            return { events, batches: batches + 1, error: "ProbeDeadline" };
          }
          const next = await command({
            getMore: cursorId,
            collection: "$cmd.aggregate",
            batchSize,
            maxTimeMS: 1000,
          });
          batches += 1;
          batch = next.cursor.nextBatch;
          cursorId = next.cursor.id;
        }
      } catch (error) {
        return { events, batches: batches + 1, error: errorCode(error) };
      } finally {
        if (cursorId && !(cursorId.isZero?.() ?? Number(cursorId) === 0)) {
          await command({ killCursors: "$cmd.aggregate", cursors: [cursorId] }).catch(() => {});
        }
        await session.endSession().catch(() => {});
      }
    },
    /** The oplog entries of one transaction: ts and partialTxn only. */
    async oplogTxnEntries(lsidId, txnNumber) {
      const entries = await client
        .db("local")
        .collection("oplog.rs")
        .find(
          { "lsid.id": lsidId, txnNumber: BSON.Long.fromNumber(Number(txnNumber)) },
          { projection: { ts: 1, "o.partialTxn": 1 } },
        )
        .sort({ $natural: 1 })
        .toArray();
      return entries.map((entry) => ({ ts: tsOf(entry.ts), partial: entry.o?.partialTxn === true }));
    },
    /**
     * How many oplog entries in [first, last] belong to anything but this
     * transaction. A count only.
     */
    async oplogForeignBetween(lsidId, txnNumber, first, last) {
      return client
        .db("local")
        .collection("oplog.rs")
        .countDocuments({
          ts: { $gte: toTimestamp(first), $lte: toTimestamp(last) },
          $nor: [{ "lsid.id": lsidId, txnNumber: BSON.Long.fromNumber(Number(txnNumber)) }],
        });
    },
    /** The oplog ts of plain inserts of the given synthetic `_id`s into `coll`. */
    async oplogInsertTimes(coll, ids) {
      const entries = await client
        .db("local")
        .collection("oplog.rs")
        .find({ op: "i", ns: `${dbName}.${coll}`, "o._id": { $in: ids } }, { projection: { ts: 1 } })
        .toArray();
      return entries.map((entry) => tsOf(entry.ts));
    },
    /**
     * The oplog shape of writes to one collection since `since`: each applyOps
     * entry's op count, whether it carries an lsid and a txnNumber, and its
     * multiOpType; plus the number of plain insert entries. Metadata only.
     */
    async oplogWritesFor(coll, since) {
      const oplog = client.db("local").collection("oplog.rs");
      const ns = `${dbName}.${coll}`;
      const after = { ts: { $gt: toTimestamp(since) } };
      const applyOps = await oplog
        .find(
          { ...after, op: "c", "o.applyOps.0.ns": ns },
          { projection: { ts: 1, lsid: 1, txnNumber: 1, multiOpType: 1, "o.applyOps.op": 1 } },
        )
        .sort({ $natural: 1 })
        .toArray();
      const plain = await oplog.countDocuments({ ...after, op: "i", ns });
      return {
        applyOps: applyOps.map((entry) => ({
          ts: tsOf(entry.ts),
          ops: entry.o?.applyOps?.length ?? 0,
          lsid: Boolean(entry.lsid),
          txnNumber: entry.txnNumber !== undefined && entry.txnNumber !== null,
          multiOpType: Number.isInteger(entry.multiOpType) ? entry.multiOpType : null,
        })),
        plain,
      };
    },
    /** Kernel-reported peak resident memory of this process, in MiB. */
    maxRssMiB() {
      const kib = process.resourceUsage().maxRSS;
      return Math.round((kib * 1024 * 10) / MiB) / 10;
    },
  };
  return ctx;
}

/**
 * The row's target for a PROBE_MONGO_URI run. A local-binary label is a claim
 * about the server, so it must equal buildInfo's target_os-target_arch.
 */
function assertLabelShape(label) {
  if (label !== undefined && label !== "" && !LOCAL_BINARY.test(label)) {
    throw new HarnessError("PROBE_TARGET_LABEL must be local-binary-<os>-<arch>", 2);
  }
}

export function targetLabel(label, build) {
  assertLabelShape(label);
  if (label === undefined || label === "") return "existing-replica-set";
  if (build.split("-").includes("unknown") || label !== `local-binary-${build}`) {
    throw new HarnessError(
      "PROBE_TARGET_LABEL disagrees with the server's buildInfo (target_os-target_arch); refusing",
      4,
    );
  }
  return label;
}

function runIdFrom(env) {
  const raw = env.PROBE_RUN_ID ?? `local-${randomBytes(3).toString("hex")}`;
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(raw)) {
    throw new HarnessError("PROBE_RUN_ID must match [A-Za-z0-9._-]{1,64}", 2);
  }
  return raw;
}

function driverVersion() {
  const manifest = new URL("../../../node_modules/mongodb/package.json", import.meta.url);
  try {
    return JSON.parse(readFileSync(manifest, "utf8")).version;
  } catch {
    return "0.0.0";
  }
}

async function main(argv, env) {
  const args = parseArgs(argv);
  if (!args) {
    console.error(
      "usage: harness.mjs [--probes 1-5] [--fresh-container | --initiate] [--out <results.json>]",
    );
    return 2;
  }
  const runId = runIdFrom(env);
  let container = null;
  let uninstallSignals = () => {};
  let uri;
  let memberHost;
  if (args.freshContainer) {
    assertImageRef(env.PROBE_IMAGE);
    const name = containerName(runId);
    uninstallSignals = stopOnSignal(name);
    try {
      container = startContainer(env.PROBE_IMAGE, name);
    } catch (error) {
      uninstallSignals();
      throw error;
    }
    uri = `mongodb://127.0.0.1:${container.port}/?directConnection=true`;
    memberHost = "127.0.0.1:27017";
  } else if (env.PROBE_MONGO_URI) {
    uri = env.PROBE_MONGO_URI;
    // Shape now, agreement with buildInfo once connected.
    assertLabelShape(env.PROBE_TARGET_LABEL);
  } else {
    const required = env.PROBE_REQUIRE_MONGO === "1";
    console.error(
      `[capture-probes] no target: set PROBE_MONGO_URI or pass --fresh-container${
        required ? "" : " (SKIPPED)"
      }`,
    );
    return required ? 3 : 0;
  }

  const clientOptions = {
    directConnection: true,
    serverSelectionTimeoutMS: 60_000,
    appName: "capture-probes",
  };
  const client = new MongoClient(uri, clientOptions);
  const dbName = `capture_probes_${runId.toLowerCase().replace(/[^a-z0-9]/g, "_")}`;
  const results = [];
  let run;
  let guarded = false;
  try {
    assertLoopback(client);
    await client.connect();
    const host = client.options.hosts[0];
    if (!container) memberHost = `${host.host}:${host.port}`;
    // buildInfo answers on an uninitiated node, so the label is checked
    // against the server before --initiate can change anything.
    const info = await client.db("admin").command({ buildInfo: 1 });
    const env_ = info.buildEnvironment ?? {};
    const build = `${env_.target_os ?? "unknown"}-${env_.target_arch ?? "unknown"}`
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-");
    const target = container ? env.PROBE_IMAGE : targetLabel(env.PROBE_TARGET_LABEL, build);
    await ensureReplicaSet(client, {
      initiate: Boolean(container) || args.initiate,
      memberHost,
      ownContainer: Boolean(container),
      port: host.port,
      allowPort: env.PROBE_ALLOW_INITIATE,
    });
    await assertThrowaway(client);
    guarded = true;
    run = {
      id: runId,
      target,
      serverVersion: /^\d+\.\d+\.\d+$/.test(info.version) ? info.version : "unknown",
      build,
      driver: driverVersion(),
    };
    const ctx = createContext({ client, uri, clientOptions, dbName, hash: createHasher() });
    for (const number of args.probes) {
      if (DEFERRED.has(number)) {
        results.push({ probe: number, status: "SKIPPED", ...DEFERRED.get(number) });
        continue;
      }
      const probe = PROBES.get(number);
      const started = Date.now();
      try {
        const result = await probe.run(ctx);
        results.push({ probe: number, name: probe.name, ...result });
      } catch (error) {
        results.push({
          probe: number,
          name: probe.name,
          status: "FAIL",
          variant: "error",
          control: `error=${errorCode(error)}`,
        });
      } finally {
        await ctx.closeExtras();
      }
      const last = results.at(-1);
      console.error(
        `[capture-probes] probe ${number} ${last.status} in ${Math.round((Date.now() - started) / 100) / 10}s`,
      );
    }
  } finally {
    // Only a target that passed the guard is ever written to or cleaned up.
    if (guarded) {
      await client
        .db(dbName)
        .dropDatabase()
        .catch(() => {});
    }
    await client.close().catch(() => {});
    if (container) stopContainer(container.name);
    uninstallSignals();
  }

  const doc = { schema: SCHEMA, run, probes: results };
  validateResults(doc);
  if (args.out) writeFileSync(args.out, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`${renderTable([doc])}\n\n${renderTotals([doc])}`);
  return results.every((result) => result.status === "PASS" || result.status === "SKIPPED") ? 0 : 1;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]);
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2), process.env).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      if (error instanceof HarnessError) {
        console.error(`[capture-probes] ${error.message}`);
        process.exitCode = error.exitCode;
        return;
      }
      if (error instanceof ReportError) {
        // Value-free by construction: a cell path and a rule.
        console.error(`[capture-probes] results refused: ${error.message}`);
        process.exitCode = 1;
        return;
      }
      console.error(`[capture-probes] failed (${errorCode(error)})`);
      process.exitCode = 1;
    },
  );
}
