import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { Decimal128, MongoClient, ObjectId } from "mongodb";
import ts from "typescript";

import {
  MONGODB_VERSION,
  PINNED_MONGOD_SHA256,
  buildPathFor,
  ensureMongod,
  startReplicaSet,
  stopReplicaSet,
} from "../mongo-test-replset.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const SCRIPT_PATH = path.join(HERE, "signature-reservation-census.mjs");
const DB = "sig_census_test";
const SECRET_MEMO = "ZZ-CANARY-PAYOUT-SECRET";
const CANARY_ADDRESS = "0x1234567890abcdef1234567890abcdef12345678";
const NOW = new Date("2026-11-15T12:00:00.000Z");
const minutesAgo = (mins) => new Date(NOW.getTime() - mins * 60_000);

function runCli(argv, envExtra = {}) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...argv], {
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...envExtra,
    },
    encoding: "utf8",
  });
}

test("refuses invalid URIs, mongodb+srv, missing DB, and mismatched --confirm-target without echoing secrets", async () => {
  const mod = await import("./signature-reservation-census.mjs");

  const uriWithCreds =
    "mongodb://census_user:super_secret_pw_123@127.0.0.1:27017/gogocash_prod";
  assert.throws(
    () =>
      mod.requireConfirmedTarget(
        "mongodb+srv://census_user:super_secret_pw_123@cluster.example.net/gogocash_prod",
        "cluster.example.net/gogocash_prod",
      ),
    (err) => {
      assert.equal(err instanceof mod.UsageError, true);
      assert.equal(err.message.includes("super_secret_pw_123"), false);
      return true;
    },
  );
  assert.throws(
    () =>
      mod.requireConfirmedTarget(
        "mongodb://census_user:super_secret_pw_123@127.0.0.1:27017/",
        "127.0.0.1/gogocash_prod",
      ),
    (err) => {
      assert.equal(err instanceof mod.UsageError, true);
      assert.equal(err.message.includes("super_secret_pw_123"), false);
      return true;
    },
  );
  assert.throws(
    () => mod.requireConfirmedTarget(uriWithCreds, "127.0.0.1/wrong_db"),
    (err) => {
      assert.equal(err instanceof mod.UsageError, true);
      assert.equal(err.message.includes("super_secret_pw_123"), false);
      assert.equal(err.message.includes("gogocash_prod"), false);
      return true;
    },
  );
  assert.equal(
    mod.requireConfirmedTarget(uriWithCreds, "127.0.0.1/gogocash_prod")
      .database,
    "gogocash_prod",
  );

  // CLI subprocess also fails closed without leaking credentials.
  const badRes = runCli(["--confirm-target=127.0.0.1/wrong_db"], {
    MONGO_URI: uriWithCreds,
  });
  assert.equal(badRes.status, 2);
  assert.equal(badRes.stderr.includes("super_secret_pw_123"), false);
  assert.equal(badRes.stderr.includes("census_user"), false);

  // parseArgs and main validation checks
  assert.deepEqual(
    mod.parseArgs([
      "--dry-run",
      "--confirm-target=127.0.0.1/d",
      "--max-time-ms=5000",
    ]),
    { dryRun: true, maxTimeMs: 5000, confirm: "127.0.0.1/d" },
  );
  assert.throws(() => mod.parseArgs([uriWithCreds]), mod.UsageError);
  await assert.rejects(
    mod.main(["--confirm-target=x/y"], { MONGO_URI: uriWithCreds }, () => {}),
    mod.UsageError,
  );
});

test("source audit passes node --check, exposes only aggregate/countDocuments with maxTimeMS, and contains zero writes", async () => {
  const syntax = spawnSync(process.execPath, ["--check", SCRIPT_PATH], {
    encoding: "utf8",
  });
  assert.equal(syntax.status, 0, syntax.stderr);

  const source = readFileSync(SCRIPT_PATH, "utf8");
  const forbiddenWrites = new Set([
    "insert",
    "insertOne",
    "insertMany",
    "update",
    "updateOne",
    "updateMany",
    "delete",
    "deleteOne",
    "deleteMany",
    "bulkWrite",
    "findOneAndUpdate",
    "findOneAndDelete",
    "findOneAndReplace",
    "replaceOne",
    "createIndex",
    "drop",
    "dropIndex",
    "dropDatabase",
    "renameCollection",
  ]);

  const sf = ts.createSourceFile(
    SCRIPT_PATH,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const foundWriteCalls = [];
  let collectionCallsOutsideWrapper = 0;
  let insideReadOnlyDb = false;

  function visit(node) {
    const isReadOnlyFn =
      (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
      node.name?.text === "readOnlyDb";
    const wasInside = insideReadOnlyDb;
    if (isReadOnlyFn) insideReadOnlyDb = true;

    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text;
      if (forbiddenWrites.has(name)) {
        foundWriteCalls.push(name);
      }
      if (name === "collection" && !insideReadOnlyDb) {
        collectionCallsOutsideWrapper += 1;
      }
    }
    ts.forEachChild(node, visit);
    insideReadOnlyDb = wasInside;
  }
  visit(sf);

  assert.deepEqual(foundWriteCalls, []);
  assert.equal(collectionCallsOutsideWrapper, 0);

  // readOnlyDb exposes ONLY aggregate and countDocuments.
  const mod = await import("./signature-reservation-census.mjs");
  const seenOpts = [];
  const fakeRawDb = {
    collection() {
      return {
        aggregate(_pipeline, opts) {
          seenOpts.push(opts);
          return {
            async toArray() {
              return [];
            },
          };
        },
        async countDocuments(_filter, opts) {
          seenOpts.push(opts);
          return 0;
        },
      };
    },
  };
  const ro = mod.readOnlyDb(fakeRawDb, 4321);
  assert.deepEqual(Object.keys(ro).sort(), ["aggregate", "countDocuments"]);
  await ro.aggregate([]);
  await ro.countDocuments({});
  assert.deepEqual(seenOpts, [{ maxTimeMS: 4321 }, { maxTimeMS: 4321 }]);
});

const buildPath = buildPathFor({
  platform: process.platform,
  arch: process.arch,
  osRelease: existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "",
});
const cacheRoot = path.resolve(
  process.env.MONGO_TEST_CACHE_DIR || path.join(REPO_ROOT, ".cache", "mongodb"),
);
const haveMongod =
  Boolean(buildPath) && existsSync(path.join(cacheRoot, MONGODB_VERSION));
const skip = haveMongod
  ? false
  : "no cached mongod: set MONGO_TEST_CACHE_DIR or cache MongoDB 8.3.7";

let tmp;
let server;
let client;
let mongoUri;

before(async () => {
  if (skip) return;
  tmp = mkdtempSync(path.join(os.tmpdir(), "sig-res-census-"));
  const mongodPath = await ensureMongod(buildPath, {
    cacheRoot,
    report: () => {},
  });
  server = await startReplicaSet(mongodPath, tmp, {
    mongodPin: PINNED_MONGOD_SHA256[buildPath],
  });
  mongoUri = `mongodb://127.0.0.1:${server.port}/${DB}?replicaSet=rs0`;
  client = new MongoClient(mongoUri, { readPreference: "secondaryPreferred" });
  await client.connect();
});

after(async () => {
  if (client) await client.close().catch(() => {});
  if (server) await stopReplicaSet(server, { report: () => {} });
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test(
  "counts every signature reservation bucket, openCount, oldestOpenAgeMinutes, newestReservationCreatedAt, and everUsed without ID/address leaks",
  { skip, timeout: 60_000 },
  async () => {
    const mod = await import("./signature-reservation-census.mjs");
    const db = client.db(DB);
    await db.collection("withdraws").deleteMany({});

    await db.collection("withdraws").insertMany([
      {
        _id: new ObjectId(),
        user_id: new ObjectId(),
        method: "on_chain_signature",
        status: "pending",
        authorization_state: "issued",
        chain: "base",
        address: CANARY_ADDRESS,
        amount_total: Decimal128.fromString("10.25"),
        memo: SECRET_MEMO,
        createdAt: minutesAgo(90),
      },
      {
        _id: new ObjectId(),
        user_id: new ObjectId(),
        method: "on_chain_signature",
        status: "pending",
        authorization_state: "expired_unverified",
        chain: "base",
        address: CANARY_ADDRESS,
        amount_total: Decimal128.fromString("5.50"),
        memo: SECRET_MEMO,
        createdAt: minutesAgo(180), // Oldest open reservation
      },
      {
        _id: new ObjectId(),
        user_id: new ObjectId(),
        method: "on_chain_signature",
        status: "pending",
        authorization_state: "executed_unclaimed",
        chain: "arbitrum",
        address: CANARY_ADDRESS,
        amount_total: Decimal128.fromString("20.00"),
        memo: SECRET_MEMO,
        createdAt: minutesAgo(120),
      },
      {
        _id: new ObjectId(),
        user_id: new ObjectId(),
        method: "on_chain_signature",
        status: "approved",
        authorization_state: "submitted",
        chain: "base",
        address: CANARY_ADDRESS,
        amount_total: Decimal128.fromString("50.00"),
        memo: SECRET_MEMO,
        createdAt: NOW, // Newest reservation overall, settled
      },
      {
        _id: new ObjectId(),
        user_id: new ObjectId(),
        method: "on_chain_signature",
        status: "rejected",
        authorization_state: "released",
        chain: "base",
        address: CANARY_ADDRESS,
        amount_total: Decimal128.fromString("7.75"),
        memo: SECRET_MEMO,
        createdAt: minutesAgo(300),
      },
      // Non-signature row must be excluded from signature reservation census.
      {
        _id: new ObjectId(),
        user_id: new ObjectId(),
        method: "bank_transfer",
        status: "pending",
        amount_total: Decimal128.fromString("999.00"),
        memo: SECRET_MEMO,
        createdAt: minutesAgo(600),
      },
    ]);

    const ro = mod.readOnlyDb(db, 10_000);
    const report = await mod.runSignatureReservationCensus(ro, {
      database: DB,
      maxTimeMs: 10_000,
      now: NOW,
    });

    assert.equal(report.json.totalReservations, 5);
    assert.equal(report.json.openCount, 3);
    assert.equal(report.json.oldestOpenAgeMinutes, 180);
    assert.equal(report.json.newestReservationCreatedAt, "2026-11-15");
    assert.equal(report.json.everUsed, true);
    assert.deepEqual(report.json.buckets, [
      {
        status: "approved",
        authorization_state: "submitted",
        chain: "base",
        count: 1,
        amount_total: "50",
      },
      {
        status: "pending",
        authorization_state: "executed_unclaimed",
        chain: "arbitrum",
        count: 1,
        amount_total: "20",
      },
      {
        status: "pending",
        authorization_state: "expired_unverified",
        chain: "base",
        count: 1,
        amount_total: "5.5",
      },
      {
        status: "pending",
        authorization_state: "issued",
        chain: "base",
        count: 1,
        amount_total: "10.25",
      },
      {
        status: "rejected",
        authorization_state: "released",
        chain: "base",
        count: 1,
        amount_total: "7.75",
      },
    ]);

    // Subprocess CLI execution with --confirm-target
    const cli = runCli([`--confirm-target=127.0.0.1:${server.port}/${DB}`], {
      MONGO_URI: mongoUri,
    });
    assert.equal(cli.status, 0, cli.stderr);
    const out = cli.stdout;
    assert.equal(out.includes(SECRET_MEMO), false);
    assert.equal(out.includes("999"), false, "bank_transfer must be excluded");
    assert.equal(/[0-9a-f]{24}/i.test(out), false, "must not leak 24-hex ids");
    assert.equal(
      /0x[0-9a-f]{4,}/i.test(out),
      false,
      "must not leak 0x addresses",
    );
    const parsedJson = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(out)[1]);
    assert.equal(parsedJson.totalReservations, 5);
    assert.equal(parsedJson.openCount, 3);
    assert.equal(parsedJson.everUsed, true);
  },
);

test(
  "reports openCount=0, everUsed=false, null age/date when no signature reservations exist, and --dry-run runs zero DB queries",
  { skip, timeout: 60_000 },
  async () => {
    const mod = await import("./signature-reservation-census.mjs");
    const db = client.db(DB);
    await db.collection("withdraws").deleteMany({});
    await db.collection("withdraws").insertOne({
      _id: new ObjectId(),
      user_id: new ObjectId(),
      method: "bank_transfer",
      status: "pending",
      amount_total: Decimal128.fromString("125.00"),
      createdAt: NOW,
    });

    const report = await mod.runSignatureReservationCensus(
      mod.readOnlyDb(db, 10_000),
      { database: DB, maxTimeMs: 10_000, now: NOW },
    );
    assert.equal(report.json.totalReservations, 0);
    assert.equal(report.json.openCount, 0);
    assert.equal(report.json.oldestOpenAgeMinutes, null);
    assert.equal(report.json.newestReservationCreatedAt, null);
    assert.equal(report.json.everUsed, false);
    assert.deepEqual(report.json.buckets, []);

    const dry = runCli(
      [`--confirm-target=127.0.0.1:${server.port}/${DB}`, "--dry-run"],
      { MONGO_URI: mongoUri },
    );
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Dry run/i);
    assert.equal(dry.stdout.includes("```json"), false);
  },
);
