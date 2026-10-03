import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";

import { BSON } from "mongodb";

import { CommandRefusedError, classifyCommand, createCommandGuard, listCollectionsRead, listedDatabase } from "../src/commands.ts";
import { EXIT, createRegistry, main, type Deps } from "../src/main.ts";
import { imagesCoverage, type ImagesCoverageReport } from "../src/steps/images-coverage.ts";
import { imagesOff } from "../src/steps/images-off.ts";
import { imagesOn } from "../src/steps/images-on.ts";
import { listedDatabaseName } from "../src/target.ts";
import type { CheckContext, CommandDocument, DatabaseName, OpsDb } from "../src/types.ts";

// Spelled out here rather than imported from commands.ts, so a widened
// allowlist there cannot quietly widen what these tests accept as a read.
const WRITES = new Set(["collMod", "update", "replSetResizeOplog", "setClusterParameter"]);
const LISTED_REFUSAL = "only the images-coverage listCollections may run on a listed database";
const MULTI_DATABASE_NOTE = "images-on changes only the database in OPS_RUN_MONGO_URI; run it once per database.";

interface FakeCollection {
  name: string;
  type?: string;
  enabled?: boolean;
}

interface Sent {
  database: DatabaseName;
  name: string;
  doc: CommandDocument;
}

interface ClusterOptions {
  /** What listDatabases returns, in server order. Defaults to the system databases plus every key of `databases`. */
  listed?: unknown[];
  /** The listCollections cursor id; anything but 0 means a second batch. */
  cursorId?: unknown;
}

/**
 * A fake server holding several databases. The fake answers only the two
 * commands the check may send, on the databases it may send them to, and it
 * sits behind the real guard, so a command the guard refuses never reaches it.
 */
function clusterMongo(databases: Record<string, FakeCollection[]>, options: ClusterOptions = {}) {
  const sent: Sent[] = [];
  const listed = "listed" in options ? options.listed : ["admin", "config", "local", ...Object.keys(databases)].map((name) => ({ name }));
  const inner: OpsDb = {
    async command(database, doc) {
      const name = Object.keys(doc)[0] ?? "";
      sent.push({ database, name, doc });
      if (name === "listDatabases" && database === "admin") return { ok: 1, databases: listed };
      if (name === "listCollections" && database.startsWith("listed:")) {
        const dbName = database.slice("listed:".length);
        return {
          ok: 1,
          cursor: {
            id: options.cursorId ?? 0,
            ns: `${dbName}.$cmd.listCollections`,
            firstBatch: (databases[dbName] ?? []).map((collection) => ({
              name: collection.name,
              type: collection.type ?? "collection",
              // The server drops the option entirely once it is disabled.
              options: collection.enabled ? { changeStreamPreAndPostImages: { enabled: true } } : {},
              info: { readOnly: false },
            })),
          },
        };
      }
      if (name === "listCollections" && database === "target") {
        return { ok: 1, cursor: { id: 0, ns: "gogocash.$cmd.listCollections", firstBatch: [] } };
      }
      throw new Error(`fake has no handler for ${name} on ${database}`);
    },
  };
  const guard = createCommandGuard(inner);
  return { db: guard.db, guard, sent, writes: () => sent.filter((entry) => WRITES.has(entry.name)) };
}

function ctxFor(db: OpsDb, database = "gogocash"): CheckContext {
  return { db, database, mode: "dry-run", postApply: false };
}

function bytesOf(doc: CommandDocument): Buffer {
  return Buffer.from(BSON.serialize(doc, { ignoreUndefined: false }));
}

/** A database with every kind the check must skip, plus regular collections on and off. */
const MIXED: FakeCollection[] = [
  { name: "users", enabled: false },
  { name: "offers", enabled: true },
  { name: "Brands" },
  { name: "system.views" },
  { name: "system.buckets.metrics" },
  { name: "system.profile" },
  { name: "active_users", type: "view" },
  { name: "metrics", type: "timeseries" },
];

// ---------------------------------------------------------------- plan

test("images-coverage: plan sends listDatabases on admin, then one exact listCollections per non-system database on listed:<name>, and no write", async () => {
  const mongo = clusterMongo(
    { gogocash: MIXED, analytics: [{ name: "events" }], Zeta: [{ name: "audit", enabled: true }] },
    { listed: [{ name: "local" }, { name: "gogocash" }, { name: "admin" }, { name: "analytics" }, { name: "config" }, { name: "Zeta" }] },
  );
  await imagesCoverage.plan(ctxFor(mongo.db));

  assert.deepEqual(
    mongo.sent.map(({ database, name }) => [database, name]),
    [
      ["admin", "listDatabases"],
      // Code-unit order: "Z" sorts before "a".
      ["listed:Zeta", "listCollections"],
      ["listed:analytics", "listCollections"],
      ["listed:gogocash", "listCollections"],
    ],
  );
  assert.equal(
    Buffer.compare(bytesOf(mongo.sent[0]!.doc), bytesOf({ listDatabases: 1, nameOnly: true, authorizedDatabases: false })),
    0,
    "listDatabases lists every database, not only the authorized ones",
  );
  for (const entry of mongo.sent.slice(1)) {
    assert.equal(Buffer.compare(bytesOf(entry.doc), bytesOf(listCollectionsRead())), 0, entry.database);
  }
  assert.deepEqual(mongo.writes(), []);
  assert.deepEqual(mongo.guard.sent, { reads: 4, writes: 0 });
});

test("images-coverage: the report skips views, time-series and system.*, lists names and counts only, sorted by code unit", async () => {
  const mongo = clusterMongo({ gogocash: MIXED, analytics: [{ name: "events" }, { name: "Clicks", enabled: true }] });
  const report = await imagesCoverage.plan(ctxFor(mongo.db));
  assert.deepEqual(report, {
    target: "gogocash",
    target_listed: true,
    databases: [
      { name: "analytics", eligible: 2, enabled: 1, without_images: ["events"] },
      { name: "gogocash", eligible: 3, enabled: 1, without_images: ["Brands", "users"] },
    ],
  } satisfies ImagesCoverageReport);
});

// ---------------------------------------------------------------- evaluate

test("images-coverage: two databases with collections off FAIL, naming each <db>.<coll>, with the per-database images-on note", async () => {
  const mongo = clusterMongo({ gogocash: MIXED, analytics: [{ name: "events" }, { name: "clicks", enabled: true }] });
  const verdict = imagesCoverage.evaluate(await imagesCoverage.plan(ctxFor(mongo.db)));
  assert.deepEqual(verdict, {
    ok: false,
    reasons: [
      "analytics.events does not have changeStreamPreAndPostImages enabled.",
      "gogocash.Brands does not have changeStreamPreAndPostImages enabled.",
      "gogocash.users does not have changeStreamPreAndPostImages enabled.",
    ],
    notes: [MULTI_DATABASE_NOTE],
  });
});

test("images-coverage: every regular collection on in every database PASSes; views, time-series and system.* never fail it", async () => {
  const on = (names: string[]) => names.map((name) => ({ name, enabled: true }));
  const mongo = clusterMongo({
    gogocash: [...on(["users", "offers"]), { name: "active_users", type: "view" }, { name: "metrics", type: "timeseries" }, { name: "system.views" }],
    analytics: on(["events"]),
  });
  const verdict = imagesCoverage.evaluate(await imagesCoverage.plan(ctxFor(mongo.db)));
  assert.deepEqual(verdict, { ok: true, reasons: [], notes: [MULTI_DATABASE_NOTE] });
});

test("images-coverage: a single listed database PASSes without the per-database note", async () => {
  const mongo = clusterMongo({ gogocash: [{ name: "users", enabled: true }] });
  assert.deepEqual(imagesCoverage.evaluate(await imagesCoverage.plan(ctxFor(mongo.db))), { ok: true, reasons: [], notes: [] });
});

test("images-coverage: a target database missing from listDatabases FAILs, even when every listed database is covered", async () => {
  const mongo = clusterMongo({ analytics: [{ name: "events", enabled: true }] });
  const report = await imagesCoverage.plan(ctxFor(mongo.db, "gogocash"));
  assert.equal(report.target_listed, false);
  assert.deepEqual(imagesCoverage.evaluate(report), {
    ok: false,
    reasons: ["target database gogocash is not listed by listDatabases."],
    notes: [],
  });
});

test("images-coverage: counts are the databases checked, the eligible collections and the ones without images", async () => {
  const mongo = clusterMongo({ gogocash: MIXED, analytics: [{ name: "events" }, { name: "clicks", enabled: true }], empty: [] });
  const report = await imagesCoverage.plan(ctxFor(mongo.db));
  assert.deepEqual(imagesCoverage.counts(report), {
    databases_checked: 3,
    collections_eligible: 5,
    collections_without_images: 3,
  });
});

// ---------------------------------------------------------------- halts

test("images-coverage: halts before listing collections when listDatabases is malformed or lists a name the guard refuses", async () => {
  const cases: Array<[string, unknown]> = [
    ["no databases array", undefined],
    ["an entry without a name", [{ name: "gogocash" }, { sizeOnDisk: 1 }]],
    ["an empty name", [{ name: "" }]],
    ["a name with a dot", [{ name: "gogocash" }, { name: "a.b" }]],
    ["a name with a dollar", [{ name: "a$b" }]],
  ];
  for (const [label, listed] of cases) {
    const mongo = clusterMongo({ gogocash: [{ name: "users" }] }, { listed: listed as unknown[] });
    await assert.rejects(imagesCoverage.plan(ctxFor(mongo.db)), Error, label);
    assert.deepEqual(
      mongo.sent.map(({ name }) => name),
      ["listDatabases"],
      `${label}: no listCollections is sent`,
    );
  }
});

test("images-coverage: an unknown collection type halts, naming the listed database, and a second batch halts", async () => {
  const odd = clusterMongo({ analytics: [{ name: "odd", type: "someFutureType" }] });
  await assert.rejects(imagesCoverage.plan(ctxFor(odd.db)), /analytics\.odd has unsupported type "someFutureType"/);
  const open = clusterMongo({ gogocash: [{ name: "users" }] }, { cursorId: 5 });
  await assert.rejects(imagesCoverage.plan(ctxFor(open.db)), /more than one batch/);
  assert.deepEqual([...odd.writes(), ...open.writes()], []);
});

// ---------------------------------------------------------------- images-on and images-off are unchanged

test("images-on and images-off still send the exact listCollectionsRead() on the target, and nothing on a listed database", async () => {
  for (const step of [imagesOn, imagesOff]) {
    const mongo = clusterMongo({});
    assert.deepEqual(await step.plan(ctxFor(mongo.db)), { eligible: 0, enabled: 0, changes: [] });
    assert.deepEqual(
      mongo.sent.map(({ database, name }) => [database, name]),
      [["target", "listCollections"]],
      step.id,
    );
    assert.equal(Buffer.compare(bytesOf(mongo.sent[0]!.doc), bytesOf(listCollectionsRead())), 0, step.id);
  }
});

// ---------------------------------------------------------------- the guard

test("listCollectionsRead() is exactly the full-options, all-collections listCollections", () => {
  assert.deepEqual(listCollectionsRead(), { listCollections: 1, nameOnly: false, authorizedCollections: false });
  assert.deepEqual(Object.keys(listCollectionsRead()), ["listCollections", "nameOnly", "authorizedCollections"]);
});

test("classifyCommand: a listed database allows only the byte-exact listCollectionsRead()", () => {
  assert.deepEqual(classifyCommand("listed:test", listCollectionsRead()), { kind: "read", name: "listCollections", reason: null });
  const refused: Array<[string, CommandDocument]> = [
    ["nameOnly listCollections", { listCollections: 1, nameOnly: true }],
    ["listCollections without authorizedCollections", { listCollections: 1, nameOnly: false }],
    ["listCollections with a filter", { ...listCollectionsRead(), filter: { name: "users" } }],
    ["listCollections with reordered keys", { listCollections: 1, authorizedCollections: false, nameOnly: false }],
    ["find", { find: "users", filter: {}, projection: { _id: 1 } }],
    ["aggregate", { aggregate: "users", pipeline: [{ $match: {} }], cursor: {} }],
    ["collMod", { collMod: "users", changeStreamPreAndPostImages: { enabled: true } }],
    ["listDatabases", { listDatabases: 1, nameOnly: true, authorizedDatabases: false }],
    ["ping", { ping: 1 }],
  ];
  for (const [label, doc] of refused) {
    const verdict = classifyCommand("listed:test", doc);
    assert.equal(verdict.kind, "forbidden", label);
    assert.equal(verdict.reason, LISTED_REFUSAL, label);
  }
});

test("classifyCommand: a listed: prefix on a server database or an invalid name is refused, even for the exact read", () => {
  for (const database of ["listed:admin", "listed:local", "listed:config", "listed:", "listed:a.b", "listed:a$b"]) {
    assert.equal(classifyCommand(database as DatabaseName, listCollectionsRead()).kind, "forbidden", database);
  }
});

test("the guard refuses collMod on a listed database even in the apply phase, and never sends it", async () => {
  const sent: string[] = [];
  const guard = createCommandGuard({
    async command(database, doc) {
      sent.push(`${database} ${Object.keys(doc)[0]}`);
      return { ok: 1 };
    },
  });
  guard.setPhase("apply");
  await assert.rejects(
    guard.db.command("listed:test", { collMod: "users", changeStreamPreAndPostImages: { enabled: true } }),
    (error: unknown) => error instanceof CommandRefusedError && error.reason === LISTED_REFUSAL,
  );
  await assert.rejects(guard.db.command("listed:test", { update: "users", updates: [] }), CommandRefusedError);
  await guard.db.command("listed:test", listCollectionsRead());
  assert.deepEqual(sent, ["listed:test listCollections"]);
  assert.deepEqual(guard.sent, { reads: 1, writes: 0 });
});

test("listedDatabase builds listed:<name> and refuses server, empty, oversized and unsafe names", () => {
  assert.equal(listedDatabase("test"), "listed:test");
  assert.equal(listedDatabase("a".repeat(63)), `listed:${"a".repeat(63)}`);
  for (const name of ["admin", "local", "config", "", "a.b", "a$b", "a/b", "a\\b", "a b", 'a"b', "a\0b", "a".repeat(64), "é".repeat(32)]) {
    assert.throws(() => listedDatabase(name), Error, JSON.stringify(name));
  }
});

test("connectMongo resolves a listed handle only to a name listedDatabase accepts", () => {
  assert.equal(listedDatabaseName("listed:gogocash"), "gogocash");
  for (const handle of ["target", "admin", "local", "config"] as const) {
    assert.equal(listedDatabaseName(handle), null, handle);
  }
  for (const name of ["admin", "local", "config", "", "a.b", "a/b", "a$b", "a b", "a".repeat(64)]) {
    assert.throws(() => listedDatabaseName(`listed:${name}`), Error, JSON.stringify(name));
  }
});

// ---------------------------------------------------------------- through main()

async function runCheck(argv: string[], mongo: ReturnType<typeof clusterMongo>, target = "gogocash") {
  let stdout = "";
  let stderr = "";
  let connects = 0;
  // The guard main() builds sits on the fake's own guard, so both classify every command.
  const deps: Deps = {
    connect: async () => {
      connects += 1;
      return { command: (database, doc) => mongo.db.command(database, doc), close: async () => undefined };
    },
    g4: { newestScheduledPass: async () => null },
    now: () => new Date("2026-10-03T00:00:00.000Z"),
    env: { OPS_RUN_MONGO_URI: `mongodb://127.0.0.1:27017/${target}?replicaSet=rs0` },
    steps: createRegistry([imagesCoverage]),
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    stdin: Readable.from([]),
  };
  const code = await main(argv, deps);
  return { code, stdout, stderr, connects };
}

test("main: images-coverage exits 6 with one reason per namespace, and 0 once every database is covered; never a write", async () => {
  const failing = clusterMongo({ gogocash: [{ name: "users" }], analytics: [{ name: "events", enabled: true }] });
  const failed = await runCheck(["images-coverage", "--environment", "preview"], failing);
  assert.equal(failed.code, EXIT.CHECK_FAILED, failed.stderr);
  assert.match(failed.stdout, /^ops-run images-coverage v1 \(check\)$/m);
  assert.match(failed.stdout, /^counts: \{"collections_eligible":2,"collections_without_images":1,"databases_checked":2\}$/m);
  assert.match(failed.stdout, /^check: FAIL$/m);
  assert.match(failed.stdout, /^check: note: images-on changes only the database in OPS_RUN_MONGO_URI; run it once per database\.$/m);
  assert.match(failed.stdout, /^check: gogocash\.users does not have changeStreamPreAndPostImages enabled\.$/m);
  assert.match(failed.stdout, /^check: read-only; no write command was sent \(3 read commands\)\.$/m);
  assert.deepEqual(failing.writes(), []);

  const passing = clusterMongo({ gogocash: [{ name: "users", enabled: true }] });
  const passed = await runCheck(["images-coverage"], passing);
  assert.equal(passed.code, EXIT.OK, passed.stderr);
  assert.match(passed.stdout, /^check: PASS$/m);
  assert.equal(passed.stderr, "");
});

test("main: --apply and --post-apply on images-coverage exit 2 before connecting", async () => {
  const mongo = clusterMongo({ gogocash: [{ name: "users" }] });
  const applied = await runCheck(["images-coverage", "--apply", "--operator", "kunanon", "--environment", "preview"], mongo);
  assert.equal(applied.code, EXIT.USAGE);
  assert.match(applied.stderr, /Refusing to apply: images-coverage is a read-only check and has no apply/);
  const postApply = await runCheck(["images-coverage", "--post-apply"], mongo);
  assert.equal(postApply.code, EXIT.USAGE);
  assert.equal(applied.connects + postApply.connects, 0);
  assert.deepEqual(mongo.sent, []);
});
