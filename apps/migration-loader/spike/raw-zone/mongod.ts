// The raw-zone spike's local MongoDB (#3019): one loopback mongod started as
// a fresh single-node replica set, and the database tools run against it.
//
// mongod gets a fresh dbpath under the run's temporary directory, a random
// loopback port, the TTL monitor off (a restored archive's TTL indexes would
// otherwise delete documents the recorded day never deleted; the day's own
// TTL deletes arrive in its oplog) and a 1 s periodic no-op, so the change
// stream's postBatchResumeToken moves past the last group on an idle set.
//
// Value safety. mongod's log stays in its dbpath and is removed with it. The
// tools' output is discarded unread: mongorestore and mongodump can quote a
// document in an error. A failure is reported by exit code only.

import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { MongoClient, type Document } from "mongodb";

export class SpikeStepError extends Error {
  /** A value-free code, for example `seed-restore-failed`. */
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "SpikeStepError";
    this.code = code;
  }
}

export interface LocalMongod {
  /** A directConnection URI, with `database` in its path when given. */
  uri(database?: string): string;
  readonly client: MongoClient;
  stop(): Promise<void>;
}

export interface MongodOptions {
  readonly binary: string;
  /** An empty directory this run owns: the dbpath and the log go under it. */
  readonly dir: string;
  readonly wiredTigerCacheGB?: number;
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

async function stopChild(child: ChildProcess): Promise<void> {
  // No pid: the binary was never started, so there is no exit to wait for.
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
  await exited;
  clearTimeout(timer);
}

/**
 * Awaitable hello: the server answers when its topology changes, so this
 * waits for the election without a client-side sleep.
 */
async function awaitWritablePrimary(client: MongoClient): Promise<void> {
  const admin = client.db("admin");
  const deadline = Date.now() + 120_000;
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
  throw new SpikeStepError("mongod-no-primary");
}

/** Starts mongod as a fresh rs0 member on a loopback port and waits for a writable primary. */
export async function startMongod(options: MongodOptions): Promise<LocalMongod> {
  const dbpath = join(options.dir, "db");
  mkdirSync(dbpath, { recursive: true, mode: 0o700 });
  const port = await freePort();
  const host = `127.0.0.1:${port}`;
  const child = spawn(
    options.binary,
    [
      "--replSet",
      "rs0",
      "--dbpath",
      dbpath,
      "--port",
      String(port),
      "--bind_ip",
      "127.0.0.1",
      "--logpath",
      join(options.dir, "mongod.log"),
      "--setParameter",
      "ttlMonitorEnabled=false",
      "--setParameter",
      "periodicNoopIntervalSecs=1",
      ...(options.wiredTigerCacheGB === undefined ? [] : ["--wiredTigerCacheSizeGB", String(options.wiredTigerCacheGB)]),
    ],
    { stdio: "ignore" },
  );
  // A mongod that cannot be started, or exits before it serves (bad options,
  // a port taken, a dbpath it cannot lock), fails the start at once instead
  // of after the driver's server selection timeout. Handled here so a later
  // exit, including stop()'s own, is never an unhandled rejection.
  const died = new Promise<never>((_, reject) => {
    child.once("error", () => reject(new SpikeStepError("mongod-not-started")));
    child.once("exit", () => reject(new SpikeStepError("mongod-exited")));
  });
  died.catch(() => undefined);
  // A crashed run must not leave the server behind.
  const killOnExit = () => child.kill("SIGKILL");
  process.once("exit", killOnExit);

  const uri = (database?: string) => `mongodb://${host}/${database ?? ""}?directConnection=true`;
  const client = new MongoClient(uri(), { serverSelectionTimeoutMS: 60_000, appName: "raw-zone-spike" });
  const stop = async () => {
    await client.close().catch(() => undefined);
    await stopChild(child);
    process.removeListener("exit", killOnExit);
  };
  try {
    await Promise.race([
      died,
      (async () => {
        await client.connect();
        await client.db("admin").command({ replSetInitiate: { _id: "rs0", members: [{ _id: 0, host }] } });
        await awaitWritablePrimary(client);
      })(),
    ]);
  } catch (error) {
    await stop();
    if (error instanceof SpikeStepError) throw error;
    throw new SpikeStepError("mongod-unreachable");
  }
  return { uri, client, stop };
}

/**
 * Runs a database tool to its end with its output discarded, and returns its
 * exit code (null when a signal ended it). A tool that cannot be started is
 * a SpikeStepError coded `missingCode`.
 */
export function runTool(binary: string, args: readonly string[], missingCode: string): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...args], { stdio: "ignore" });
    child.once("error", () => reject(new SpikeStepError(missingCode)));
    child.once("close", (code) => resolve(code));
  });
}

/**
 * The number of BSON documents in a file of concatenated documents (a
 * mongodump .bson file), read from their length prefixes only. A file that
 * does not split into whole documents is a SpikeStepError.
 */
export function countBsonDocuments(path: string): number {
  const size = statSync(path).size;
  const fd = openSync(path, "r");
  const prefix = Buffer.alloc(4);
  let offset = 0;
  let count = 0;
  try {
    while (offset < size) {
      if (readSync(fd, prefix, 0, 4, offset) !== 4) throw new SpikeStepError("oplog-not-bson");
      const length = prefix.readInt32LE(0);
      if (length < 5 || offset + length > size) throw new SpikeStepError("oplog-not-bson");
      offset += length;
      count += 1;
    }
  } finally {
    closeSync(fd);
  }
  return count;
}
