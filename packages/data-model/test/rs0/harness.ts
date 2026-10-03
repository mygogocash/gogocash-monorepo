/**
 * Harness for the archive reader's rs0 tier (#3046): one disposable
 * single-node replica set per run, and mongodump archives taken from it.
 * Targets, in this order:
 *
 * 1. DATA_MODEL_TEST_MONGOD names a mongod binary (8.0.28 locally:
 *    ~/.cache/mongodb-binaries/mongod-arm64-darwin-8.0.28). The harness
 *    starts it on loopback, on a free port, with a temporary dbpath, initiates
 *    rs0 through the driver and waits for a writable primary. On close it
 *    sends SIGTERM (SIGKILL after 20 s) and removes the directory; a crashed
 *    run kills it on exit. mongodump comes from DATA_MODEL_TEST_MONGODUMP.
 * 2. DATA_MODEL_TEST_MONGO_URI names a loopback replica set with one host.
 *    With DATA_MODEL_TEST_MONGO_INITIATE=1 a set that reports
 *    NotYetInitialized is initiated first. mongodump runs inside the container
 *    named by DATA_MODEL_TEST_MONGODUMP_CONTAINER (`docker exec`), or is the
 *    binary named by DATA_MODEL_TEST_MONGODUMP.
 * 3. Otherwise, when the Docker daemon answers, the compose project
 *    gogocash-archive-rs0 (docker-compose.yml beside this file): the digest-
 *    pinned mongo:8.0.28 on tmpfs, published on a random loopback port, with
 *    mongodump from the same image. It is removed with its volumes on close.
 * 4. With none of these, openRs0 resolves null and the cases skip.
 *    DATA_MODEL_REQUIRE_RS0=1 turns every skip into a failure, including a
 *    dump case without mongodump.
 *
 * The driver always connects directly (directConnection=true). mongodump runs
 * as an asynchronous child whose stdout is read as a stream, so a test can
 * stop pulling (the pipe's backpressure then holds mongodump) and write to
 * the server meanwhile. Only the first 500 characters of a failed dump's
 * stderr are reported, and mongodump runs with --quiet so they hold the
 * error. DATA_MODEL_RS0_REPORT=<path> collects value-free observations:
 * versions, counts, flags, statuses, error codes and namespace names only.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { MongoClient, MongoServerError, type Document } from "mongodb";

import type { FormatObservations } from "../fixtures/archive-headers.ts";

const env = process.env;
const MONGOD = env.DATA_MODEL_TEST_MONGOD || undefined;
const MONGODUMP = env.DATA_MODEL_TEST_MONGODUMP || undefined;
const URI = env.DATA_MODEL_TEST_MONGO_URI || undefined;
const INITIATE = env.DATA_MODEL_TEST_MONGO_INITIATE === "1";
const DUMP_CONTAINER = env.DATA_MODEL_TEST_MONGODUMP_CONTAINER || undefined;
const REPORT = env.DATA_MODEL_RS0_REPORT || undefined;

/** DATA_MODEL_REQUIRE_RS0=1: a missing target or mongodump fails the run. */
export const REQUIRED = env.DATA_MODEL_REQUIRE_RS0 === "1";
export const NO_TARGET =
  "no rs0 target: set DATA_MODEL_TEST_MONGOD or DATA_MODEL_TEST_MONGO_URI, or start Docker";
export const NO_MONGODUMP = "no mongodump";

const COMPOSE_FILE = fileURLToPath(
  new URL("./docker-compose.yml", import.meta.url),
);
const COMPOSE = ["compose", "-p", "gogocash-archive-rs0", "-f", COMPOSE_FILE];
const SERVICE = "mongo-rs0";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** NotYetInitialized. */
const NOT_YET_INITIALIZED = 94;
const STDERR_LIMIT = 500;

export interface DumpOptions {
  /** --gzip; default true, as the production producer runs. */
  readonly gzip?: boolean;
  /** --oplog; default true, as the production producer runs. */
  readonly oplog?: boolean;
}

export interface Dump {
  /** mongodump's stdout. Unread bytes hold the process through the pipe. */
  readonly stdout: AsyncIterable<Uint8Array>;
  /** Resolves on exit code 0 once stdout has been read to its end. */
  readonly done: Promise<void>;
}

export interface Rs0Target {
  readonly kind: "local-mongod" | "uri" | "compose";
  readonly client: MongoClient;
  /** Whether dump() can run here; the dump cases skip (or fail) otherwise. */
  readonly canDump: boolean;
  serverVersion(): Promise<string>;
  /** mongodump's own version, from `mongodump --version`. */
  toolVersion(): Promise<string>;
  /** A whole-server `mongodump --archive` to stdout. */
  dump(options?: DumpOptions): Dump;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Observations

export interface Observations {
  target: Rs0Target["kind"];
  server_version: string;
  tool_version: string;
  gzip_whole_stream: boolean;
  oplog_namespace: FormatObservations["oplog_namespace"];
  empty_collection_eof: FormatObservations["empty_collection_eof"];
  /**
   * The reader's ArchiveError code for the quiesced gzip dump of case (b),
   * or null when it read the dump whole.
   */
  reader_error: string | null;
  idle_oplog_entries: number;
  no_oplog_flag_entries: number;
  real_layout: { partial_txn_in_o: boolean; top_level_partial_txn: boolean };
  multi_entry_txn: {
    entries: number;
    partial_txn_entries: number;
    commit_in_window: boolean;
  };
  large_txn: {
    entries: number;
    partial_txn_entries: number;
    max_entry_bytes: number;
    commit_in_window: boolean;
  };
  writes_during_dump: { writes: number; in_window: number };
}

const observed: Partial<Observations> = {};

/**
 * Records one value-free observation and, when DATA_MODEL_RS0_REPORT is set,
 * rewrites the report with every observation so far. A case that did not run
 * records nothing, so its key is absent.
 */
export function recordObservation<K extends keyof Observations>(
  key: K,
  value: Observations[K],
): void {
  observed[key] = value;
  if (REPORT === undefined) return;
  writeFileSync(
    REPORT,
    `${JSON.stringify({ schema: "archive-rs0-observations/v1", ...observed }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

// ---------------------------------------------------------------------------
// Processes

interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a short command to completion; stderr is cut to its first 500 chars. */
function run(
  command: string,
  args: readonly string[],
  timeoutMs = 60_000,
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      stdout += text;
    });
    child.stderr.on("data", (text: string) => {
      if (stderr.length < STDERR_LIMIT)
        stderr = (stderr + text).slice(0, STDERR_LIMIT);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    let settled = false;
    const settle = (result: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    child.once("error", (error: NodeJS.ErrnoException) =>
      settle({
        code: null,
        stdout: "",
        stderr: `spawn ${error.code ?? "failed"}`,
      }),
    );
    child.once("close", (code) => settle({ code, stdout, stderr }));
  });
}

async function runOk(
  label: string,
  command: string,
  args: readonly string[],
  timeoutMs?: number,
): Promise<string> {
  const result = await run(command, args, timeoutMs);
  if (result.code !== 0)
    throw new Error(`${label} exited with ${result.code}: ${result.stderr}`);
  return result.stdout;
}

/** `mongodump --version` prints "mongodump version: 100.x.y" first. */
function parseToolVersion(output: string): string {
  const match = /^mongodump version:\s*(\S+)/m.exec(output);
  if (match === null) throw new Error("mongodump --version printed no version");
  return match[1]!;
}

const dumps = new Set<ChildProcess>();

function startDump(command: string, args: readonly string[]): Dump {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  dumps.add(child);
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text: string) => {
    if (stderr.length < STDERR_LIMIT)
      stderr = (stderr + text).slice(0, STDERR_LIMIT);
  });
  const done = new Promise<void>((resolve, reject) => {
    let settled = false;
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      dumps.delete(child);
      reject(new Error(`mongodump did not start: ${error.code ?? "failed"}`));
    });
    // "close" waits for stdout to end, so it follows the reader's last pull.
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      dumps.delete(child);
      if (code === 0) resolve();
      else
        reject(new Error(`mongodump exited with ${code ?? signal}: ${stderr}`));
    });
  });
  // The caller awaits `done`; a case that fails first must not leave an
  // unhandled rejection behind.
  done.catch(() => undefined);
  return { stdout: child.stdout, done };
}

function dumpArgs(options: DumpOptions | undefined, uri: string): string[] {
  return [
    "--archive",
    "--quiet",
    ...(options?.gzip === false ? [] : ["--gzip"]),
    ...(options?.oplog === false ? [] : ["--oplog"]),
    `--uri=${uri}`,
  ];
}

/** Kills any mongodump a failed case left blocked on its pipe. */
function killDumps(): void {
  for (const child of dumps) child.kill("SIGKILL");
  dumps.clear();
}

// ---------------------------------------------------------------------------
// Replica set

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === "object")
          resolve(address.port);
        else reject(new Error("no free port"));
      });
    });
  });
}

/**
 * Waits for a writable primary, initiating rs0 first when asked. The member
 * is 127.0.0.1 at the port the server itself listens on, which is what a
 * mongod accepts as itself both on the host and inside a container.
 */
async function ensurePrimary(
  client: MongoClient,
  initiate: boolean,
): Promise<number> {
  const admin = client.db("admin");
  const options = await admin.command({ getCmdLineOpts: 1 });
  const port = Number(options.parsed?.net?.port ?? 27017);
  try {
    await admin.command({ replSetGetStatus: 1 });
  } catch (error) {
    if (
      !(error instanceof MongoServerError) ||
      error.code !== NOT_YET_INITIALIZED ||
      !initiate
    )
      throw error;
    await admin.command({
      replSetInitiate: {
        _id: "rs0",
        members: [{ _id: 0, host: `127.0.0.1:${port}` }],
      },
    });
  }
  // Awaitable hello answers when the topology changes, so this waits for the
  // election without a client-side sleep.
  const deadline = Date.now() + 60_000;
  let topologyVersion: Document | undefined;
  while (Date.now() < deadline) {
    // promoteLongs off: topologyVersion.counter must go back as an int64.
    const hello = await admin.command(
      topologyVersion
        ? { hello: 1, topologyVersion, maxAwaitTimeMS: 1000 }
        : { hello: 1 },
      { promoteLongs: false },
    );
    if (hello.isWritablePrimary === true) return port;
    topologyVersion = hello.topologyVersion as Document | undefined;
  }
  throw new Error("the replica set did not elect a primary within 60 s");
}

/** The single loopback host of `uri` as host:port, or an error naming the variable only. */
function loopbackHost(uri: string): string {
  const hosts = new MongoClient(uri).options.hosts;
  const only = hosts[0];
  if (
    hosts.length !== 1 ||
    only === undefined ||
    only.socketPath !== undefined ||
    !LOOPBACK.has(only.host ?? "")
  )
    throw new Error(
      "DATA_MODEL_TEST_MONGO_URI must name exactly one loopback host",
    );
  return only.toString();
}

async function connect(
  uri: string,
  initiate: boolean,
): Promise<{ client: MongoClient; selfPort: number }> {
  const client = new MongoClient(uri, {
    directConnection: true,
    serverSelectionTimeoutMS: 30_000,
  });
  try {
    await client.connect();
    const selfPort = await ensurePrimary(client, initiate);
    return { client, selfPort };
  } catch (error) {
    await client.close();
    throw error;
  }
}

async function serverVersionOf(client: MongoClient): Promise<string> {
  const info = await client.db("admin").command({ buildInfo: 1 });
  return String(info.version);
}

interface DumpSource {
  readonly toolVersion: () => Promise<string>;
  readonly dump: (options?: DumpOptions) => Dump;
}

/** mongodump as a host binary against `uri`. */
function binaryDump(binary: string, uri: string): DumpSource {
  return {
    toolVersion: async () =>
      parseToolVersion(
        await runOk("mongodump --version", binary, ["--version"]),
      ),
    dump: (options) => startDump(binary, dumpArgs(options, uri)),
  };
}

/** mongodump inside a container, against the server's own loopback port. */
function containerDump(
  prefix: readonly string[],
  selfPort: number,
): DumpSource {
  const uri = `mongodb://127.0.0.1:${selfPort}/?directConnection=true`;
  return {
    toolVersion: async () =>
      parseToolVersion(
        await runOk("mongodump --version", "docker", [
          ...prefix,
          "mongodump",
          "--version",
        ]),
      ),
    dump: (options) =>
      startDump("docker", [...prefix, "mongodump", ...dumpArgs(options, uri)]),
  };
}

function target(
  kind: Rs0Target["kind"],
  client: MongoClient,
  source: DumpSource | null,
  release: () => Promise<void>,
): Rs0Target {
  let closed = false;
  return {
    kind,
    client,
    canDump: source !== null,
    serverVersion: () => serverVersionOf(client),
    toolVersion: () =>
      source === null
        ? Promise.reject(new Error(NO_MONGODUMP))
        : source.toolVersion(),
    dump: (options) => {
      if (source === null) throw new Error(NO_MONGODUMP);
      return source.dump(options);
    },
    async close() {
      if (closed) return;
      closed = true;
      killDumps();
      try {
        await client.close();
      } finally {
        await release();
      }
    },
  };
}

/** Records the target and versions; a configured mongodump must answer. */
async function opened(rs: Rs0Target): Promise<Rs0Target> {
  try {
    recordObservation("target", rs.kind);
    recordObservation("server_version", await rs.serverVersion());
    if (rs.canDump) recordObservation("tool_version", await rs.toolVersion());
    return rs;
  } catch (error) {
    await rs.close();
    throw error;
  }
}

async function openLocalMongod(binary: string): Promise<Rs0Target> {
  const dir = mkdtempSync(join(tmpdir(), "data-model-rs0-"));
  const port = await freePort();
  const child = spawn(
    binary,
    [
      "--replSet",
      "rs0",
      "--bind_ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--dbpath",
      dir,
      "--oplogSize",
      "256",
      // 0.25 GB rolls a 24 MiB transaction back ("transaction rolled back
      // because of cache overflow"): mongod refuses a transaction whose dirty
      // bytes exceed a share of the cache. 1 GB fits the 33 MiB of case (f).
      // The cache is memory only and grows on demand; no disk is reserved.
      "--wiredTigerCacheSizeGB",
      "1",
      "--logpath",
      join(dir, "mongod.log"),
    ],
    { stdio: "ignore" },
  );
  let stopped = false;
  // A crashed run must not leave the server or its files behind.
  const onExit = () => {
    if (stopped) return;
    child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  };
  process.once("exit", onExit);
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.removeListener("exit", onExit);
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) =>
        child.once("exit", () => resolve()),
      );
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
      await exited;
      clearTimeout(timer);
    }
    rmSync(dir, { recursive: true, force: true });
  };

  const uri = `mongodb://127.0.0.1:${port}/?directConnection=true`;
  let client: MongoClient;
  try {
    ({ client } = await connect(uri, true));
  } catch (error) {
    await stop();
    throw error;
  }
  const source = MONGODUMP === undefined ? null : binaryDump(MONGODUMP, uri);
  return opened(target("local-mongod", client, source, stop));
}

async function openUri(uri: string): Promise<Rs0Target> {
  const host = loopbackHost(uri);
  const { client, selfPort } = await connect(uri, INITIATE);
  let source: DumpSource | null = null;
  if (DUMP_CONTAINER !== undefined)
    source = containerDump(["exec", DUMP_CONTAINER], selfPort);
  else if (MONGODUMP !== undefined)
    source = binaryDump(MONGODUMP, `mongodb://${host}/?directConnection=true`);
  return opened(target("uri", client, source, async () => undefined));
}

async function dockerUp(): Promise<boolean> {
  return (await run("docker", ["info"], 15_000)).code === 0;
}

async function openCompose(): Promise<Rs0Target> {
  let up = true;
  const down = async () => {
    if (!up) return;
    up = false;
    process.removeListener("exit", onExit);
    await run(
      "docker",
      [...COMPOSE, "down", "-v", "--remove-orphans"],
      120_000,
    );
  };
  // The only synchronous spawn here: an exiting process cannot await.
  const onExit = () => {
    if (up)
      spawnSync("docker", [...COMPOSE, "down", "-v", "--remove-orphans"], {
        stdio: "ignore",
        timeout: 60_000,
      });
  };
  process.once("exit", onExit);
  try {
    await runOk(
      "docker compose up",
      "docker",
      [...COMPOSE, "up", "-d", "--wait"],
      150_000,
    );
    const published = (
      await runOk("docker compose port", "docker", [
        ...COMPOSE,
        "port",
        SERVICE,
        "27017",
      ])
    ).trim();
    const match = /^(127\.0\.0\.1):(\d+)$/m.exec(published);
    if (match === null)
      throw new Error("the compose service is not published on 127.0.0.1");
    const { client, selfPort } = await connect(
      `mongodb://127.0.0.1:${match[2]}/?directConnection=true`,
      true,
    );
    const source = containerDump([...COMPOSE, "exec", "-T", SERVICE], selfPort);
    return await opened(target("compose", client, source, down));
  } catch (error) {
    await down();
    throw error;
  }
}

/**
 * The run's replica set, or null when none is configured and Docker is down.
 * Callers decide whether null skips or, under DATA_MODEL_REQUIRE_RS0, fails.
 */
export async function openRs0(): Promise<Rs0Target | null> {
  if (MONGOD !== undefined) return openLocalMongod(MONGOD);
  if (URI !== undefined) return openUri(URI);
  if (await dockerUp()) return openCompose();
  return null;
}
