#!/usr/bin/env node
/**
 * mongo-readonly-drill: try three ways to make MongoDB read-only, on a
 * throwaway local replica set, and say which one the freeze should use
 * (#6349, Stage 0 of the Neon move, plan on #2137).
 *
 * WHY. The switch to Postgres copies the data while nothing may write. The
 * freeze plan says "make MongoDB read-only for every credential and prove it
 * with a refused write", and nothing in the repo does that today. The Plan
 * on #6349 describes production as one Railway service, replica set `rs0`,
 * one member, started with a keyfile, with only a root user documented; the
 * #6348 run confirms it. So a way that does not bind
 * root protects nothing if the services connect as root.
 *
 * WHAT IT DOES. It starts a single-node replica set with a keyfile and two
 * users (root, and an application user with read and write on one database),
 * on 127.0.0.1 and a free port, with the same pinned and hash-checked `mongod`
 * as `scripts/mongo-test-replset.mjs`. Then, for each way, from a clean state:
 *
 *   A. role:      the application user becomes read only.
 *   B. fsyncLock: the member is locked against writes.
 *   C. stepDown:  the member stops being primary.
 *
 * and records: what a write does (refused, or left waiting), whether a read
 * and a full read of every collection still work, what happens to a
 * transaction that was open at that moment, what the root user can still do,
 * and how long the lift takes.
 *
 * Those probes go straight to the member (`directConnection=true`) and may
 * read from a member that is not primary, as the copy will. The API does
 * neither: it connects with `replicaSet=rs0` and the driver's defaults
 * (`docs/railway-mongo-replica-set.md`, `apps/api/src/app.module.ts`). So each
 * way is also measured on a connection of that kind, opened before the way
 * goes on: one write and one read, with the time each took to answer.
 *
 * It never touches any database other than the one it starts. It prints no
 * password and no connection string. The passwords live only in memory. The
 * keyfile, the data files and the server log live in a private temporary
 * folder that is deleted at the end, also on a failure or a kill.
 *
 * USAGE (from the repo root):
 *   node scripts/migration/mongo-readonly-drill.mjs
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  MONGODB_VERSION,
  PINNED_MONGOD_SHA256,
  buildPathFor,
  ensureMongod,
  stageMongod,
  stopReplicaSet,
  waitForExit,
} from "../mongo-test-replset.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const DATABASE = "drill";
const COLLECTIONS = ["items", "ledger"];
/** How long a probe waits before it calls a write "left waiting". */
const PROBE_MS = 3_000;
const START_TIMEOUT_MS = 60_000;
/**
 * How long a probe on the API's kind of connection waits. The driver's own
 * limit for finding a primary is 30 seconds, and a write that starts when
 * the driver already knows there is no primary was seen to take up to 37
 * seconds, so the limit is well above both.
 */
const API_PROBE_MS = 90_000;
/** A probe that outlives its limit by more than this means the host stalled. */
const STALL_MS = 5_000;

export const WAYS = ["role", "fsyncLock", "stepDown"];

export const WAY_LABELS = {
  role: "A. Role change: the application user becomes read only",
  fsyncLock: "B. Lock: `fsyncLock` on the member",
  stepDown: "C. Step-down: the member stops being primary",
};

/**
 * The server answers that mean "this write is not allowed now". Any other
 * failure (a dropped connection, a bug in the probe) is an error, not a
 * refusal, and a way is never recommended on the strength of one.
 */
const REFUSALS = new Set([
  "Unauthorized",
  "NotWritablePrimary",
  "NotPrimaryNoSecondaryOk",
  "NotPrimaryOrSecondary",
  "PrimarySteppedDown",
  "InterruptedDueToReplStateChange",
  "NoSuchTransaction",
]);

/**
 * What one probe saw, in words a report can print: "ok", "left waiting",
 * "refused (<code name>)" or "error (<name>)". A refusal the server marks as
 * one the driver may try again says so. Never the error's message: it can
 * carry a namespace or a user name.
 */
export function describeOutcome(result) {
  if (result.ok) return "ok";
  if (result.timedOut) return "left waiting";
  if (!REFUSALS.has(result.codeName)) {
    return `error (${result.codeName ?? "no name"})`;
  }
  return result.transient
    ? `refused (${result.codeName}, marked for a retry)`
    : `refused (${result.codeName})`;
}

/** Runs one probe with a time limit. A probe that outlives it is "left waiting". */
export async function probe(run, limitMs = PROBE_MS) {
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, timedOut: true }), limitMs);
  });
  const attempt = Promise.resolve()
    .then(run)
    .then(() => ({ ok: true }))
    .catch((error) => {
      // The server's own time limit is also "left waiting": the write did not
      // fail, it never got its turn.
      const codeName = error?.codeName ?? error?.name ?? null;
      if (codeName === "MaxTimeMSExpired") return { ok: false, timedOut: true };
      const transient =
        typeof error?.hasErrorLabel === "function" &&
        error.hasErrorLabel("TransientTransactionError");
      return { ok: false, timedOut: false, codeName, transient };
    });
  try {
    return await Promise.race([attempt, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** An outcome with the time it took: "ok after 0.0 s". */
export function describeTimedOutcome(result, ms, limitMs = Infinity) {
  const text = `${describeOutcome(result)} after ${(ms / 1000).toFixed(1)} s`;
  // A probe cannot take longer than its limit unless the host was asleep or
  // starved: the time, and the whole run, are then not to be trusted.
  return ms > limitMs + STALL_MS
    ? `${text} (the host stalled: do not use this run)`
    : text;
}

/**
 * What a way does to the API itself, which connects through the replica set
 * and reads from the primary only.
 */
export function apiNote(observation) {
  if (!observation?.apiRead) return "";
  const write = observation.apiWrite?.startsWith("refused")
    ? "On the API's kind of connection a write is refused too."
    : observation.apiWrite?.startsWith("left waiting")
      ? "On the API's kind of connection a write is not refused: it gets no answer, and holds its caller until the way is lifted."
      : `On the API's kind of connection a write is not refused at once (${observation.apiWrite}): each request that writes holds its caller that long.`;
  const read = observation.apiRead.startsWith("ok")
    ? "A read still works there while it is on."
    : `A read does not work there while it is on (${observation.apiRead}): members cannot browse during the freeze unless the API reads another way. With \`readPreference=secondaryPreferred\` added to the same connection: ${observation.apiRelaxedRead}.`;
  return `${write} ${read}`;
}

/** True when the way stops the root user's writes as well. */
export function bindsRoot(observation) {
  return observation.rootWrite !== "ok";
}

/**
 * The recommendation, from the observations alone.
 *
 * A way qualifies only if it stops the application's writes AND root's (the
 * services may connect as root), reads and a full read still work (the copy
 * needs them), a transaction that was open did not commit, and the lift works
 * (the way back needs it). A probe that ended in an error proves nothing, so
 * it disqualifies the way. Among those left, a way that refuses a write beats
 * one that leaves it waiting: a waiting write holds its connection and gives
 * the caller no answer.
 */
export function recommend(observations) {
  const stopped = (outcome) => outcome !== "ok" && !outcome.startsWith("error");
  const qualifies = (o) =>
    stopped(o.appWrite) &&
    stopped(o.rootWrite) &&
    o.read === "ok" &&
    o.fullRead === "ok" &&
    !o.transactionCommitted &&
    o.lifted;
  const candidates = WAYS.filter(
    (way) => observations[way] && qualifies(observations[way]),
  );
  if (candidates.length === 0) {
    return {
      way: null,
      reason:
        "No way stopped every write, kept reads working and could be lifted. The freeze cannot rely on any of the three.",
    };
  }
  const refusing = candidates.filter((way) =>
    observations[way].appWrite.startsWith("refused"),
  );
  const way = (refusing.length > 0 ? refusing : candidates)[0];
  return {
    way,
    reason: refusing.includes(way)
      ? "On a direct connection it stops root too, a write is refused at once, reads still work, and it can be lifted."
      : "On a direct connection it stops root too, reads still work, and it can be lifted. A write is left waiting, not refused: the freeze must stop the writers first.",
  };
}

/** The result table for the evidence file. */
export function renderTable(observations) {
  const rows = WAYS.filter((way) => observations[way]).map((way) => {
    const o = observations[way];
    return `| ${WAY_LABELS[way]} | ${o.appWrite} | ${o.read} | ${o.fullRead} | ${o.openTransaction} | ${o.rootWrite} | ${o.lift} |`;
  });
  return [
    "| Way | A write by the application user | A read | A full read of every collection | A transaction that was open | A write by root | The lift |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

/** The second table: the same ways, on a connection of the API's kind. */
export function renderApiTable(observations) {
  const rows = WAYS.filter((way) => observations[way]).map((way) => {
    const o = observations[way];
    return `| ${WAY_LABELS[way]} | ${o.apiWrite} | ${o.apiRead} | ${o.apiRelaxedRead} |`;
  });
  return [
    "| Way | A write, connected as the API connects | A read, connected as the API connects | A read there with `readPreference=secondaryPreferred` added |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadMongoDriver() {
  return createRequire(path.join(REPO_ROOT, "apps/api/package.json"))(
    "mongodb",
  );
}

/**
 * Starts mongod with a keyfile (so authentication is on, as in production),
 * initiates the set through the localhost exception, and creates the two
 * users. Returns the server handle and one client factory per user.
 */
async function startAuthReplicaSet(mongodPath, dataDir, mongodPin, onServer) {
  const { MongoClient } = loadMongoDriver();
  const binary = await stageMongod(mongodPath, dataDir, mongodPin);
  const port = await freePort();
  const keyFile = path.join(dataDir, "keyfile");
  writeFileSync(keyFile, randomBytes(48).toString("base64"), { mode: 0o600 });
  const dbPath = path.join(dataDir, "db");
  mkdirSync(dbPath);
  const logFile = path.join(dataDir, "mongod.log");
  const child = spawn(
    binary,
    [
      "--replSet",
      "rs0",
      "--keyFile",
      keyFile,
      "--bind_ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--dbpath",
      dbPath,
      "--logpath",
      logFile,
      "--nounixsocket",
      "--wiredTigerCacheSizeGB",
      "0.25",
      "--setParameter",
      "diagnosticDataCollectionEnabled=false",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const server = { child, exited: waitForExit(child), port, logFile };
  onServer(server);

  // The passwords stay in this closure: never logged, never written to disk.
  // (The keyfile is on disk, in the private folder that is deleted at the end.)
  const secrets = {
    root: randomBytes(18).toString("hex"),
    app: randomBytes(18).toString("hex"),
  };
  const base = `127.0.0.1:${port}/?directConnection=true`;
  const options = {
    serverSelectionTimeoutMS: PROBE_MS,
    socketTimeoutMS: 60_000,
  };
  // The address never carries a user or a password: they go in as options.
  const connect = (user, extra = "") =>
    new MongoClient(`mongodb://${base}${extra}`, {
      ...options,
      auth: { username: user, password: secrets[user] },
      authSource: "admin",
    });

  // As the API connects: through the replica set, with the driver's defaults
  // (no direct connection, reads from the primary, 30 s to find one).
  const connectAsApi = (user, extra = "") =>
    new MongoClient(
      `mongodb://127.0.0.1:${port}/${DATABASE}?replicaSet=rs0${extra}`,
      {
        auth: { username: user, password: secrets[user] },
        authSource: "admin",
      },
    );

  try {
    const first = new MongoClient(`mongodb://${base}`, {
      serverSelectionTimeoutMS: START_TIMEOUT_MS,
    });
    try {
      // A mongod that dies at start (a port taken, a bad flag) says so at
      // once; without this the connect below waits out its whole limit.
      await Promise.race([
        first.connect(),
        server.exited.then(() => {
          throw Object.assign(new Error("mongod stopped before it was ready"), {
            codeName: "MongodStoppedAtStart",
          });
        }),
      ]);
      const admin = first.db("admin");
      await admin.command({
        replSetInitiate: {
          _id: "rs0",
          members: [{ _id: 0, host: `127.0.0.1:${port}` }],
        },
      });
      const deadline = Date.now() + START_TIMEOUT_MS;
      for (;;) {
        const hello = await admin.command({ hello: 1 });
        if (hello.isWritablePrimary) break;
        if (Date.now() > deadline)
          throw new Error("no primary was elected in time");
        await sleep(200);
      }
      await admin.command({
        createUser: "root",
        pwd: secrets.root,
        roles: ["root"],
      });
    } finally {
      await first.close().catch(() => {});
    }
    // The set-up connection gets the start limit, not the probes' short one:
    // on a busy host the first connect as root can take more than 3 seconds.
    const root = new MongoClient(`mongodb://${base}`, {
      serverSelectionTimeoutMS: START_TIMEOUT_MS,
      auth: { username: "root", password: secrets.root },
      authSource: "admin",
    });
    await root.connect();
    await root.db("admin").command({
      createUser: "app",
      pwd: secrets.app,
      roles: [{ role: "readWrite", db: DATABASE }],
    });
    for (const name of COLLECTIONS) {
      await root
        .db(DATABASE)
        .collection(name)
        .insertMany([{ n: 1 }, { n: 2 }, { n: 3 }]);
    }
    await root.close();
  } catch (error) {
    await stopReplicaSet(server);
    throw error;
  }
  return { server, connect, connectAsApi };
}

async function waitForPrimary(client, limitMs = 60_000) {
  const started = Date.now();
  for (;;) {
    try {
      const hello = await client.db("admin").command({ hello: 1 });
      if (hello.isWritablePrimary) return Date.now() - started;
    } catch {
      // The connection drops on a step-down: try again.
    }
    if (Date.now() - started > limitMs) return null;
    await sleep(100);
  }
}

/** How each way is put on and taken off, as root. */
const APPLY = {
  role: (root) =>
    root
      .db("admin")
      .command({ updateUser: "app", roles: [{ role: "read", db: DATABASE }] }),
  fsyncLock: (root) => root.db("admin").command({ fsync: 1, lock: true }),
  stepDown: (root) =>
    root
      .db("admin")
      .command({ replSetStepDown: 600, force: true })
      // The server may close the connection as it steps down. Only that kind
      // of error is let through; the write probes then show whether it worked.
      .catch((error) => {
        if (!/Network|PoolCleared/.test(error?.name ?? "")) throw error;
      }),
};
const LIFT = {
  role: (root) =>
    root.db("admin").command({
      updateUser: "app",
      roles: [{ role: "readWrite", db: DATABASE }],
    }),
  fsyncLock: (root) => root.db("admin").command({ fsyncUnlock: 1 }),
  stepDown: (root) => root.db("admin").command({ replSetFreeze: 0 }),
};

async function observeWay(way, connect, connectAsApi) {
  // Reads go to the member whatever its state: the copy reads this way.
  const readPreference = "&readPreference=secondaryPreferred";
  const root = connect("root", readPreference);
  const app = connect("app", readPreference);
  const api = connectAsApi("app");
  // The one change that could keep the API's reads working under a way that
  // leaves no primary: the same connection, allowed to read from a member
  // that is not primary.
  const apiRelaxed = connectAsApi("app", readPreference);
  try {
    await root.connect();
    await app.connect();
    // The API is already connected, and has used its connection, when the
    // freeze starts.
    await api.connect();
    await api.db(DATABASE).collection("items").findOne({});
    await apiRelaxed.connect();
    await apiRelaxed.db(DATABASE).collection("items").findOne({});
    return await observeWayWith(way, root, app, api, apiRelaxed);
  } finally {
    await Promise.all([
      root.close(true).catch(() => {}),
      app.close(true).catch(() => {}),
      api.close(true).catch(() => {}),
      apiRelaxed.close(true).catch(() => {}),
    ]);
  }
}

/** One probe on the API's kind of connection, with the time it took. */
async function timedProbe(run) {
  const started = Date.now();
  const result = await probe(run, API_PROBE_MS);
  return describeTimedOutcome(result, Date.now() - started, API_PROBE_MS);
}

async function observeWayWith(way, root, app, api, apiRelaxed) {
  const items = app.db(DATABASE).collection("items");
  const write = (client) => () =>
    client
      .db(DATABASE)
      .collection("items")
      .insertOne({ way }, { maxTimeMS: PROBE_MS - 500 });

  // A transaction that is open, with one write in it, when the way goes on.
  const session = app.startSession();
  session.startTransaction();
  await items.insertOne({ way, inTransaction: true }, { session });

  // Putting the way on can itself wait for the open transaction. If it does,
  // the transaction is aborted so the drill can go on, and that is recorded.
  const applying = APPLY[way](root).then(
    () => ({ ok: true }),
    (error) => ({
      ok: false,
      codeName: error?.codeName ?? error?.name ?? null,
    }),
  );
  const applyStarted = Date.now();
  let waitedOnTransaction = false;
  let onAfterAbortMs = null;
  let applied = await Promise.race([
    applying,
    sleep(PROBE_MS).then(() => null),
  ]);
  if (applied === null) {
    waitedOnTransaction = true;
    await session.abortTransaction().catch(() => {});
    const aborted = Date.now();
    applied = await applying;
    onAfterAbortMs = Date.now() - aborted;
  }
  const applyMs = Date.now() - applyStarted;
  if (!applied.ok) {
    throw Object.assign(new Error(`could not put the way on: ${way}`), {
      codeName: `apply ${way}: ${applied.codeName}`,
    });
  }
  if (process.env.DRILL_TRACE)
    process.stderr.write(`[trace] ${way} on after ${applyMs} ms\n`);
  // A step-down drops connections; give the driver a moment to see the state.
  if (way === "stepDown") await sleep(500);

  const appWrite = describeOutcome(await probe(write(app)));
  const read = describeOutcome(
    await probe(() => items.findOne({}, { maxTimeMS: PROBE_MS - 500 })),
  );
  const fullRead = describeOutcome(
    await probe(async () => {
      for (const name of COLLECTIONS) {
        await app
          .db(DATABASE)
          .collection(name)
          .find({}, { maxTimeMS: PROBE_MS - 500 })
          .toArray();
      }
    }),
  );
  // Two separate questions: can the open transaction write again, and can it
  // commit what it already wrote.
  let openTransaction;
  let transactionCommitted = false;
  if (waitedOnTransaction) {
    openTransaction = `the way did not go on in ${(PROBE_MS / 1000).toFixed(0)} s while it was open; it went on ${onAfterAbortMs} ms after the drill aborted it`;
  } else {
    const again = await probe(() =>
      items.insertOne({ way, inTransaction: true, second: true }, { session }),
    );
    const commit = await probe(() => session.commitTransaction());
    transactionCommitted = commit.ok;
    openTransaction = `next write: ${describeOutcome(again)}; commit: ${describeOutcome(commit)}`;
  }
  if (process.env.DRILL_TRACE)
    process.stderr.write(`[trace] ${way} probes done\n`);
  const rootWrite = describeOutcome(await probe(write(root)));

  // The same question on the API's kind of connection. The commands carry no
  // time limit of their own: the API sets none.
  const apiItems = api.db(DATABASE).collection("items");
  const [apiWrite, apiRead, apiRelaxedRead] = await Promise.all([
    timedProbe(() => apiItems.insertOne({ way, asApi: true })),
    timedProbe(() => apiItems.findOne({})),
    timedProbe(() => apiRelaxed.db(DATABASE).collection("items").findOne({})),
  ]);
  if (process.env.DRILL_TRACE)
    process.stderr.write(`[trace] ${way} api probes done\n`);

  const liftStarted = Date.now();
  let lifted = false;
  try {
    await LIFT[way](root);
    if (way === "stepDown") await waitForPrimary(root);
    // The lift is done when the application user can write again.
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if ((await probe(write(app))).ok) {
        lifted = true;
        break;
      }
      await sleep(100);
    }
  } catch {
    lifted = false;
  }
  const liftMs = Date.now() - liftStarted;

  await session.endSession().catch(() => {});
  return {
    appWrite,
    read,
    fullRead,
    openTransaction,
    transactionCommitted,
    rootWrite,
    apiWrite,
    apiRead,
    apiRelaxedRead,
    lifted,
    lift: lifted ? `lifted in ${(liftMs / 1000).toFixed(1)} s` : "NOT lifted",
  };
}

/** Starts the set, observes every way, stops the set. Returns the observations. */
async function runDrill({ report = () => {} } = {}) {
  // Linux builds are picked by distribution: without the release file an
  // Ubuntu 24.04 host is refused.
  const osRelease = existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "";
  const buildPath = buildPathFor({
    platform: process.platform,
    arch: process.arch,
    osRelease,
  });
  if (!buildPath) {
    throw new Error(`no pinned MongoDB ${MONGODB_VERSION} build for this host`);
  }
  const mongodPath = await ensureMongod(buildPath, { report });
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "mongo-readonly-drill-"));
  let server;
  // A kill must not leave mongod running or the folder (keyfile, data files,
  // log) behind.
  const onSignal = () => {
    try {
      server?.child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
    try {
      // mongod may still be writing for a moment after the kill.
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Nothing more can be done from a signal handler.
    }
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  process.once("SIGHUP", onSignal);
  try {
    const started = await startAuthReplicaSet(
      mongodPath,
      dataDir,
      PINNED_MONGOD_SHA256[buildPath],
      (spawned) => {
        server = spawned;
      },
    );
    const observations = {};
    for (const way of WAYS) {
      report(`observing: ${way}`);
      observations[way] = await observeWay(
        way,
        started.connect,
        started.connectAsApi,
      );
    }
    return observations;
  } finally {
    try {
      await stopReplicaSet(server, { report });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      process.off("SIGHUP", onSignal);
    }
  }
}

async function main() {
  const observations = await runDrill({
    report: (line) => process.stderr.write(`[mongo-readonly-drill] ${line}\n`),
  });
  const pick = recommend(observations);
  process.stdout.write(
    [
      `MongoDB ${MONGODB_VERSION}, one member, keyfile, two users (root and an application user).`,
      "",
      renderTable(observations),
      "",
      "The same ways on a connection of the API's kind (`replicaSet=rs0`, the driver's defaults), opened before the way went on:",
      "",
      renderApiTable(observations),
      "",
      pick.way
        ? `Recommended: ${WAY_LABELS[pick.way]}. ${pick.reason} ${apiNote(observations[pick.way])}`.trim()
        : pick.reason,
      "",
    ].join("\n"),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    // The message of a driver error can name a user: print its name only.
    process.stderr.write(
      `[mongo-readonly-drill] failed: ${error?.codeName ?? error?.name ?? "Error"}\n`,
    );
    process.exit(1);
  });
}
