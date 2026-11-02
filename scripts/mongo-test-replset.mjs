#!/usr/bin/env node
/**
 * mongo-test-replset: run the apps/api real-MongoDB specs against a throwaway
 * single-node replica set, in one command.
 *
 * WHY. The `*.mongo.integration.spec.ts` specs (transactions, unique-index
 * races, lock conflicts, Mongoose casting) skip unless MONGO_TEST_URI names a
 * replica set, and CI does not set it. Reviewers and authors kept
 * hand-downloading MongoDB 8.3.7 (the restore drill's version) into a
 * scratchpad, checking its hash, starting `mongod --replSet`, initiating it by
 * hand and remembering to stop it (#5199, #5196, #5307). This does those steps
 * the same way every time.
 *
 * WHAT IT DOES.
 *   1. Picks the official build for this host (macOS arm64 or x86_64, Ubuntu
 *      24.04 x86_64 or aarch64), downloaded only from fastdl.mongodb.org.
 *   2. Before extracting anything, checks the archive's SHA-256 against
 *      MongoDB's published `.sha256` file AND against the hash pinned below.
 *      Either mismatch refuses, deletes the download and exits 1.
 *   3. Caches `mongod` under `.cache/mongodb/<version>/<build>/` (gitignored),
 *      or under MONGO_TEST_CACHE_DIR when that is set, so worktrees can share
 *      one copy.
 *   4. Starts a single-node replica set `rs0` on a free 127.0.0.1 port, no
 *      auth (loopback only), with a temporary data folder and a 256 MB
 *      WiredTiger cache, and exports MONGO_TEST_URI.
 *   5. Runs `npm test -- --no-watchman <args>` in apps/api (the canonical
 *      invocation). With no args it runs every `*.mongo.integration.spec.ts`.
 *   6. Always stops mongod and deletes the data folder, on success, on a test
 *      failure, and on Ctrl-C.
 *
 * USAGE (from the repo root):
 *   npm run test:mongo -w gogocash-api
 *   npm run test:mongo -w gogocash-api -- src/admin/member-merge/member-merge-write.mongo.integration.spec.ts
 *
 * No new dependency: Node built-ins, the system `tar`, and the `mongodb`
 * driver that apps/api already depends on (used once, for replSetInitiate).
 * It never touches any database other than the one it starts.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MONGODB_VERSION = "8.3.7";
const DOWNLOAD_ORIGIN = "https://fastdl.mongodb.org/";

/**
 * SHA-256 of each official build, as published next to it on
 * fastdl.mongodb.org and cross-checked against downloads.mongodb.org/full.json
 * on 2 Nov 2026. A changed archive under the same name is refused.
 */
export const PINNED_SHA256 = {
  [`osx/mongodb-macos-arm64-${MONGODB_VERSION}.tgz`]:
    "cb591851b18c9fc72163b656f782264f67a4119881e1204af2d8fec645ee48a4",
  [`osx/mongodb-macos-x86_64-${MONGODB_VERSION}.tgz`]:
    "13a799c6c387fd63077108623b949f387b563aacdeda5650e2df640b1ed8a791",
  [`linux/mongodb-linux-x86_64-ubuntu2404-${MONGODB_VERSION}.tgz`]:
    "7787e0c185a9d916d23364b509c8f59cdc3b9e38f20403faba714ea21f145242",
  [`linux/mongodb-linux-aarch64-ubuntu2404-${MONGODB_VERSION}.tgz`]:
    "3a3d0c81944cb1ef9b2d8b6e5e8c2ca0d66f939b30b66c8ff90839f34f5ef51b",
};

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const API_DIR = path.join(REPO_ROOT, "apps", "api");
const DEFAULT_SPECS = ["mongo\\.integration\\.spec\\.ts$"];
const REPLICA_SET = "rs0";
const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 15_000;

function log(message) {
  console.log(`[mongo-test] ${message}`);
}

function isUbuntu2404(osRelease) {
  const fields = {};
  for (const line of String(osRelease ?? "").split("\n")) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) fields[match[1]] = match[2].replace(/^"|"$/g, "");
  }
  return fields.ID === "ubuntu" && fields.VERSION_ID === "24.04";
}

/** The fastdl path of the build for this host, or null when there is none. */
export function buildPathFor({ platform, arch, osRelease }) {
  const v = MONGODB_VERSION;
  if (platform === "darwin" && arch === "arm64") {
    return `osx/mongodb-macos-arm64-${v}.tgz`;
  }
  if (platform === "darwin" && arch === "x64") {
    return `osx/mongodb-macos-x86_64-${v}.tgz`;
  }
  if (platform === "linux" && isUbuntu2404(osRelease)) {
    if (arch === "x64") return `linux/mongodb-linux-x86_64-ubuntu2404-${v}.tgz`;
    if (arch === "arm64") {
      return `linux/mongodb-linux-aarch64-ubuntu2404-${v}.tgz`;
    }
  }
  return null;
}

/** The hash in a published `.sha256` file ("<hex>  <file name>"), or null. */
export function parsePublishedSha256(text, fileName) {
  const match = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(String(text ?? "").trim());
  if (!match || match[2] !== fileName) return null;
  return match[1].toLowerCase();
}

/** Throws unless the archive's hash equals both the published and the pinned one. */
export function assertArchiveHash({ actual, published, pinned }) {
  if (!published) {
    throw new Error("the published SHA-256 file could not be read");
  }
  if (actual !== published) {
    throw new Error(
      `SHA-256 mismatch: the download is ${actual}, MongoDB publishes ${published}`,
    );
  }
  if (!pinned) {
    throw new Error("no SHA-256 is pinned for this build in the script");
  }
  if (actual !== pinned) {
    throw new Error(
      `SHA-256 mismatch: the download is ${actual}, the script pins ${pinned}`,
    );
  }
}

export async function sha256OfFile(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function fetchStrict(url) {
  // Only fastdl.mongodb.org: a redirect elsewhere is refused, not followed.
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) {
    throw new Error(`GET ${url} answered ${response.status}`);
  }
  return response;
}

/** Downloads, verifies and caches `mongod`; returns its path. */
async function ensureMongod(buildPath) {
  const cacheRoot = path.resolve(
    process.env.MONGO_TEST_CACHE_DIR || path.join(REPO_ROOT, ".cache", "mongodb"),
  );
  const archiveName = path.basename(buildPath);
  const finalDir = path.join(
    cacheRoot,
    MONGODB_VERSION,
    archiveName.replace(/\.tgz$/, ""),
  );
  const mongodPath = path.join(finalDir, "mongod");
  if (existsSync(mongodPath)) {
    log(`using the cached mongod ${MONGODB_VERSION} (${finalDir})`);
    return mongodPath;
  }

  mkdirSync(cacheRoot, { recursive: true });
  const work = mkdtempSync(path.join(cacheRoot, ".download-"));
  try {
    const url = `${DOWNLOAD_ORIGIN}${buildPath}`;
    const archive = path.join(work, archiveName);
    log(`downloading ${url}`);
    const response = await fetchStrict(url);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive));

    const published = parsePublishedSha256(
      await (await fetchStrict(`${url}.sha256`)).text(),
      archiveName,
    );
    const actual = await sha256OfFile(archive);
    assertArchiveHash({ actual, published, pinned: PINNED_SHA256[buildPath] });
    log(`SHA-256 verified (published and pinned): ${actual}`);

    // Extract only after the hash holds, into this run's own empty folder.
    const extracted = path.join(work, "extracted");
    mkdirSync(extracted);
    execFileSync("tar", ["-xzf", archive, "-C", extracted], { stdio: "inherit" });
    const top = readdirSync(extracted).find((name) =>
      existsSync(path.join(extracted, name, "bin", "mongod")),
    );
    if (!top) throw new Error("the archive has no bin/mongod");

    const staged = path.join(work, "staged");
    mkdirSync(staged);
    renameSync(path.join(extracted, top, "bin", "mongod"), path.join(staged, "mongod"));
    writeFileSync(
      path.join(staged, "SOURCE.txt"),
      `${url}\nsha256 ${actual}\nverified ${new Date().toISOString()}\n`,
    );
    mkdirSync(path.dirname(finalDir), { recursive: true });
    try {
      renameSync(staged, finalDir);
    } catch (error) {
      // Another run cached the same build first; use that one.
      if (!existsSync(mongodPath)) throw error;
    }
    log(`cached mongod in ${finalDir}`);
    return mongodPath;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tail(file, lines = 20) {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "(no log)";
  }
}

/** Starts mongod and waits until the replica set has a writable primary. */
async function startReplicaSet(mongodPath, dataDir) {
  const port = await freePort();
  const logFile = path.join(dataDir, "mongod.log");
  const dbPath = path.join(dataDir, "db");
  mkdirSync(dbPath);
  const child = spawn(
    mongodPath,
    [
      "--replSet", REPLICA_SET,
      "--bind_ip", "127.0.0.1",
      "--port", String(port),
      "--dbpath", dbPath,
      "--logpath", logFile,
      "--nounixsocket",
      "--wiredTigerCacheSizeGB", "0.25",
      "--setParameter", "diagnosticDataCollectionEnabled=false",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
  });
  const server = { child, exited, port, logFile };

  const { MongoClient } = createRequire(path.join(API_DIR, "package.json"))(
    "mongodb",
  );
  const client = new MongoClient(
    `mongodb://127.0.0.1:${port}/?directConnection=true`,
    { serverSelectionTimeoutMS: START_TIMEOUT_MS },
  );
  const died = exited.then(({ code, signal, error }) => {
    throw new Error(
      `mongod stopped while starting (${error?.message ?? `code ${code}, signal ${signal}`}). Log tail:\n${tail(logFile)}`,
    );
  });
  const ready = (async () => {
    await client.connect();
    const admin = client.db("admin");
    const build = await admin.command({ buildInfo: 1 });
    await admin.command({
      replSetInitiate: {
        _id: REPLICA_SET,
        members: [{ _id: 0, host: `127.0.0.1:${port}` }],
      },
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      const hello = await admin.command({ hello: 1 });
      if (hello.isWritablePrimary) return build.version;
      if (Date.now() > deadline) {
        throw new Error("the replica set did not elect a primary in time");
      }
      await sleep(200);
    }
  })();
  // Whichever loses the race settles later; neither may become unhandled.
  ready.catch(() => {});
  died.catch(() => {});
  try {
    server.version = await Promise.race([ready, died]);
  } catch (error) {
    await stopReplicaSet(server);
    throw error;
  } finally {
    await client.close().catch(() => {});
  }
  return server;
}

async function stopReplicaSet(server) {
  if (!server) return;
  const { child, exited } = server;
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    const stopped = await Promise.race([exited.then(() => true), sleep(STOP_TIMEOUT_MS).then(() => false)]);
    if (!stopped) {
      child.kill("SIGKILL");
      await exited;
    }
  }
  const { code, signal } = await exited;
  log(`mongod stopped (code ${code}, signal ${signal})`);
}

async function main(argv) {
  const osRelease = existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "";
  const buildPath = buildPathFor({
    platform: process.platform,
    arch: process.arch,
    osRelease,
  });
  if (!buildPath) {
    console.error(
      `[mongo-test] no pinned MongoDB ${MONGODB_VERSION} build for ${process.platform}/${process.arch}. ` +
        "Supported: macOS arm64 and x86_64, Ubuntu 24.04 x86_64 and aarch64. " +
        "Elsewhere, start a replica set yourself and set MONGO_TEST_URI.",
    );
    return 2;
  }

  const mongodPath = await ensureMongod(buildPath);
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "gogocash-mongo-test-"));
  let server;
  let tests;
  let interrupted = null;
  const onSignal = (signal) => {
    interrupted = signal;
    tests?.kill(signal);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, onSignal);
  // Last resort if this process dies before `finally` runs.
  const onExit = () => {
    if (server?.child.exitCode === null) server.child.kill("SIGKILL");
    rmSync(dataDir, { recursive: true, force: true });
  };
  process.on("exit", onExit);

  try {
    server = await startReplicaSet(mongodPath, dataDir);
    const uri = `mongodb://127.0.0.1:${server.port}/?replicaSet=${REPLICA_SET}`;
    log(`MongoDB ${server.version} replica set ${REPLICA_SET} is primary at ${uri}`);
    if (interrupted) return 130;

    const specs = argv.length > 0 ? argv : DEFAULT_SPECS;
    log(`apps/api: npm test -- --no-watchman ${specs.join(" ")}`);
    tests = spawn("npm", ["test", "--", "--no-watchman", ...specs], {
      cwd: API_DIR,
      stdio: "inherit",
      env: { ...process.env, MONGO_TEST_URI: uri },
    });
    const { code, signal } = await new Promise((resolve) => {
      tests.once("exit", (exitCode, exitSignal) =>
        resolve({ code: exitCode, signal: exitSignal }),
      );
    });
    if (interrupted || signal) return 130;
    return code ?? 1;
  } finally {
    await stopReplicaSet(server);
    rmSync(dataDir, { recursive: true, force: true });
    log(`removed the data folder ${dataDir}`);
    process.off("exit", onExit);
    for (const signal of signals) process.off(signal, onSignal);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[mongo-test] ${error?.message ?? error}`);
      process.exit(1);
    },
  );
}
