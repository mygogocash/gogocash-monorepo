import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, Double } from "mongodb";

import {
  CommandRefusedError,
  classifyCommand,
  createCommandGuard,
  oplogStorageRead,
  rolesInfoRead,
} from "../src/commands.ts";
import type { CommandDocument, DatabaseName, OpsDb } from "../src/types.ts";

const READS: Array<[DatabaseName, CommandDocument]> = [
  ["target", { listCollections: 1, nameOnly: false }],
  ["admin", { listDatabases: 1, nameOnly: true }],
  ["target", { count: "users", query: { id_card: { $exists: true } } }],
  ["target", { aggregate: "users", pipeline: [{ $match: {} }, { $count: "n" }], cursor: {} }],
  ["target", { find: "users", filter: {}, projection: { _id: 1 }, limit: 1 }],
  ["admin", { usersInfo: 1 }],
  // The one rolesInfo the guard allows (g6-roles-drift.test.ts pins the refusals).
  ["admin", rolesInfoRead()],
  ["admin", { getClusterParameter: "changeStreamOptions" }],
  ["admin", { getParameter: 1, featureCompatibilityVersion: 1 }],
  ["admin", { serverStatus: 1 }],
  ["admin", { replSetGetStatus: 1 }],
  ["admin", { hello: 1 }],
  ["admin", { ping: 1 }],
  ["admin", { getCmdLineOpts: 1 }],
  ["target", { dbStats: 1 }],
];

const WRITES: Array<[DatabaseName, CommandDocument]> = [
  ["target", { collMod: "users", changeStreamPreAndPostImages: { enabled: true } }],
  ["target", { update: "users", updates: [{ q: {}, u: { $unset: { id_card: "" } }, multi: true }] }],
  ["admin", { replSetResizeOplog: 1, minRetentionHours: 72 }],
  ["admin", { setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: 259200 } } } }],
  ["admin", { createRole: "gogocash_api_rw", privileges: [], roles: [] }],
  ["admin", { updateRole: "ops_barrier", privileges: [], roles: [] }],
  ["admin", { dropRole: "bridge_cdc" }],
];

function recordingDb() {
  const sent: string[] = [];
  const db: OpsDb = {
    async command(_database, doc) {
      sent.push(Object.keys(doc)[0] ?? "");
      return { ok: 1 };
    },
  };
  return { db, sent };
}

test("every allowlisted read classifies as a read", () => {
  for (const [database, doc] of READS) {
    assert.equal(classifyCommand(database, doc).kind, "read", Object.keys(doc)[0]);
  }
});

test("every allowlisted write classifies as a write on its own database", () => {
  for (const [database, doc] of WRITES) {
    assert.equal(classifyCommand(database, doc).kind, "write", Object.keys(doc)[0]);
  }
});

test("aggregate with $out or $merge is refused as a write, wherever the stage sits", () => {
  const pipelines = [
    [{ $match: {} }, { $out: "copy" }],
    [{ $merge: { into: "copy" } }],
    [{ $facet: { a: [{ $out: "copy" }] } }],
    [{ $lookup: { from: "x", as: "y", pipeline: [{ $merge: "copy" }] } }],
  ];
  for (const pipeline of pipelines) {
    const verdict = classifyCommand("target", { aggregate: "users", pipeline, cursor: {} });
    assert.equal(verdict.kind, "forbidden", JSON.stringify(pipeline));
  }
});

test("a find without a projection is refused, because it would read whole documents", () => {
  assert.equal(classifyCommand("target", { find: "users", filter: {} }).kind, "forbidden");
  assert.equal(classifyCommand("target", { find: "users", filter: {}, projection: {} }).kind, "forbidden");
});

test("writes are refused on the wrong database", () => {
  assert.equal(classifyCommand("admin", { collMod: "users" }).kind, "forbidden");
  assert.equal(classifyCommand("admin", { update: "system.users", updates: [] }).kind, "forbidden");
  assert.equal(classifyCommand("target", { replSetResizeOplog: 1, minRetentionHours: 72 }).kind, "forbidden");
  assert.equal(classifyCommand("target", { setClusterParameter: {} }).kind, "forbidden");
  assert.equal(classifyCommand("target", { update: "system.views", updates: [] }).kind, "forbidden");
  assert.equal(classifyCommand("target", { collMod: "system.profile" }).kind, "forbidden");
});

test("unlisted commands and malformed documents are refused", () => {
  for (const doc of [
    { insert: "users", documents: [] },
    { delete: "users", deletes: [] },
    { drop: "users" },
    { dropDatabase: 1 },
    { createUser: "x", pwd: "y", roles: [] },
    { findAndModify: "users" },
    { eval: "1" },
    { getMore: 1, collection: "users" },
    {},
  ]) {
    assert.equal(classifyCommand("target", doc).kind, "forbidden", JSON.stringify(doc));
  }
  assert.equal(classifyCommand("other" as DatabaseName, { ping: 1 }).kind, "forbidden");
});

test("the guard passes reads in every phase and counts them", async () => {
  const { db, sent } = recordingDb();
  const guard = createCommandGuard(db);
  for (const [database, doc] of READS) await guard.db.command(database, doc);
  guard.setPhase("apply");
  await guard.db.command("admin", { ping: 1 });
  assert.equal(sent.length, READS.length + 1);
  assert.deepEqual(guard.sent, { reads: READS.length + 1, writes: 0 });
});

test("the guard refuses every write outside the apply phase without sending it", async () => {
  const { db, sent } = recordingDb();
  const guard = createCommandGuard(db);
  for (const [database, doc] of WRITES) {
    await assert.rejects(guard.db.command(database, doc), CommandRefusedError);
  }
  guard.setPhase("apply");
  guard.setPhase("read");
  await assert.rejects(guard.db.command(...WRITES[0]!), CommandRefusedError);
  assert.deepEqual(sent, []);
  assert.deepEqual(guard.sent, { reads: 0, writes: 0 });
});

test("the guard sends allowlisted writes only in the apply phase", async () => {
  const { db, sent } = recordingDb();
  const guard = createCommandGuard(db);
  guard.setPhase("apply");
  for (const [database, doc] of WRITES) await guard.db.command(database, doc);
  assert.deepEqual(sent, [
    "collMod",
    "update",
    "replSetResizeOplog",
    "setClusterParameter",
    "createRole",
    "updateRole",
    "dropRole",
  ]);
  assert.deepEqual(guard.sent, { reads: 0, writes: WRITES.length });
});

test("the guard refuses forbidden commands even in the apply phase", async () => {
  const { db, sent } = recordingDb();
  const guard = createCommandGuard(db);
  guard.setPhase("apply");
  await assert.rejects(
    guard.db.command("target", { aggregate: "users", pipeline: [{ $out: "copy" }], cursor: {} }),
    (error: unknown) => error instanceof CommandRefusedError && error.command === "aggregate",
  );
  await assert.rejects(guard.db.command("target", { drop: "users" }), CommandRefusedError);
  assert.deepEqual(sent, []);
});

test("a refusal names the command and never echoes the document", async () => {
  const guard = createCommandGuard(recordingDb().db);
  await assert.rejects(
    guard.db.command("target", { insert: "users", documents: [{ email: "someone@example.com" }] }),
    (error: unknown) =>
      error instanceof CommandRefusedError &&
      error.message.includes("insert") &&
      !error.message.includes("someone@example.com"),
  );
});

// ---- what the guard classifies is what the driver sends (#3042 review) ----

/** A record whose BSON encoding comes from `toBSON`, which `Object.keys` never shows. */
function encodesAs(visible: Record<string, unknown>, wire: Record<string, unknown>): Record<string, unknown> {
  return Object.defineProperty({ ...visible }, "toBSON", { value: () => wire, enumerable: false });
}

const DISGUISED_WRITES: Array<[string, CommandDocument]> = [
  ["a Map stage", { aggregate: "users", pipeline: [new Map([["$out", "copy"]])], cursor: {} }],
  ["a toBSON stage", { aggregate: "users", pipeline: [encodesAs({ $match: {} }, { $merge: { into: "copy" } })], cursor: {} }],
  [
    "a top-level toBSON",
    encodesAs({ ping: 1 }, { update: "users", updates: [{ q: {}, u: { $unset: { id_card: "" } }, multi: true }] }),
  ],
];

test("a Map stage, a toBSON stage and a top-level toBSON are refused in the read phase and never sent", async () => {
  for (const [label, doc] of DISGUISED_WRITES) {
    const { db, sent } = recordingDb();
    const guard = createCommandGuard(db);
    await assert.rejects(guard.db.command("target", doc), CommandRefusedError, label);
    assert.deepEqual(sent, [], `${label} must never reach the driver`);
    assert.deepEqual(guard.sent, { reads: 0, writes: 0 }, label);
  }
});

test("the guard hands the driver the decoded wire document it classified, byte for byte", async () => {
  const received: CommandDocument[] = [];
  const guard = createCommandGuard({
    async command(_database, doc) {
      received.push(doc);
      return { ok: 1 };
    },
  });
  const doc: CommandDocument = { count: "users", query: { whole: 1, fraction: 1.5, double: new Double(2), on: true, none: null } };
  await guard.db.command("target", doc);
  assert.equal(received.length, 1);
  assert.notEqual(received[0], doc, "the guard sends its decoded copy, not the caller's object");
  assert.deepEqual(Buffer.from(BSON.serialize(received[0]!)), Buffer.from(BSON.serialize(doc)));

  // A Map that encodes as a plain read is sent as the plain document it encodes.
  received.length = 0;
  await guard.db.command("target", { aggregate: "users", pipeline: [new Map([["$match", {}]])], cursor: {} });
  const [stage] = received[0]!.pipeline as unknown[];
  assert.ok(!(stage instanceof Map), "the driver receives the decoded stage, not the Map");
  assert.deepEqual(Object.keys(stage as object), ["$match"]);
});

test("a command that does not encode as BSON is refused without echoing it", async () => {
  const circular: Record<string, unknown> = { ping: 1 };
  circular.self = circular;
  const { db, sent } = recordingDb();
  await assert.rejects(createCommandGuard(db).db.command("admin", circular), CommandRefusedError);
  assert.deepEqual(sent, []);
});

test("the wire copy keeps regular expression flags byte for byte", async () => {
  const sent: Record<string, unknown>[] = [];
  const guard = createCommandGuard({
    command: async (_database: "target" | "admin", doc: Record<string, unknown>) => {
      sent.push(doc);
      return { ok: 1, n: 0 };
    },
  });
  const doc = { count: "users", query: { email: new BSON.BSONRegExp("^a  b", "imsux") } };
  await guard.db.command("target", doc);
  assert.deepEqual(
    Buffer.from(BSON.serialize(sent[0]!)),
    Buffer.from(BSON.serialize(doc)),
  );
});

// ---- the oplog-window reads on the server's local and config databases (#3013) ----

// Spelled out here rather than imported from commands.ts, for the same reason
// as READS: these tests pin the exact shapes, so a wider one fails them.
const SERVER_READS: Array<[DatabaseName, CommandDocument]> = [
  [
    "local",
    { find: "oplog.rs", filter: {}, projection: { _id: 0, ts: 1 }, sort: { $natural: 1 }, limit: 1, singleBatch: true, maxTimeMS: 60000 },
  ],
  [
    "local",
    { find: "oplog.rs", filter: {}, projection: { _id: 0, ts: 1 }, sort: { $natural: -1 }, limit: 1, singleBatch: true, maxTimeMS: 60000 },
  ],
  [
    "config",
    {
      find: "system.preimages",
      filter: {},
      projection: { _id: 0, ts: "$_id.ts" },
      sort: { "_id.ts": 1 },
      limit: 1,
      singleBatch: true,
      maxTimeMS: 60000,
    },
  ],
];

/** The first oplog read with one field replaced, added or removed. */
function oplogReadWith(change: Record<string, unknown>, drop: string[] = []): CommandDocument {
  const doc: CommandDocument = { ...SERVER_READS[0]![1], ...change };
  for (const key of drop) delete doc[key];
  return doc;
}

test("the oplog-window reads classify as reads on local and config, and nowhere else on those databases", () => {
  for (const [database, doc] of SERVER_READS) {
    assert.deepEqual(classifyCommand(database, doc), { kind: "read", name: "find", reason: null }, JSON.stringify(doc));
  }
  // Each read is allowed only on its own database.
  assert.equal(classifyCommand("config", SERVER_READS[0]![1]).kind, "forbidden");
  assert.equal(classifyCommand("local", SERVER_READS[2]![1]).kind, "forbidden");
});

test("any other command on local or config is refused, however read-like: a wider projection, another sort, a filter, another collection", () => {
  const refused: Array<[string, DatabaseName, CommandDocument]> = [
    ["no projection", "local", oplogReadWith({}, ["projection"])],
    ["a projection that keeps _id", "local", oplogReadWith({ projection: { ts: 1 } })],
    ["a projection with values", "local", oplogReadWith({ projection: { _id: 0, ts: 1, o: 1 } })],
    ["a value-only projection", "local", oplogReadWith({ projection: { o: 1 } })],
    ["another sort", "local", oplogReadWith({ sort: { ts: 1 } })],
    ["a filter", "local", oplogReadWith({ filter: { ns: "gogocash.users" } })],
    ["a larger limit", "local", oplogReadWith({ limit: 2 })],
    ["a Double limit", "local", oplogReadWith({ limit: new Double(1) })],
    ["no singleBatch", "local", oplogReadWith({}, ["singleBatch"])],
    ["no maxTimeMS", "local", oplogReadWith({}, ["maxTimeMS"])],
    ["an extra option", "local", oplogReadWith({ batchSize: 1 })],
    ["another local collection", "local", oplogReadWith({ find: "system.replset" })],
    ["a pre-image read with the image", "config", { ...SERVER_READS[2]![1], projection: { _id: 0, ts: "$_id.ts", preImage: 1 } }],
    ["a count", "local", { count: "oplog.rs" }],
    ["an aggregate", "config", { aggregate: "system.preimages", pipeline: [{ $match: {} }], cursor: {} }],
    ["a listCollections", "config", { listCollections: 1 }],
    ["a ping", "local", { ping: 1 }],
    ["a collMod", "local", { collMod: "oplog.rs" }],
    ["an update", "config", { update: "system.preimages", updates: [{ q: {}, u: { $set: { x: 1 } } }] }],
    ["a replSetResizeOplog", "local", { replSetResizeOplog: 1, minRetentionHours: 72 }],
    ["a drop", "local", { drop: "oplog.rs" }],
  ];
  for (const [label, database, doc] of refused) {
    assert.equal(classifyCommand(database, doc).kind, "forbidden", label);
  }
});

test("the guard sends the oplog-window reads in the read phase, counts them as reads, and refuses a disguised wider one", async () => {
  const { db, sent } = recordingDb();
  const guard = createCommandGuard(db);
  for (const [database, doc] of SERVER_READS) await guard.db.command(database, doc);
  assert.deepEqual(sent, ["find", "find", "find"]);
  assert.deepEqual(guard.sent, { reads: 3, writes: 0 });

  // Looks exactly like the allowed read, but encodes with the oplog entry's values.
  const disguised = encodesAs(SERVER_READS[0]![1], oplogReadWith({ projection: { _id: 0, ts: 1, o: 1 } }));
  await assert.rejects(guard.db.command("local", disguised), CommandRefusedError);
  guard.setPhase("apply");
  await assert.rejects(guard.db.command("local", { collMod: "oplog.rs" }), CommandRefusedError);
  await assert.rejects(guard.db.command("config", { drop: "system.preimages" }), CommandRefusedError);
  assert.deepEqual(sent, ["find", "find", "find"]);
  assert.deepEqual(guard.sent, { reads: 3, writes: 0 });
});

// ---- the preimage-storage oplog read on the server's local database (#3014) ----

// Spelled out for the same reason as SERVER_READS: a wider shape must fail.
const OPLOG_STORAGE_READ: CommandDocument = {
  aggregate: "oplog.rs",
  pipeline: [
    { $collStats: { storageStats: {} } },
    { $project: { _id: 0, size: "$storageStats.size", maxSize: "$storageStats.maxSize", storageSize: "$storageStats.storageSize" } },
  ],
  cursor: {},
  maxTimeMS: 60000,
};

/** The oplog storage read with its pipeline or one top-level field replaced, added or removed. */
function oplogStorageReadWith(change: Record<string, unknown>, drop: string[] = []): CommandDocument {
  const doc: CommandDocument = { ...OPLOG_STORAGE_READ, ...change };
  for (const key of drop) delete doc[key];
  return doc;
}

test("oplogStorageRead() is exactly the sizes-only $collStats of local.oplog.rs, and classifies as a read on local only", () => {
  assert.deepEqual(oplogStorageRead(), OPLOG_STORAGE_READ);
  assert.deepEqual(classifyCommand("local", OPLOG_STORAGE_READ), { kind: "read", name: "aggregate", reason: null });
  assert.equal(classifyCommand("config", OPLOG_STORAGE_READ).kind, "forbidden");
  // The oplog-window reads stay allowed beside it.
  for (const [database, doc] of SERVER_READS) assert.equal(classifyCommand(database, doc).kind, "read", JSON.stringify(doc));
});

test("any other $collStats on local is refused: the whole storageStats, the host, latency stats, another stage or collection", () => {
  const [collStats, project] = OPLOG_STORAGE_READ.pipeline as [Record<string, unknown>, { $project: Record<string, unknown> }];
  const refused: Array<[string, CommandDocument]> = [
    ["no $project, so the whole storageStats and the host", oplogStorageReadWith({ pipeline: [collStats] })],
    ["a $project that keeps the host", oplogStorageReadWith({ pipeline: [collStats, { $project: { ...project.$project, host: 1 } }] })],
    ["a $project of the whole storageStats", oplogStorageReadWith({ pipeline: [collStats, { $project: { _id: 0, storageStats: 1 } }] })],
    ["latency stats too", oplogStorageReadWith({ pipeline: [{ $collStats: { storageStats: {}, latencyStats: {} } }, project] })],
    ["an extra stage", oplogStorageReadWith({ pipeline: [collStats, project, { $limit: 1 }] })],
    ["a $match on the oplog", oplogStorageReadWith({ pipeline: [{ $match: {} }, project] })],
    ["another local collection", oplogStorageReadWith({ aggregate: "system.replset" })],
    ["no maxTimeMS", oplogStorageReadWith({}, ["maxTimeMS"])],
    ["a cursor batch size", oplogStorageReadWith({ cursor: { batchSize: 1 } })],
    ["the collStats command", { collStats: "oplog.rs" }],
  ];
  for (const [label, doc] of refused) {
    assert.equal(classifyCommand("local", doc).kind, "forbidden", label);
  }
});

test("the guard sends the oplog storage read in the read phase, counts it as a read, and refuses a disguised wider one", async () => {
  const { db, sent } = recordingDb();
  const guard = createCommandGuard(db);
  await guard.db.command("local", oplogStorageRead());
  assert.deepEqual(sent, ["aggregate"]);
  assert.deepEqual(guard.sent, { reads: 1, writes: 0 });

  const [collStats] = OPLOG_STORAGE_READ.pipeline as [Record<string, unknown>];
  const disguised = encodesAs(OPLOG_STORAGE_READ, oplogStorageReadWith({ pipeline: [collStats] }));
  await assert.rejects(guard.db.command("local", disguised), CommandRefusedError);
  assert.deepEqual(sent, ["aggregate"]);
});

test("dbStats is a read on the target only: refused on admin, local, config and a listed database", () => {
  assert.deepEqual(classifyCommand("target", { dbStats: 1 }), { kind: "read", name: "dbStats", reason: null });
  assert.deepEqual(classifyCommand("admin", { dbStats: 1 }), {
    kind: "forbidden",
    name: "dbStats",
    reason: "runs only on the target database",
  });
  for (const database of ["local", "config", "listed:test"] as const) {
    assert.equal(classifyCommand(database, { dbStats: 1 }).kind, "forbidden", database);
  }
});
