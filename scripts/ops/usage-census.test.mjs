import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { MongoClient, ObjectId } from "mongodb";

import {
  MONGODB_VERSION,
  PINNED_MONGOD_SHA256,
  buildPathFor,
  ensureMongod,
  stageMongod,
  waitForExit,
} from "../mongo-test-replset.mjs";
import {
  UsageError,
  buildCollectionModules,
  censusCollection,
  describeTarget,
  main,
  parseArgs,
  requireConfirmedTarget,
  runCensus,
} from "./usage-census.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, "usage-census.mjs");
const REPO_ROOT = path.resolve(here, "../..");
const DB = "census_test";
const SECRET = "ZZ-SEEDED-SECRET-VALUE";
const NOW = new Date("2026-11-15T12:00:00Z");
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000);

// Needs no database.

test("describeTarget keeps hosts and database, never the user or password", () => {
  const t = describeTarget("mongodb://bob:pw%40x@a:1,b:2/prod?replicaSet=rs0");
  assert.deepEqual(t, { hosts: ["a:1", "b:2"], database: "prod" });
  assert.ok(
    !JSON.stringify(t).includes("bob") && !JSON.stringify(t).includes("pw"),
  );
});

test("a run is refused unless the typed target matches, and the refusal never shows the user or password", () => {
  const uri = "mongodb://bob:hunter2@h1:27017/shop";
  assert.throws(() => requireConfirmedTarget(uri, undefined), UsageError);
  assert.throws(
    () => requireConfirmedTarget(uri, "h1:27017/other"),
    /--confirm-target=h1:27017\/shop/,
  );
  assert.throws(
    () => requireConfirmedTarget("mongodb://h1:27017", "h1:27017/"),
    /names its database/,
  );
  assert.equal(requireConfirmedTarget(uri, "h1:27017/shop").database, "shop");
  try {
    requireConfirmedTarget(uri, "wrong");
  } catch (error) {
    assert.ok(!/bob|hunter2/.test(error.message));
  }
});

test("the script refuses before it connects, and prints no secret", () => {
  const run = (args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        MONGO_URI: "mongodb://bob:hunter2@127.0.0.1:1/shop",
      },
    });
  for (const result of [
    run([]),
    run(["--confirm-target=nope"]),
    run(["--apply"]),
  ]) {
    assert.equal(result.status, 2);
    assert.ok(!/bob|hunter2/.test(result.stdout + result.stderr));
  }
});

test("parseArgs takes only the three flags", () => {
  assert.deepEqual(
    parseArgs(["--dry-run", "--max-time-ms=5", "--confirm-target=a/b"]),
    { dryRun: true, maxTimeMs: 5, confirm: "a/b" },
  );
  assert.throws(() => parseArgs(["--max-time-ms=0"]), UsageError);
  assert.throws(() => parseArgs(["--drop"]), /Unknown argument/);
});

test("the source holds no write method of the driver", () => {
  const source = readFileSync(SCRIPT, "utf8");
  const writes = [
    "insertOne",
    "insertMany",
    "updateOne",
    "updateMany",
    "replaceOne",
    "deleteOne",
    "deleteMany",
    "bulkWrite",
    "drop",
    "dropDatabase",
    "dropCollection",
    "createIndex",
    "createIndexes",
    "dropIndex",
    "dropIndexes",
    "rename",
    "renameCollection",
    "createCollection",
    "findOneAndUpdate",
    "findOneAndReplace",
    "findOneAndDelete",
    "findAndModify",
    "save",
    "remove",
  ];
  for (const method of writes)
    assert.ok(
      !new RegExp(`\\.${method}\\s*\\(`).test(source),
      `${method} is called`,
    );
  assert.ok(!/\$out|\$merge/.test(source), "an aggregate write stage appears");
  assert.ok(
    !/\.(aggregate|command|watch|bulkWrite)\s*\(/.test(source),
    "an open-ended call appears",
  );
  assert.match(source, /readPreference: "secondaryPreferred"/);
});

test("a question that outlives its time limit is reported as a time limit, with no message", async () => {
  const limit = Object.assign(new Error("host db.internal exceeded"), {
    codeName: "MaxTimeMSExpired",
  });
  const seen = [];
  const coll = {
    estimatedDocumentCount: async (o) => (seen.push(o.maxTimeMS), 5),
    indexes: async () => [{ name: "createdAt_1", key: { createdAt: 1 } }],
    countDocuments: async (_q, o) => (
      seen.push(o.maxTimeMS),
      Promise.reject(limit)
    ),
    find: () => ({ toArray: async () => Promise.reject(limit) }),
  };
  const row = await censusCollection(coll, { maxTimeMs: 7, now: NOW });
  assert.equal(row.created90, "not counted (time limit)");
  assert.equal(row.newestCreated, "not counted (time limit)");
  assert.ok(seen.length >= 3 && seen.every((ms) => ms === 7));
  assert.ok(!JSON.stringify(row).includes("db.internal"));
});

test("the module join maps a certain collection and leaves the rest out", () => {
  const map = buildCollectionModules({ repoRoot: REPO_ROOT });
  const names = (c) => (map.get(c) ?? []).map((m) => m.module);
  assert.ok(names("usermycashbacks").length > 0, "default pluralisation");
  assert.ok(
    names("admin_activity_events").length > 0,
    "literal collection option",
  );
  assert.ok(names("flash_sale_campaigns").length > 0, "collection constant");
  assert.equal(map.has("no_such_collection"), false);
});

// Needs a local mongod: skipped unless the repo's pinned binary is cached.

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
  : "no cached mongod: run `npm run test:mongo -w gogocash-api` once, or set MONGO_TEST_CACHE_DIR";

let tmp, child, port, root, readerUri;
const passwords = {
  root: randomBytes(12).toString("hex"),
  reader: randomBytes(12).toString("hex"),
};

before(async () => {
  if (skip) return;
  tmp = mkdtempSync(path.join(os.tmpdir(), "usage-census-"));
  const binary = await stageMongod(
    await ensureMongod(buildPath, { cacheRoot, report: () => {} }),
    tmp,
    PINNED_MONGOD_SHA256[buildPath],
  );
  port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = s.address();
      s.close(() => resolve(p));
    });
  });
  mkdirSync(path.join(tmp, "db"));
  child = spawn(
    binary,
    [
      "--auth",
      "--bind_ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--dbpath",
      path.join(tmp, "db"),
      "--logpath",
      path.join(tmp, "m.log"),
      "--nounixsocket",
      "--wiredTigerCacheSizeGB",
      "0.25",
    ],
    { stdio: "ignore" },
  );
  const exited = waitForExit(child);
  const open = new MongoClient(
    `mongodb://127.0.0.1:${port}/?directConnection=true`,
    { serverSelectionTimeoutMS: 30_000 },
  );
  await Promise.race([
    open.connect(),
    exited.then(() => Promise.reject(new Error("mongod stopped"))),
  ]);
  await open
    .db("admin")
    .command({ createUser: "root", pwd: passwords.root, roles: ["root"] });
  await open.close();
  root = new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, {
    auth: { username: "root", password: passwords.root },
    authSource: "admin",
  });
  await root.connect();
  await root.db("admin").command({
    createUser: "reader",
    pwd: passwords.reader,
    roles: [{ role: "read", db: DB }],
  });
  const db = root.db(DB);
  const doc = (createdAt, extra = {}) => ({
    createdAt,
    updatedAt: createdAt,
    name: SECRET,
    email: `${SECRET}@example.test`,
    ...extra,
  });
  await db.collection("offers").createIndex({ createdAt: 1 });
  await db.collection("offers").createIndex({ updatedAt: 1 });
  await db
    .collection("offers")
    .insertMany([
      doc(daysAgo(5)),
      doc(daysAgo(20)),
      doc(daysAgo(60)),
      doc(daysAgo(400)),
    ]);
  // No createdAt index: the count must come from the ObjectId in _id.
  await db.collection("conversions").insertMany([
    {
      _id: ObjectId.createFromTime(Math.floor(daysAgo(10).getTime() / 1000)),
      memo: SECRET,
    },
    {
      _id: ObjectId.createFromTime(Math.floor(daysAgo(80).getTime() / 1000)),
      memo: SECRET,
    },
    {
      _id: ObjectId.createFromTime(Math.floor(daysAgo(200).getTime() / 1000)),
      memo: SECRET,
    },
  ]);
  // String ids and no index: nothing may be counted.
  await db.collection("strings").insertMany([
    { _id: "a", memo: SECRET },
    { _id: "b", memo: SECRET },
  ]);
  await db.createCollection("empty");
  readerUri = `mongodb://reader:${passwords.reader}@127.0.0.1:${port}/${DB}?authSource=admin&directConnection=true`;
});

after(async () => {
  await root?.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await waitForExit(child);
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const runScript = (args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, MONGO_URI: readerUri },
  });

test(
  "the read-only user cannot write, so a clean run proves the script wrote nothing",
  { skip },
  async () => {
    const reader = new MongoClient(readerUri);
    await reader.connect();
    await assert.rejects(
      reader.db(DB).collection("offers").insertOne({ x: 1 }),
      { codeName: "Unauthorized" },
    );
    await assert.rejects(reader.db(DB).collection("offers").drop(), {
      codeName: "Unauthorized",
    });
    await reader.close();
  },
);

test(
  "counts are right on a seeded database and nothing from a document is printed",
  { skip },
  async () => {
    const before = await root.db(DB).command({ dbStats: 1 });
    const result = runScript([`--confirm-target=127.0.0.1:${port}/${DB}`]);
    assert.equal(result.status, 0, result.stderr);
    const out = result.stdout;
    for (const secret of [SECRET, "example.test", passwords.reader, "reader:"])
      assert.ok(!out.includes(secret), `output holds ${secret}`);
    assert.ok(!/[0-9a-f]{24}/.test(out), "output holds an id");
    const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(out)[1]);
    const row = (name) => json.collections.find((c) => c.collection === name);
    assert.equal(row("offers").documents, 4);
    assert.equal(row("offers").basis, "createdAt index");
    assert.equal(row("conversions").basis, "ObjectId in _id");
    assert.equal(row("conversions").documents, 3);
    assert.equal(row("strings").created90, "not counted (no index)");
    assert.equal(row("empty").documents, 0);
    assert.equal(row("empty").created90, "empty");
    assert.equal(json.routeCounts.available, false);
    assert.match(out, /\| Collection \| Documents/);
    const after = await root.db(DB).command({ dbStats: 1 });
    assert.equal(after.objects, before.objects);
    assert.equal(after.collections, before.collections);
  },
);

test(
  "windows count only documents inside them, through runCensus with a fixed clock",
  { skip },
  async () => {
    const client = new MongoClient(readerUri, {
      readPreference: "secondaryPreferred",
    });
    await client.connect();
    const text = await runCensus(client, {
      database: DB,
      maxTimeMs: 5000,
      now: NOW,
      dryRun: false,
      modulesByCollection: buildCollectionModules({ repoRoot: REPO_ROOT }),
    });
    await client.close();
    const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]);
    const offers = json.collections.find((c) => c.collection === "offers");
    assert.equal(offers.created30, 2);
    assert.equal(offers.created90, 3);
    assert.equal(offers.newestCreated, "2026-11-10");
    assert.equal(offers.lastWrite, "2026-11-10");
    const conversions = json.collections.find(
      (c) => c.collection === "conversions",
    );
    assert.equal(conversions.created30, 1);
    assert.equal(conversions.created90, 2);
    assert.equal(conversions.newestCreated, "2026-11-05");
    assert.equal(
      offers.modules === "unmapped",
      false,
      "offers joins to module folders",
    );
  },
);

test("--dry-run lists the collections and counts nothing", { skip }, () => {
  const result = runScript([
    `--confirm-target=127.0.0.1:${port}/${DB}`,
    "--dry-run",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /- offers\n/);
  assert.ok(!result.stdout.includes("```json"));
});

test(
  "main refuses a mismatched target before it opens a connection",
  { skip },
  async () => {
    await assert.rejects(
      main(["--confirm-target=x/y"], { MONGO_URI: readerUri }, () => {}),
      UsageError,
    );
  },
);
