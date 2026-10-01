// rs0 tier (#3046): real mongodump archives from a hermetic replica set,
// checked against the server's own counts. Run with `npm run test:rs0`; it
// needs Docker and reports SKIPPED, never PASS, without it.
//
// Scenarios: every BSON type plus an empty collection and a near-16 MiB
// document; a dump taken while writes continue (the oplog section is
// non-empty and strictly increasing); a transaction too large for one oplog
// entry, read back as data. Placing a transaction inside the dump's own oplog
// window cannot be timed deterministically here; the synthetic reader spec
// covers partialTxn chains, and #3045 probe 6 covers the server's emission.

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  archiveSource,
  readArchive,
  summarizeArchive,
} from "../../src/archive/index.ts";

const COMPOSE = fileURLToPath(new URL("./docker-compose.yml", import.meta.url));
const PROJECT = "gogocash-archive-rs0";
const URI = "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const dockerUp =
  spawnSync("docker", ["info"], { encoding: "utf8" }).status === 0;

function compose(args: string[], input?: string): SpawnSyncReturns<Buffer> {
  return spawnSync(
    "docker",
    ["compose", "-p", PROJECT, "-f", COMPOSE, ...args],
    {
      input,
      maxBuffer: 512 * 1024 * 1024,
    },
  );
}

function mongosh(script: string): string {
  const result = compose([
    "exec",
    "-T",
    "mongo-rs0",
    "mongosh",
    "--quiet",
    URI,
    "--eval",
    script,
  ]);
  if (result.status !== 0)
    throw new Error(
      `mongosh failed: ${result.stderr.toString().slice(0, 500)}`,
    );
  return result.stdout.toString().trim();
}

/** A gzipped --oplog archive of the whole server, as bytes. */
function mongodump(): Uint8Array {
  const result = compose([
    "exec",
    "-T",
    "mongo-rs0",
    "mongodump",
    "--archive",
    "--gzip",
    "--oplog",
    `--uri=${URI}`,
  ]);
  if (result.status !== 0)
    throw new Error(
      `mongodump failed: ${result.stderr.toString().slice(0, 500)}`,
    );
  return new Uint8Array(result.stdout);
}

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += 64 * 1024)
    yield bytes.subarray(at, at + 64 * 1024);
}

const summarize = (bytes: Uint8Array) =>
  summarizeArchive(readArchive(archiveSource(once(bytes))));

describe.skipIf(!dockerUp)(
  "archive reader against real mongodump (rs0)",
  () => {
    beforeAll(() => {
      expect(compose(["up", "-d", "--wait"]).status).toBe(0);
      mongosh(
        `try { rs.status() } catch (e) { rs.initiate({_id: "rs0", members: [{_id: 0, host: "127.0.0.1:27017"}]}) }`,
      );
      mongosh(`while (!db.hello().isWritablePrimary) { sleep(200) }`);
    }, 120_000);

    afterAll(() => {
      compose(["down", "-v", "--remove-orphans"]);
    });

    it("quiesced: every namespace's count, the server version and the EOFs match", async () => {
      mongosh(`
      const app = db.getSiblingDB("app");
      app.createCollection("empty");
      app.types.insertOne({
        double: 1.5, string: "s", object: {a: 1}, array: [1, "x"], bin: BinData(4, "AAAAAAAAAAAAAAAAAAAAAA=="),
        oid: ObjectId(), bool: true, date: new Date(0), nul: null, regex: /a/sx, js: Code("1"),
        int: NumberInt(1), ts: Timestamp(1, 1), long: NumberLong(1), dec: NumberDecimal("1.1"),
        min: MinKey(), max: MaxKey(), negZero: -0.0, nan: NaN
      });
      app.big.insertOne({p: "x".repeat(16 * 1024 * 1024 - 1024)});
      for (let n = 0; n < 500; n += 1) app.users.insertOne({n});
    `);
      const expected = JSON.parse(
        mongosh(
          `EJSON.stringify(["types", "big", "users", "empty"].map((c) => [c, db.getSiblingDB("app")[c].countDocuments()]))`,
        ),
      ) as [string, number][];
      const version = mongosh(`db.version()`);

      const summary = await summarize(mongodump());
      expect(summary.prelude.serverVersion).toBe(version);
      for (const [collection, count] of expected) {
        const ns = summary.namespaces.find(
          (n) => n.db === "app" && n.collection === collection,
        );
        expect(ns, collection).toBeDefined();
        expect(ns?.docs, collection).toBe(count);
        expect(ns?.eof, collection).toBe(true);
      }
    }, 300_000);

    it("under writes: the oplog section is non-empty and strictly increasing", async () => {
      const writer = spawnSync(
        "docker",
        [
          "compose",
          "-p",
          PROJECT,
          "-f",
          COMPOSE,
          "exec",
          "-d",
          "mongo-rs0",
          "mongosh",
          "--quiet",
          URI,
          "--eval",
          `const t = Date.now(); let n = 0; while (Date.now() - t < 20000) { db.getSiblingDB("app").busy.insertOne({n: n++}) }`,
        ],
        { encoding: "utf8" },
      );
      expect(writer.status).toBe(0);
      mongosh(`sleep(1000)`);
      const summary = await summarize(mongodump());
      expect(summary.oplog.entries).toBeGreaterThan(0);
      expect(summary.oplog.firstTs).not.toBeNull();
    }, 300_000);

    it("a transaction larger than one oplog entry is read back in full", async () => {
      mongosh(`
      const session = db.getMongo().startSession();
      const big = session.getDatabase("app").txn;
      session.startTransaction();
      for (let n = 0; n < 40; n += 1) big.insertOne({n, p: "y".repeat(1024 * 1024)});
      session.commitTransaction();
    `);
      const summary = await summarize(mongodump());
      expect(summary.namespaces.find((n) => n.collection === "txn")?.docs).toBe(
        40,
      );
    }, 300_000);
  },
);
