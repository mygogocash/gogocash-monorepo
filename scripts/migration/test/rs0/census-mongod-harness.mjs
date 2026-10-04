/**
 * The census mongod tier's harness (#3029): a throwaway mongod 8.0.28 that a
 * synthetic archive is restored into, and the committed mongosh script
 * (scripts/migration/mongod-checks/checks.mongosh.js) run against it.
 *
 * TWO BACKENDS, one suite.
 *   - CENSUS_MONGOD_BIN=<mongod 8.0.28>: a local binary. The harness starts a
 *     standalone mongod on a free loopback port with the TTL monitor off (as
 *     the census workflow does), restores the archive through the driver
 *     (collections and options, the raw documents, then the metadata's
 *     index specs, as mongorestore does) and runs the script file unchanged
 *     with runMongoshScript over a synchronous driver bridge, since a
 *     developer machine need not have mongosh, mongorestore or a Docker
 *     engine. With CENSUS_MONGORESTORE_BIN=<mongorestore> as well, the
 *     archive goes through that real mongorestore instead of the driver.
 *   - CENSUS_MONGO_CONTAINER=<name> with CENSUS_MONGO_URI (the container's
 *     loopback-published port) and CENSUS_MONGOSH_SCRIPT (the script's path
 *     inside the container): the pinned image in
 *     .depot/workflows/census-mongod-rs0.yml. The archive goes through the
 *     image's real mongorestore and the script through its real mongosh, so
 *     that tier proves the shell side the local tier models.
 * Either way the driver (CENSUS_MONGO_URI, or the local port) prepares each
 * case and makes the negative controls' changes.
 *
 * Without either the suite skips; with CENSUS_REQUIRE_MONGO=1 a run with
 * neither fails, so a run that must prove the checks cannot pass by skipping:
 *   CENSUS_MONGOD_BIN=<path to mongod 8.0.28> CENSUS_REQUIRE_MONGO=1 npm run test:census-rs0
 *
 * Synthetic data only. mongod's, mongorestore's and mongosh's own output is
 * never forwarded: failures report an exit code or a server error code.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { constants, rmSync } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads";

import { BSON, MongoClient } from "mongodb";

import {
  archiveSource,
  parseNamespaceMetadata,
  readArchive,
} from "../../../../packages/data-model/src/archive/index.ts";

const MONGOD_BIN = process.env.CENSUS_MONGOD_BIN;
const MONGORESTORE_BIN = process.env.CENSUS_MONGORESTORE_BIN;
const CONTAINER = process.env.CENSUS_MONGO_CONTAINER;
const REQUIRED = process.env.CENSUS_REQUIRE_MONGO === "1";

const LOOPBACK = "127.0.0.1";
const APP_NAME = "census-mongod-rs0";
const BOOT_TIMEOUT_MS = 90_000;
const STOP_TIMEOUT_MS = 20_000;
const COMMAND_TIMEOUT_MS = 300_000;
const INSERT_BATCH = 500;

/**
 * Registers `body` as a census mongod test: skipped with no backend, unless
 * CENSUS_REQUIRE_MONGO=1, in which case a missing backend fails the run.
 */
export function censusMongodTest(name, body) {
  if (MONGOD_BIN || CONTAINER) {
    test(name, { timeout: 900_000 }, body);
  } else if (REQUIRED) {
    test(name, () => {
      assert.fail("CENSUS_REQUIRE_MONGO=1 but neither CENSUS_MONGOD_BIN nor CENSUS_MONGO_CONTAINER is set.");
    });
  } else {
    test(name, { skip: "neither CENSUS_MONGOD_BIN nor CENSUS_MONGO_CONTAINER is set" }, () => {});
  }
}

// ---------------------------------------------------------------------------
// The script, in this process

/**
 * Runs the mongosh script `source` in this process: `runCommand(dbName,
 * command)` answers db.getSiblingDB(dbName).runCommand(command) synchronously,
 * as mongosh's implicit await does, and throws `{ code }` for a failed
 * command; `env` is process.env as the script sees it. Returns what the
 * script printed, one line per print().
 */
export function runMongoshScript(source, { runCommand, env = {} }) {
  const lines = [];
  const db = Object.freeze({
    getSiblingDB: (name) => Object.freeze({ runCommand: (command) => runCommand(name, command) }),
  });
  const print = (...args) => {
    lines.push(args.map(String).join(" "));
  };
  new Function("db", "print", "EJSON", "process", source)(db, print, BSON.EJSON, Object.freeze({ env: { ...env } }));
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

// The bridge: a worker owns a driver client; the caller posts a command and
// blocks on an Atomics flag until the worker has posted the reply as BSON.
const WORKER_SOURCE = `
const { workerData } = require("node:worker_threads");
const { BSON, MongoClient } = require(workerData.driver);
const flag = new Int32Array(workerData.flag);
const client = new MongoClient(workerData.uri, { directConnection: true, serverSelectionTimeoutMS: 10000, appName: workerData.appName });
const done = (message) => {
  workerData.port.postMessage(message);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
};
workerData.port.on("message", async ({ db, command }) => {
  try {
    const reply = await client.db(db).command(BSON.deserialize(command), { promoteLongs: false });
    done({ bytes: BSON.serialize(reply) });
  } catch (error) {
    done({ code: typeof error?.code === "number" ? error.code : 0 });
  }
});
workerData.port.once("close", () => client.close(true).catch(() => {}));
`;

/** A synchronous runCommand over the driver, for runMongoshScript. */
function syncBridge(uri) {
  const flag = new SharedArrayBuffer(4);
  const flagView = new Int32Array(flag);
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { driver: createRequire(import.meta.url).resolve("mongodb"), uri, flag, port: port2, appName: APP_NAME },
    transferList: [port2],
  });
  worker.unref();
  const failed = (code) => Object.assign(new Error(`command failed with code ${code}`), { code });
  return {
    runCommand(dbName, command) {
      Atomics.store(flagView, 0, 0);
      port1.postMessage({ db: dbName, command: BSON.serialize(command) });
      if (Atomics.wait(flagView, 0, 0, COMMAND_TIMEOUT_MS) === "timed-out") throw failed(0);
      const message = receiveMessageOnPort(port1)?.message;
      if (message === undefined) throw failed(0);
      if (message.bytes === undefined) throw failed(message.code);
      // mongosh leaves an Int64 a Long; so does this, the stricter case.
      const reply = BSON.deserialize(message.bytes, { promoteLongs: false });
      if (reply.ok !== 1) throw failed(typeof reply.code === "number" ? reply.code : 0);
      return reply;
    },
    async close() {
      port1.close();
      await worker.terminate();
    },
  };
}

// ---------------------------------------------------------------------------
// Restore through the driver

async function* chunks(bytes) {
  yield bytes;
}

/**
 * Restores a mongodump archive into `client` the way mongorestore does for a
 * collection: create it with its options, insert the raw documents (decoded
 * with promoteValues: false, so every type round-trips), then build the
 * metadata's indexes. Views and the oplog are not restored.
 */
export async function restoreWithDriver(client, archive) {
  const namespaces = new Map();
  for await (const event of readArchive(archiveSource(chunks(archive)))) {
    if (event.kind === "prelude") {
      for (const entry of event.prelude.namespaces) {
        if (entry.type !== "collection") continue;
        const metadata = entry.metadata === "" ? {} : parseNamespaceMetadata(entry.metadata);
        namespaces.set(`${entry.db}.${entry.collection}`, {
          db: entry.db,
          collection: entry.collection,
          options: metadata.options ?? {},
          indexes: (metadata.indexes ?? []).filter((spec) => spec.name !== "_id_"),
          documents: [],
        });
      }
    } else if (event.kind === "document") {
      const target = namespaces.get(`${event.db}.${event.collection}`);
      if (target !== undefined) target.documents.push(BSON.deserialize(event.bytes, { promoteValues: false }));
    }
  }
  for (const { db, collection, options, indexes, documents } of namespaces.values()) {
    const database = client.db(db);
    await database.createCollection(collection, options);
    for (let i = 0; i < documents.length; i += INSERT_BATCH) {
      await database.collection(collection).insertMany(documents.slice(i, i + INSERT_BATCH), { ordered: true });
    }
    if (indexes.length > 0) await database.command({ createIndexes: collection, indexes });
  }
}

/**
 * Restores a gzipped archive with a local mongorestore, as the pinned image's
 * runs in the workflow. Its log can quote values, so only the exit is
 * reported, and a restore still running at COMMAND_TIMEOUT_MS is stopped.
 */
async function restoreWithMongorestore(mongorestoreBin, uri, archive) {
  const child = spawn(mongorestoreBin, [`--uri=${uri}`, "--gzip", "--archive", "--stopOnError", "--quiet"], {
    stdio: ["pipe", "ignore", "ignore"],
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, COMMAND_TIMEOUT_MS);
  const exit = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve(code ?? signal));
    child.once("error", () => resolve("a spawn error"));
  });
  // A mongorestore that stops early closes its stdin; the exit reports it.
  child.stdin.on("error", () => {});
  child.stdin.end(archive);
  const status = await exit;
  clearTimeout(timer);
  if (timedOut) throw new Error(`mongorestore did not finish within ${COMMAND_TIMEOUT_MS / 1000} s`);
  if (status !== 0) throw new Error(`mongorestore exited ${status}`);
}

// ---------------------------------------------------------------------------
// The backends

/** A free TCP port on the loopback interface, released before mongod binds it. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, LOOPBACK, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function connect(uri) {
  const client = new MongoClient(uri, { directConnection: true, serverSelectionTimeoutMS: 10_000, appName: APP_NAME });
  await client.connect();
  return client;
}

/** The local binary: a standalone mongod in a temporary directory. */
async function startBinary(mongodBin) {
  try {
    await access(mongodBin, constants.X_OK);
  } catch {
    throw new Error("CENSUS_MONGOD_BIN does not name an executable mongod binary");
  }
  const dir = await mkdtemp(join(tmpdir(), "census-mongod-"));
  let child;
  let exited;
  let spawnFailed = false;
  const running = () => child !== undefined && !spawnFailed && child.exitCode === null && child.signalCode === null;
  const cleanupNow = () => {
    if (running()) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  };
  process.on("exit", cleanupNow);

  const port = await freePort();
  const uri = `mongodb://${LOOPBACK}:${port}/`;
  child = spawn(
    mongodBin,
    [
      "--bind_ip",
      LOOPBACK,
      "--port",
      String(port),
      "--dbpath",
      dir,
      "--logpath",
      join(dir, "mongod.log"),
      "--setParameter",
      "ttlMonitorEnabled=false",
    ],
    { stdio: "ignore" },
  );
  exited = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", () => {
      spawnFailed = true;
      resolve();
    });
  });

  const stopMongod = async () => {
    process.off("exit", cleanupNow);
    if (running()) {
      child.kill("SIGTERM");
      const escalate = setTimeout(() => {
        if (running()) child.kill("SIGKILL");
      }, STOP_TIMEOUT_MS);
      await exited;
      clearTimeout(escalate);
    }
    await rm(dir, { recursive: true, force: true });
  };

  try {
    const deadline = Date.now() + BOOT_TIMEOUT_MS;
    for (;;) {
      if (!running()) throw new Error(`mongod stopped before it was ready (exit ${child.exitCode ?? child.signalCode ?? "spawn error"})`);
      if (Date.now() > deadline) throw new Error("mongod did not become ready in time");
      const probe = new MongoClient(uri, { directConnection: true, serverSelectionTimeoutMS: 1_000, appName: APP_NAME });
      try {
        await probe.db("admin").command({ ping: 1 });
        break;
      } catch {
        await sleep(250);
      } finally {
        await probe.close(true).catch(() => {});
      }
    }
    const client = await connect(uri);
    const bridge = syncBridge(uri);
    return {
      kind: "binary",
      client,
      restore: (archive) =>
        MONGORESTORE_BIN ? restoreWithMongorestore(MONGORESTORE_BIN, uri, archive) : restoreWithDriver(client, archive),
      runChecks: (source, plan) =>
        runMongoshScript(source, { runCommand: bridge.runCommand, env: { CENSUS_MONGOD_PLAN: plan } }),
      async stop() {
        await bridge.close().catch(() => {});
        await client.close(true).catch(() => {});
        await stopMongod();
      },
    };
  } catch (error) {
    await stopMongod();
    throw error;
  }
}

/** Runs `args` in the container; the output is returned, never printed. */
function dockerExec(args, { input, env } = {}) {
  const result = spawnSync("docker", ["exec", ...args], {
    input,
    env: { ...process.env, ...env },
    encoding: input === undefined ? "utf8" : undefined,
    maxBuffer: 256 * 1024 * 1024,
    timeout: COMMAND_TIMEOUT_MS,
  });
  return {
    status: result.status,
    timedOut: result.error?.code === "ETIMEDOUT",
    stdout: typeof result.stdout === "string" ? result.stdout : String(result.stdout ?? ""),
  };
}

/** The pinned image the workflow started: its own mongorestore and mongosh. */
async function startContainer(container) {
  const uri = process.env.CENSUS_MONGO_URI;
  const script = process.env.CENSUS_MONGOSH_SCRIPT;
  if (!uri || !script) throw new Error("CENSUS_MONGO_CONTAINER needs CENSUS_MONGO_URI and CENSUS_MONGOSH_SCRIPT");
  const client = await connect(uri);
  return {
    kind: "container",
    client,
    restore(archive) {
      const { status, timedOut } = dockerExec(
        ["-i", container, "mongorestore", "--gzip", "--archive", "--stopOnError", "--quiet"],
        { input: archive },
      );
      // Its log can quote values, so only the exit code is reported.
      if (timedOut) throw new Error(`mongorestore did not finish within ${COMMAND_TIMEOUT_MS / 1000} s`);
      if (status !== 0) throw new Error(`mongorestore exited ${status}`);
    },
    // The container runs the committed file through its own mount; `source`
    // is the same file, read here only by the binary backend.
    runChecks(_source, plan) {
      const { status, timedOut, stdout } = dockerExec(
        ["--env", "CENSUS_MONGOD_PLAN", container, "mongosh", "--quiet", "--file", script],
        { env: { CENSUS_MONGOD_PLAN: plan } },
      );
      if (timedOut) throw new Error(`mongosh did not finish within ${COMMAND_TIMEOUT_MS / 1000} s`);
      if (status !== 0) throw new Error(`mongosh exited ${status}`);
      return stdout;
    },
    async stop() {
      await client.close(true).catch(() => {});
    },
  };
}

/** The configured backend (see the header). */
export function startCensusMongod() {
  return MONGOD_BIN ? startBinary(MONGOD_BIN) : startContainer(CONTAINER);
}
