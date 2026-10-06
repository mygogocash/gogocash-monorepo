/**
 * mongodump --archive --oplog against the suite's loopback rs0 (#3018
 * capture-apply.dump-under-load). Prefer a host binary, then mongodump
 * inside SYNC_BRIDGE_TEST_MONGO_CONTAINER (the conformance e2e container).
 * Stderr is capped and never echoed; the archive is a byte stream only.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Rs0 } from "../rs0/replica-set.ts";

const STDERR_LIMIT = 500;
const dumps = new Set<ChildProcess>();

export const MONGODUMP = process.env.SYNC_BRIDGE_TEST_MONGODUMP || undefined;
export const DUMP_CONTAINER = process.env.SYNC_BRIDGE_TEST_MONGO_CONTAINER || undefined;
const MONGOD = process.env.SYNC_BRIDGE_TEST_MONGOD || undefined;

export interface Dump {
  readonly stdout: AsyncIterable<Uint8Array>;
  readonly done: Promise<void>;
}

/** Why dump() cannot run here, or null. */
export function missingDump(): string | null {
  if (DUMP_CONTAINER !== undefined) return null;
  if (MONGODUMP !== undefined) return null;
  if (MONGOD !== undefined && existsSync(join(dirname(MONGOD), "mongodump"))) return null;
  return "no mongodump (set SYNC_BRIDGE_TEST_MONGODUMP or SYNC_BRIDGE_TEST_MONGO_CONTAINER)";
}

function binary(): string | null {
  if (MONGODUMP !== undefined) return MONGODUMP;
  if (MONGOD !== undefined) {
    const sibling = join(dirname(MONGOD), "mongodump");
    if (existsSync(sibling)) return sibling;
  }
  return null;
}

function dumpArgs(uri: string): string[] {
  return ["--archive", "--quiet", "--gzip", "--oplog", `--uri=${uri}`];
}

function startDump(command: string, args: readonly string[]): Dump {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  dumps.add(child);
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text: string) => {
    if (stderr.length < STDERR_LIMIT) stderr = (stderr + text).slice(0, STDERR_LIMIT);
  });
  const done = new Promise<void>((resolve, reject) => {
    let settled = false;
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      dumps.delete(child);
      reject(new Error(`mongodump did not start: ${error.code ?? "failed"}`));
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      dumps.delete(child);
      if (code === 0) resolve();
      else reject(new Error(`mongodump exited with ${code ?? signal}: ${stderr}`));
    });
  });
  done.catch(() => undefined);
  return { stdout: child.stdout, done };
}

/** The port mongod itself listens on, which a container dump uses on loopback. */
async function selfPort(rs: Rs0): Promise<number> {
  const options = await rs.client.db("admin").command({ getCmdLineOpts: 1 });
  return Number(options.parsed?.net?.port ?? 27017);
}

function hostUri(rs: Rs0): string {
  const first = rs.client.options.hosts[0];
  if (first?.host === undefined || first.port === undefined) throw new Error("the replica set has no loopback host");
  const host = first.host.includes(":") ? `[${first.host}]` : first.host;
  return `mongodb://${host}:${first.port}/?directConnection=true`;
}

/** A whole-instance `mongodump --oplog --gzip --archive` to stdout. */
export async function dumpRs0(rs: Rs0): Promise<Dump> {
  const hostBinary = binary();
  if (hostBinary !== null) return startDump(hostBinary, dumpArgs(hostUri(rs)));
  if (DUMP_CONTAINER === undefined) throw new Error("no mongodump");
  const port = await selfPort(rs);
  // No `-i`: stdin is ignored, and `-i` with a closed stdin can let docker
  // exec buffer the whole archive so mongodump finishes before the hold.
  // Same prefix as packages/data-model/test/rs0/harness.ts containerDump.
  return startDump("docker", [
    "exec",
    DUMP_CONTAINER,
    "mongodump",
    ...dumpArgs(`mongodb://127.0.0.1:${port}/?directConnection=true`),
  ]);
}

/** SIGKILL any dump a failed case left blocked on its pipe. */
export function killDumps(): void {
  for (const child of dumps) child.kill("SIGKILL");
  dumps.clear();
}
