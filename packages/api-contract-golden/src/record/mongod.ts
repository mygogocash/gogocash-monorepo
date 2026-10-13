// A throwaway single-node replica set on loopback, from a mongod 8.0.28
// binary already on this machine (the E2E compose pin). Nothing is
// downloaded: point GOLDEN_MONGOD_BINARY at the binary, or keep the one
// mongodb-memory-server caches in ~/.cache/mongodb-binaries.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { MongoClient } from "mongodb";

import { freeLoopbackPort, sleep, stopChild } from "./process.ts";

const MONGOD_VERSION = "8.0.28";

export interface LocalMongod {
  /** A URI for the API: the replica set, the given database. */
  readonly uri: string;
  stop(): Promise<void>;
}

/** The mongod binary: GOLDEN_MONGOD_BINARY, else mongodb-memory-server's cache name for this machine. */
export function mongodBinary(env: NodeJS.ProcessEnv = process.env): string {
  if (env.GOLDEN_MONGOD_BINARY) return env.GOLDEN_MONGOD_BINARY;
  const platform = process.platform === "darwin" ? "darwin" : process.platform;
  return join(homedir(), ".cache/mongodb-binaries", `mongod-${process.arch}-${platform}-${MONGOD_VERSION}`);
}

export async function startLocalMongod(dbName: string, children: ChildProcess[]): Promise<LocalMongod> {
  const binary = mongodBinary();
  if (!existsSync(binary)) throw new Error(`golden: no mongod at ${binary}; set GOLDEN_MONGOD_BINARY to a mongod ${MONGOD_VERSION}`);
  const version = execFileSync(binary, ["--version"], { encoding: "utf8" });
  if (!version.includes(`db version v${MONGOD_VERSION}`)) throw new Error(`golden: ${binary} is not mongod ${MONGOD_VERSION}`);
  const dbpath = mkdtempSync(join(tmpdir(), "golden-mongod-"));
  const port = await freeLoopbackPort();
  const mongod = spawn(
    binary,
    ["--port", String(port), "--bind_ip", "127.0.0.1", "--replSet", "golden", "--dbpath", dbpath, "--quiet", "--nounixsocket", "--setParameter", "diagnosticDataCollectionEnabled=false"],
    { stdio: "ignore" },
  );
  children.push(mongod);
  let client: MongoClient | undefined;
  for (let attempt = 0; attempt < 150 && client === undefined; attempt++) {
    try {
      client = await MongoClient.connect(`mongodb://127.0.0.1:${port}/?directConnection=true`, { serverSelectionTimeoutMS: 1_000 });
    } catch {
      await sleep(200);
    }
  }
  if (client === undefined) throw new Error("golden: mongod did not accept a connection");
  try {
    await client.db("admin").command({ replSetInitiate: { _id: "golden", members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
    let primary = false;
    for (let attempt = 0; attempt < 150 && !primary; attempt++) {
      primary = (await client.db("admin").command({ hello: 1 })).isWritablePrimary === true;
      if (!primary) await sleep(200);
    }
    if (!primary) throw new Error("golden: mongod never became primary");
  } finally {
    await client.close();
  }
  return {
    uri: `mongodb://127.0.0.1:${port}/${dbName}?replicaSet=golden`,
    async stop() {
      await stopChild(mongod);
      rmSync(dbpath, { recursive: true, force: true });
    },
  };
}
