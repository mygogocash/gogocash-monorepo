// The stray sink on PGlite, plus the start refusals. The pg tier
// (test/pg/stray-forward.pg.test.ts) is what the conformance registry counts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import type { MongoClient } from "mongodb";

import { parseConfig, type BridgeConfig } from "../src/config.ts";
import { connectPorts, type ConnectParts } from "../src/connect.ts";
import { EXIT, main } from "../src/main.ts";
import { OwnershipConfigError, OwnershipNotReady } from "../src/reverse/stray/forward-sink.ts";
import type { SqlClient } from "../src/sql/client.ts";
import type { WriterLock } from "../src/state/writer-lock.ts";
import { prepareDatabase } from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { strayForwardSuite, STRAY_KEY } from "./support/stray-forward-suite.ts";

strayForwardSuite(async () => {
  const db = new PGlite();
  return { sql: pgliteSqlClient(db), close: () => db.close() };
}, "pglite");

const ENV = {
  SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:27017/gogocash?replicaSet=rs0",
  SYNC_BRIDGE_PG_URL: "postgresql://127.0.0.1:5432/gogocash?sslmode=verify-full",
};
const RUN: BridgeConfig = parseConfig(["run"], ENV);

function fakeParts(sql: SqlClient & { end(): Promise<void> }, calls: string[]): ConnectParts {
  const mongo = {
    connect: async () => calls.push("connect"),
    close: async () => calls.push("mongo.close"),
    db: () => {
      calls.push("db");
      return {};
    },
  } as unknown as MongoClient;
  const lock: WriterLock = {
    acquire: async () => 1n,
    held: false,
    confirm: async () => undefined,
    close: async () => {
      calls.push("lock.close");
    },
  };
  return {
    registry: () => {
      calls.push("registry");
      return { resolve: () => "raw-only", dispose: (_ns, doc) => doc };
    },
    targets: () => {
      calls.push("targets");
      return { mongo, sql, lock };
    },
    now: () => new Date("2026-10-06T00:00:00.000Z"),
  };
}

test("main refuses a missing HMAC key with USAGE and missing ownership tables with not-initialised", async () => {
  const stderr: string[] = [];
  const deps = {
    env: ENV,
    stdout: { write: () => undefined },
    stderr: { write: (line: string) => void stderr.push(line) },
    readFile: async () => "",
    now: () => new Date("2026-10-06T00:00:00.000Z"),
    connect: async () => {
      throw new OwnershipConfigError("the stray HMAC key is missing or shorter than 32 bytes");
    },
  };
  assert.equal(await main(["run"], deps), EXIT.USAGE);
  assert.match(stderr.join("\n"), /USAGE: the stray HMAC key is missing or shorter than 32 bytes/);
  stderr.length = 0;
  assert.equal(
    await main(["run"], {
      ...deps,
      connect: async () => {
        throw new OwnershipNotReady();
      },
    }),
    EXIT.NOT_INITIALISED,
  );
  assert.match(stderr.join("\n"), /not initialised: ownership tables are missing/);
});

test("ownership configured with a short HMAC key refuses USAGE before any client exists", async () => {
  const calls: string[] = [];
  const sql = {
    query: async () => {
      throw new Error("query");
    },
    transaction: async () => {
      throw new Error("transaction");
    },
    end: async () => undefined,
  } as SqlClient & { end(): Promise<void> };
  await assert.rejects(
    connectPorts(RUN, {
      ...fakeParts(sql, calls),
      ownership: { mirrors: [], paths: {}, key: new Uint8Array(31) },
    }),
    (error: unknown) => error instanceof OwnershipConfigError && error.code === "USAGE",
  );
  assert.deepEqual(calls, [], "a refused key connects nothing");
});

test("run with ownership configured and the tables missing refuses not-initialised and runs no DDL", async () => {
  const calls: string[] = [];
  const db = new PGlite();
  const base = pgliteSqlClient(db);
  const texts: string[] = [];
  const sql: SqlClient & { end(): Promise<void> } = {
    query: (text, params) => {
      texts.push(text);
      return base.query(text, params);
    },
    transaction: (fn) => base.transaction(fn),
    end: () => db.close(),
  };
  await prepareDatabase(base);
  texts.length = 0;
  await assert.rejects(
    connectPorts(RUN, {
      ...fakeParts(sql, calls),
      ownership: { mirrors: [], paths: {}, key: STRAY_KEY },
    }),
    (error: unknown) => error instanceof OwnershipNotReady && error.code === "NOT_INITIALISED",
  );
  assert.ok(texts.every((text) => /^\s*SELECT\b/i.test(text)), "run reads the catalog and creates nothing");
  assert.ok(calls.includes("mongo.close"));
});
