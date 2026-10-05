import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { MongoServerError, Timestamp } from "mongodb";

import { imagesOff } from "../src/steps/images-off.ts";
import { imagesOn } from "../src/steps/images-on.ts";
import { oplogRetention } from "../src/steps/oplog-retention.ts";
import { oplogWindow, type OplogWindowReport } from "../src/steps/oplog-window.ts";
import { purgeIdentityDocuments } from "../src/steps/purge-identity-documents.ts";
import type { CheckContext, CommandDocument, CommandReply, DatabaseName, OpsDb, StepContext } from "../src/types.ts";

// Spelled out here rather than imported from commands.ts, so a widened
// allowlist there cannot quietly widen what these tests accept as a read.
const WRITES = new Set(["collMod", "update", "replSetResizeOplog", "setClusterParameter"]);

interface Sent {
  database: DatabaseName;
  name: string;
  doc: CommandDocument;
}

type Handler = (doc: CommandDocument, database: DatabaseName) => CommandReply | Promise<CommandReply>;

/** An OpsDb that records every command and answers from per-command handlers. */
function fakeDb(handlers: Record<string, Handler>) {
  const sent: Sent[] = [];
  const db: OpsDb = {
    async command(database, doc) {
      const name = Object.keys(doc)[0] ?? "";
      sent.push({ database, name, doc: structuredClone(doc) });
      const handler = handlers[name];
      if (!handler) throw new Error(`fake has no handler for ${name}`);
      return handler(doc, database);
    },
  };
  return { db, sent, writes: () => sent.filter((entry) => WRITES.has(entry.name)) };
}

function ctxFor(db: OpsDb, mode: StepContext["mode"] = "dry-run"): StepContext {
  return { db, database: "gogocash", mode };
}

// ---------------------------------------------------------------- images

interface FakeCollection {
  name: string;
  type?: string;
  enabled?: boolean;
}

/** listCollections over a mutable list, with collMod flipping the flag the way the server does. */
function imagesMongo(collections: FakeCollection[], cursorId: { id?: unknown } = { id: 0 }) {
  const state = collections.map((collection) => ({ ...collection }));
  const fake = fakeDb({
    listCollections: () => ({
      ok: 1,
      cursor: {
        ...cursorId,
        ns: "gogocash.$cmd.listCollections",
        firstBatch: state.map((collection) => ({
          name: collection.name,
          type: collection.type ?? "collection",
          // The server drops the option entirely once it is disabled.
          options: collection.enabled ? { changeStreamPreAndPostImages: { enabled: true } } : {},
          info: { readOnly: false },
        })),
      },
    }),
    collMod: (doc) => {
      const collection = state.find((entry) => entry.name === doc.collMod);
      if (!collection) throw new Error("ns not found");
      collection.enabled = (doc.changeStreamPreAndPostImages as { enabled: boolean }).enabled;
      return { ok: 1 };
    },
  });
  return { ...fake, state };
}

const MIXED: FakeCollection[] = [
  { name: "users", enabled: false },
  { name: "offers", enabled: true },
  { name: "brands" },
  { name: "system.views" },
  { name: "system.buckets.metrics" },
  { name: "active_users", type: "view" },
  { name: "metrics", type: "timeseries" },
];

test("images-on: plan lists only regular collections that are off, sorted by ns, and sends reads only", async () => {
  const mongo = imagesMongo(MIXED);
  const plan = await imagesOn.plan(ctxFor(mongo.db));
  assert.deepEqual(plan, {
    eligible: 3,
    enabled: 1,
    changes: [
      { ns: "gogocash.brands", enabled: true },
      { ns: "gogocash.users", enabled: true },
    ],
  });
  assert.deepEqual(
    mongo.sent.map(({ database, name }) => [database, name]),
    [["target", "listCollections"]],
  );
});

test("images-on: an unknown collection type halts the plan instead of being skipped", async () => {
  const mongo = imagesMongo([{ name: "users" }, { name: "odd", type: "someFutureType" }]);
  await assert.rejects(imagesOn.plan(ctxFor(mongo.db)), /gogocash\.odd has unsupported type "someFutureType"/);
  assert.deepEqual(mongo.writes(), []);
});

test("images-on: a listCollections cursor left open halts, because getMore is not allowlisted", async () => {
  // A number, a bigint, a driver Long (stringifies to its value) and a missing id.
  for (const cursorId of [{ id: 5 }, { id: 7n }, { id: { toString: () => "9" } }, {}]) {
    const mongo = imagesMongo([{ name: "users" }], cursorId);
    await assert.rejects(imagesOn.plan(ctxFor(mongo.db)), /more than one batch/, JSON.stringify(Object.keys(cursorId)));
  }
});

test("images-on: apply sends exactly one collMod per planned collection, in plan order", async () => {
  const mongo = imagesMongo(MIXED);
  const plan = await imagesOn.plan(ctxFor(mongo.db));
  await imagesOn.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(
    mongo.writes().map(({ database, doc }) => [database, doc]),
    [
      ["target", { collMod: "brands", changeStreamPreAndPostImages: { enabled: true } }],
      ["target", { collMod: "users", changeStreamPreAndPostImages: { enabled: true } }],
    ],
  );
});

test("images-on: apply refuses a planned namespace outside the target database", async () => {
  const mongo = imagesMongo(MIXED);
  await assert.rejects(
    imagesOn.apply(ctxFor(mongo.db, "apply"), { eligible: 1, enabled: 0, changes: [{ ns: "other.users", enabled: true }] }),
    /not in the target database/,
  );
  assert.deepEqual(mongo.sent, []);
});

test("images-on: verify passes after apply and a re-plan is empty", async () => {
  const mongo = imagesMongo(MIXED);
  const plan = await imagesOn.plan(ctxFor(mongo.db));
  await imagesOn.apply(ctxFor(mongo.db, "apply"), plan);
  const before = mongo.writes().length;
  assert.deepEqual(await imagesOn.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
  const replan = await imagesOn.plan(ctxFor(mongo.db));
  assert.deepEqual(replan, { eligible: 3, enabled: 3, changes: [] });
  assert.equal(mongo.writes().length, before, "verify and re-plan send no writes");
});

test("images-on: verify names every collection not at the target and any planned one that vanished", async () => {
  const mongo = imagesMongo(MIXED);
  const plan = await imagesOn.plan(ctxFor(mongo.db));
  // Apply never ran, and a planned collection was dropped in the meantime.
  mongo.state.splice(mongo.state.findIndex((collection) => collection.name === "brands"), 1);
  const result = await imagesOn.verify(ctxFor(mongo.db), plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, [
    "gogocash.brands no longer exists after apply.",
    "gogocash.users is not at changeStreamPreAndPostImages on.",
  ]);
});

test("images-on: counts report eligible, enabled and pending collections", () => {
  assert.deepEqual(imagesOn.counts({ eligible: 3, enabled: 1, changes: [{ ns: "gogocash.users", enabled: true }, { ns: "gogocash.brands", enabled: true }] }), {
    collections_eligible: 3,
    collections_enabled: 1,
    collections_to_change: 2,
  });
});

test("images-off: plan lists only enabled collections, apply disables them, and a re-plan is empty", async () => {
  const mongo = imagesMongo(MIXED);
  const plan = await imagesOff.plan(ctxFor(mongo.db));
  assert.deepEqual(plan, { eligible: 3, enabled: 1, changes: [{ ns: "gogocash.offers", enabled: false }] });
  await imagesOff.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(
    mongo.writes().map(({ doc }) => doc),
    [{ collMod: "offers", changeStreamPreAndPostImages: { enabled: false } }],
  );
  assert.deepEqual(await imagesOff.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
  assert.deepEqual((await imagesOff.plan(ctxFor(mongo.db))).changes, []);
  assert.equal(imagesOff.id, "images-off");
  assert.equal(imagesOn.id, "images-on");
});

// ---------------------------------------------------------------- oplog-retention

interface RetentionState {
  members: number;
  /** undefined mirrors the server omitting the field when the minimum is 0. */
  minRetentionHours?: number;
  startupHours?: number;
  expireAfterSeconds: unknown;
  oplogTruncation?: boolean;
}

function retentionMongo(initial: RetentionState) {
  const state = { oplogTruncation: true, ...initial };
  const fake = fakeDb({
    replSetGetStatus: () => ({ ok: 1, set: "rs0", members: Array.from({ length: state.members }, (_, id) => ({ _id: id })) }),
    serverStatus: () => ({
      ok: 1,
      version: "8.0.28",
      ...(state.oplogTruncation
        ? {
            oplogTruncation: {
              processingMethod: "scanning",
              ...(state.minRetentionHours === undefined ? {} : { oplogMinRetentionHours: state.minRetentionHours }),
            },
          }
        : {}),
    }),
    getCmdLineOpts: () => ({
      ok: 1,
      parsed: { storage: state.startupHours === undefined ? {} : { oplogMinRetentionHours: state.startupHours } },
    }),
    getClusterParameter: () => ({
      ok: 1,
      clusterParameters: [{ _id: "changeStreamOptions", preAndPostImages: { expireAfterSeconds: state.expireAfterSeconds } }],
    }),
    replSetResizeOplog: (doc) => {
      state.minRetentionHours = doc.minRetentionHours === 0 ? undefined : (doc.minRetentionHours as number);
      return { ok: 1 };
    },
    setClusterParameter: (doc) => {
      const options = (doc.setClusterParameter as { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: unknown } } })
        .changeStreamOptions;
      state.expireAfterSeconds = options.preAndPostImages.expireAfterSeconds;
      return { ok: 1 };
    },
  });
  return { ...fake, state };
}

const DEFAULTS: RetentionState = { members: 1, expireAfterSeconds: "off" };

test("oplog-retention: plan at server defaults lists both settings and sends admin reads only", async () => {
  const mongo = retentionMongo(DEFAULTS);
  const plan = await oplogRetention.plan(ctxFor(mongo.db));
  assert.deepEqual(plan, {
    min_retention_hours: 0,
    startup_min_retention_hours: 0,
    images_expire_after_seconds: "off",
    changes: [
      { setting: "oplogMinRetentionHours", from: 0, to: 72 },
      { setting: "changeStreamOptions.preAndPostImages.expireAfterSeconds", from: "off", to: 259200 },
    ],
  });
  assert.deepEqual(mongo.writes(), []);
  assert.ok(mongo.sent.every((entry) => entry.database === "admin"));
  assert.deepEqual(
    mongo.sent.map(({ doc }) => doc),
    [{ replSetGetStatus: 1 }, { serverStatus: 1 }, { getCmdLineOpts: 1 }, { getClusterParameter: "changeStreamOptions" }],
  );
});

test("oplog-retention: apply sends replSetResizeOplog then setClusterParameter, exactly as G5 specifies", async () => {
  const mongo = retentionMongo(DEFAULTS);
  await oplogRetention.apply(ctxFor(mongo.db, "apply"), await oplogRetention.plan(ctxFor(mongo.db)));
  assert.deepEqual(
    mongo.writes().map(({ database, doc }) => [database, doc]),
    [
      ["admin", { replSetResizeOplog: 1, minRetentionHours: 72 }],
      ["admin", { setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: 259200 } } } }],
    ],
  );
});

test("oplog-retention: apply sends only the settings that differ", async () => {
  const mongo = retentionMongo({ ...DEFAULTS, minRetentionHours: 72 });
  const plan = await oplogRetention.plan(ctxFor(mongo.db));
  await oplogRetention.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(
    mongo.writes().map(({ name }) => name),
    ["setClusterParameter"],
  );
});

test("oplog-retention: verify passes after apply and a re-plan is empty", async () => {
  const mongo = retentionMongo({ ...DEFAULTS, startupHours: 24, minRetentionHours: 24, expireAfterSeconds: 3600 });
  const plan = await oplogRetention.plan(ctxFor(mongo.db));
  assert.equal(plan.startup_min_retention_hours, 24);
  await oplogRetention.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(await oplogRetention.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
  const replan = await oplogRetention.plan(ctxFor(mongo.db));
  assert.deepEqual(replan.changes, []);
  assert.deepEqual(oplogRetention.counts(replan), {
    oplog_min_retention_hours: 72,
    startup_oplog_min_retention_hours: 24,
    images_expiry_off: 0,
    images_expire_after_seconds: 259200,
    settings_to_change: 0,
  });
});

test("oplog-retention: verify names each setting that is not at the target", async () => {
  const mongo = retentionMongo({ ...DEFAULTS, minRetentionHours: 48 });
  const result = await oplogRetention.verify(ctxFor(mongo.db), await oplogRetention.plan(ctxFor(mongo.db)));
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, [
    "serverStatus.oplogTruncation.oplogMinRetentionHours is 48, expected 72.",
    "changeStreamOptions.preAndPostImages.expireAfterSeconds is off, expected 259200.",
  ]);
});

test("oplog-retention: counts flag an expiry of off instead of writing a sentinel number", async () => {
  const mongo = retentionMongo(DEFAULTS);
  assert.deepEqual(oplogRetention.counts(await oplogRetention.plan(ctxFor(mongo.db))), {
    oplog_min_retention_hours: 0,
    startup_oplog_min_retention_hours: 0,
    images_expiry_off: 1,
    images_expire_after_seconds: 0,
    settings_to_change: 2,
  });
});

test("oplog-retention: halts on state it cannot change or read safely, before any write", async () => {
  const cases: Array<[Partial<RetentionState>, RegExp]> = [
    [{ members: 3 }, /3 members.*single-member/],
    [{ oplogTruncation: false }, /no oplogTruncation section/],
    [{ minRetentionHours: 1.5 }, /whole number of hours/],
    [{ startupHours: -1 }, /whole number of hours/],
    [{ expireAfterSeconds: "sometimes" }, /neither "off" nor a positive integer/],
    [{ expireAfterSeconds: undefined }, /neither "off" nor a positive integer/],
  ];
  for (const [override, message] of cases) {
    const mongo = retentionMongo({ ...DEFAULTS, ...override });
    await assert.rejects(oplogRetention.plan(ctxFor(mongo.db)), message, JSON.stringify(override));
    assert.deepEqual(mongo.writes(), []);
  }
});

// ---------------------------------------------------------------- purge-identity-documents

type Doc = Record<string, unknown>;

/** Just enough of the query language for the manifest filter: $or, $nor, $exists, $nin and equality. */
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === "$or") return (condition as Doc[]).some((branch) => matches(doc, branch));
    if (key === "$nor") return !(condition as Doc[]).some((branch) => matches(doc, branch));
    if (typeof condition === "object" && condition !== null && Object.keys(condition).some((k) => k.startsWith("$"))) {
      const ops = condition as { $exists?: boolean; $nin?: unknown[] };
      const present = Object.hasOwn(doc, key);
      if (ops.$exists !== undefined && present !== ops.$exists) return false;
      if (ops.$nin && ops.$nin.includes(doc[key] ?? null)) return false;
      return true;
    }
    return doc[key] === condition;
  });
}

function without(doc: Doc, fields: string[]): Doc {
  return Object.fromEntries(Object.entries(doc).filter(([key]) => !fields.includes(key)));
}

const SEED: Doc[] = [
  { _id: "u1", email: "a", id_card: "synthetic-id-card-1", createdAt: 1 },
  { _id: "u2", email: "b", passport: "", createdAt: 2 },
  { _id: "u3", email: "c", createdAt: 3 },
  { _id: "u4", email: "d", id_card: "", passport: "synthetic-passport-4", createdAt: 4 },
  { _id: "u5", email: "e", createdAt: 5 },
];

const IDENTITY_FILTER = { $or: [{ id_card: { $exists: true } }, { passport: { $exists: true } }] };

interface UsersMongoOptions {
  skipUpdateFor?: string;
  updateReply?: CommandReply;
  /** Runs on the live documents just before the update applies, to stand in for a concurrent app write. */
  beforeUpdate?: (users: Doc[]) => void;
}

function usersMongo(seed: Doc[] = SEED, options: UsersMongoOptions = {}) {
  const users = seed.map((doc) => ({ ...doc }));
  const replies: string[] = [];
  const fake = fakeDb({
    count: (doc) => ({ ok: 1, n: users.filter((user) => matches(user, doc.query as Doc)).length }),
    aggregate: (doc) => {
      let rows = users.map((user) => ({ ...user }));
      for (const stage of doc.pipeline as Doc[]) {
        const [op, arg] = Object.entries(stage)[0]!;
        if (op === "$match") rows = rows.filter((row) => matches(row, arg as Doc));
        else if (op === "$sort") rows.sort((a, b) => String(a._id).localeCompare(String(b._id)));
        else if (op === "$limit") rows = rows.slice(0, arg as number);
        else if (op === "$unset") rows = rows.map((row) => without(row, arg as string[]));
        else if (op === "$project") {
          const projection = arg as Doc;
          if ("hash" in projection) {
            // Stands in for $bsonSize and $toHashedIndexKey over what is left.
            rows = rows.map((row) => ({
              _id: row._id,
              size: JSON.stringify(row).length,
              hash: createHash("sha256").update(JSON.stringify(row)).digest("hex"),
            }));
          } else if ("carries" in projection) {
            // Stands in for $type(...) != "missing" over the purged fields.
            rows = rows.map((row) => ({ _id: row._id, carries: Object.hasOwn(row, "id_card") || Object.hasOwn(row, "passport") }));
          } else {
            rows = rows.map((row) => ({ _id: row._id }));
          }
        } else throw new Error(`fake aggregate has no ${op} stage`);
      }
      replies.push(JSON.stringify(rows));
      return { ok: 1, cursor: { id: 0, ns: "gogocash.users", firstBatch: rows } };
    },
    update: (doc) => {
      if (options.updateReply) return options.updateReply;
      options.beforeUpdate?.(users);
      const [statement] = doc.updates as Array<{ q: Doc; u: { $unset: Record<string, ""> } }>;
      let n = 0;
      for (const user of users) {
        if (user._id === options.skipUpdateFor || !matches(user, statement!.q)) continue;
        for (const field of Object.keys(statement!.u.$unset)) delete user[field];
        n += 1;
      }
      return { ok: 1, n, nModified: n };
    },
  });
  return { ...fake, users, replies };
}

test("purge: the step is irreversible-flagged and its inputs are the manifest file", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../manifests/purge-identity-documents.json", import.meta.url), "utf8"),
  ) as unknown;
  assert.equal(purgeIdentityDocuments.id, "purge-identity-documents");
  assert.equal(purgeIdentityDocuments.requiresPreApplyDump, true);
  assert.deepEqual(purgeIdentityDocuments.inputs, manifest);
});

test("purge: version 2 takes a field-only pre-apply dump of exactly the fields and documents the manifest purges", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../manifests/purge-identity-documents.json", import.meta.url), "utf8"),
  ) as { ns: string; filter: Record<string, unknown>; unset: string[] };
  assert.equal(purgeIdentityDocuments.version, 2);
  assert.deepEqual(purgeIdentityDocuments.preApplyDump, [
    { name: "identity-fields", ns: manifest.ns, filter: manifest.filter, fields: [...manifest.unset] },
  ]);
  assert.deepEqual(purgeIdentityDocuments.preApplyDump, [
    { name: "identity-fields", ns: "users", filter: IDENTITY_FILTER, fields: ["id_card", "passport"] },
  ]);
});

test("purge: plan counts matched and populated documents server side and sends reads only", async () => {
  const mongo = usersMongo();
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  assert.deepEqual(plan, { ns: "gogocash.users", unset: ["id_card", "passport"], matched: 3, populated: 2 });
  assert.deepEqual(
    mongo.sent.map(({ database, doc }) => [database, doc]),
    [
      ["target", { count: "users", query: IDENTITY_FILTER }],
      // Mirrors populatedIdentityDocumentFilter() in the API script.
      [
        "target",
        {
          count: "users",
          query: {
            $or: [{ id_card: { $exists: true, $nin: ["", null] } }, { passport: { $exists: true, $nin: ["", null] } }],
          },
        },
      ],
    ],
  );
  assert.deepEqual(purgeIdentityDocuments.counts(plan), { documents_matched: 3, documents_with_values: 2 });
});

test("purge: apply sends one multi update whose $unset matches buildPurgeUpdate()", async () => {
  const mongo = usersMongo();
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  // The API parity spec pins the manifest to the script; this pins the wire
  // command ops-run builds from the manifest.
  assert.deepEqual(
    mongo.writes().map(({ database, doc }) => [database, doc]),
    [
      [
        "target",
        {
          update: "users",
          updates: [{ q: IDENTITY_FILTER, u: { $unset: { id_card: "", passport: "" } }, multi: true }],
          ordered: true,
          writeConcern: { w: "majority" },
        },
      ],
    ],
  );
});

test("purge: no command ever reads an identity value", async () => {
  const mongo = usersMongo();
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan);
  assert.deepEqual([...new Set(mongo.sent.map(({ name }) => name))].sort(), ["aggregate", "count", "update"]);
  const pipelines = mongo.sent.filter((entry) => entry.name === "aggregate").map(({ doc }) => doc.pipeline as Doc[]);
  const fingerprint = { $project: { _id: 1, size: { $bsonSize: "$$ROOT" }, hash: { $toHashedIndexKey: "$$ROOT" } } };
  const carries = {
    $project: {
      _id: 1,
      carries: { $or: [{ $ne: [{ $type: "$id_card" }, "missing"] }, { $ne: [{ $type: "$passport" }, "missing"] }] },
    },
  };
  assert.deepEqual(pipelines, [
    // apply: the purged control by _id only, then up to three untouched controls, whole-document fingerprints.
    [{ $match: IDENTITY_FILTER }, { $sort: { _id: 1 } }, { $limit: 1 }, { $project: { _id: 1 } }],
    [{ $match: { $nor: [IDENTITY_FILTER] } }, { $sort: { _id: 1 } }, { $limit: 3 }, { $unset: ["id_card", "passport"] }, fingerprint],
    // verify: the purged control on the touched fields plus _id, then the first untouched control, which is identical.
    [{ $match: { _id: "u1" } }, carries],
    [{ $match: { _id: "u3" } }, { $unset: ["id_card", "passport"] }, fingerprint],
  ]);
  for (const reply of mongo.replies) {
    assert.doesNotMatch(reply, /synthetic-|id_card|passport|email/);
  }
});

test("purge: verify passes after apply, the controls are unchanged and a re-plan is empty", async () => {
  const mongo = usersMongo();
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
  assert.deepEqual(mongo.users, [
    { _id: "u1", email: "a", createdAt: 1 },
    { _id: "u2", email: "b", createdAt: 2 },
    { _id: "u3", email: "c", createdAt: 3 },
    { _id: "u4", email: "d", createdAt: 4 },
    { _id: "u5", email: "e", createdAt: 5 },
  ]);
  const replan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  assert.deepEqual(purgeIdentityDocuments.counts(replan), { documents_matched: 0, documents_with_values: 0 });
});

test("purge: verify fails when a document still carries a field", async () => {
  const mongo = usersMongo(SEED, { skipUpdateFor: "u4" });
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  const result = await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan);
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, ["gogocash.users: 1 documents still carry id_card or passport."]);
});

test("purge: an app write to the purged control's other fields during the update does not fail verify", async () => {
  // The purged control is checked on the fields the update touches plus _id only.
  const mongo = usersMongo(SEED, { beforeUpdate: (users) => (users.find((user) => user._id === "u1")!.email = "changed") });
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
});

test("purge: an app write to one untouched control is retried with the next control", async () => {
  const mongo = usersMongo(SEED, { beforeUpdate: (users) => (users.find((user) => user._id === "u3")!.email = "changed") });
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
});

test("purge: verify reports a control mismatch, distinct from fields still carried, when every untouched control changed", async () => {
  for (const change of [
    (users: Doc[]) => users.filter((user) => user._id === "u3" || user._id === "u5").forEach((user) => (user.email = "changed")),
    (users: Doc[]) => users.splice(0, users.length, ...users.filter((user) => user._id !== "u3" && user._id !== "u5")),
  ]) {
    const mongo = usersMongo(SEED, { beforeUpdate: change });
    const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
    await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
    const result = await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan);
    assert.deepEqual(result, {
      ok: false,
      reasons: [
        "gogocash.users: control mismatch: all 2 untouched control documents changed or disappeared after apply; an app write to each of them during the update also causes this.",
      ],
    });
    // The reason names the controls by count, never by content or id.
    assert.doesNotMatch(result.reasons.join(" "), /changed"|u3|u5|email|still carry/);
  }
});

test("purge: a single untouched control that changed is reported in the singular", async () => {
  const mongo = usersMongo(
    SEED.filter((user) => user._id !== "u5"),
    { beforeUpdate: (users) => (users.find((user) => user._id === "u3")!.email = "changed") },
  );
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual((await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan)).reasons, [
    "gogocash.users: control mismatch: the untouched control document changed or disappeared after apply; an app write to it during the update also causes this.",
  ]);
});

test("purge: verify reports the purged control by its own reasons when it is missing or still carries a field", async () => {
  const missing = usersMongo(SEED, { beforeUpdate: (users) => users.splice(users.findIndex((user) => user._id === "u1"), 1) });
  const plan = await purgeIdentityDocuments.plan(ctxFor(missing.db));
  await purgeIdentityDocuments.apply(ctxFor(missing.db, "apply"), plan);
  assert.deepEqual((await purgeIdentityDocuments.verify(ctxFor(missing.db), plan)).reasons, [
    "gogocash.users: the purged control document is missing after apply.",
  ]);

  const kept = usersMongo(SEED, { skipUpdateFor: "u1" });
  const keptPlan = await purgeIdentityDocuments.plan(ctxFor(kept.db));
  await purgeIdentityDocuments.apply(ctxFor(kept.db, "apply"), keptPlan);
  assert.deepEqual((await purgeIdentityDocuments.verify(ctxFor(kept.db), keptPlan)).reasons, [
    "gogocash.users: 1 documents still carry id_card or passport.",
    "gogocash.users: the purged control document still carries id_card or passport after apply.",
  ]);
});

test("purge: verify without a preceding apply fails closed", async () => {
  const mongo = usersMongo();
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  const result = await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan);
  assert.equal(result.ok, false);
  assert.match(result.reasons.join(" "), /No control documents were captured/);
});

test("purge: write errors reject with their codes only", async () => {
  const mongo = usersMongo(SEED, {
    updateReply: { ok: 1, n: 0, writeErrors: [{ index: 0, code: 13, errmsg: "not authorized on gogocash to execute" }] },
  });
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await assert.rejects(purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "The purge update reported write errors (codes 13).");
    return true;
  });
  const concern = usersMongo(SEED, { updateReply: { ok: 1, n: 3, writeConcernError: { code: 64, errmsg: "waiting" } } });
  await assert.rejects(
    purgeIdentityDocuments.apply(ctxFor(concern.db, "apply"), await purgeIdentityDocuments.plan(ctxFor(concern.db))),
    /write concern error/,
  );
});

test("purge: apply on an empty plan captures controls but sends no write", async () => {
  const clean = SEED.map(({ id_card: _idCard, passport: _passport, ...rest }) => rest);
  const mongo = usersMongo(clean);
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  assert.equal(plan.matched, 0);
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(mongo.writes(), []);
  assert.deepEqual(await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
});

test("purge: apply records the update's n, and verify fails with both counts when it purged more than the plan matched", async () => {
  // A user saves an identity field between the plan and the update, so the multi update matches one more document than was approved.
  const mongo = usersMongo(SEED, {
    beforeUpdate: (users) => users.push({ _id: "u6", email: "f", passport: "synthetic-passport-6", createdAt: 6 }),
  });
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  assert.equal(plan.matched, 3);
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(purgeIdentityDocuments.appliedCounts?.(plan), { documents_purged: 4 });
  const result = await purgeIdentityDocuments.verify(ctxFor(mongo.db), plan);
  assert.equal(result.ok, false);
  assert.ok(
    result.reasons.includes("gogocash.users: the update purged 4 documents but the approved plan matched 3."),
    result.reasons.join(" | "),
  );
});

test("purge: a clean apply reports documents_purged equal to the plan's matched count", async () => {
  const mongo = usersMongo();
  const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
  await purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan);
  assert.deepEqual(purgeIdentityDocuments.appliedCounts?.(plan), { documents_purged: 3 });
  const empty = usersMongo(SEED.map(({ id_card: _idCard, passport: _passport, ...rest }) => rest));
  const emptyPlan = await purgeIdentityDocuments.plan(ctxFor(empty.db));
  await purgeIdentityDocuments.apply(ctxFor(empty.db, "apply"), emptyPlan);
  assert.deepEqual(purgeIdentityDocuments.appliedCounts?.(emptyPlan), { documents_purged: 0 });
});

test("purge: an update reply without a usable n halts apply", async () => {
  for (const updateReply of [{ ok: 1 }, { ok: 1, n: -1 }, { ok: 1, n: 1.5 }, { ok: 1, n: "3" }]) {
    const mongo = usersMongo(SEED, { updateReply });
    const plan = await purgeIdentityDocuments.plan(ctxFor(mongo.db));
    await assert.rejects(purgeIdentityDocuments.apply(ctxFor(mongo.db, "apply"), plan), /no usable n/, JSON.stringify(updateReply));
  }
});

// ---------------------------------------------------------------- oplog-window

const HOUR = 3600;
/** The server clock in the fake, in seconds since the epoch. */
const SERVER_NOW = 1_790_000_000;

interface WindowState {
  members?: number;
  /** undefined mirrors the server omitting the field when the minimum is 0. */
  minRetentionHours?: number;
  startupHours?: number;
  expireAfterSeconds: unknown;
  /** Seconds before SERVER_NOW of the first and last oplog entry; null is an empty oplog. */
  oplogFirstAgo: number | null;
  oplogLastAgo?: number;
  /** Seconds before SERVER_NOW of the oldest pre-image; null is none. */
  oldestPreImageAgo: number | null;
  /** Thrown by the pre-image read instead of answering it, as the driver throws a server error. */
  preImageError?: Error;
  localTime?: unknown;
  ts?: (seconds: number) => unknown;
}

/** Answers the check's reads; it has no handler for any write, so a write would throw. */
function windowMongo(state: WindowState) {
  const ts = state.ts ?? ((seconds: number) => new Timestamp({ t: seconds, i: 1 }));
  const batch = (database: DatabaseName, doc: CommandDocument, ago: number | null) => ({
    ok: 1,
    cursor: { id: 0, ns: `${database}.${String(doc.find)}`, firstBatch: ago === null ? [] : [{ ts: ts(SERVER_NOW - ago) }] },
  });
  return fakeDb({
    replSetGetStatus: () =>
      state.members === undefined
        ? { ok: 1 }
        : { ok: 1, set: "rs0", members: Array.from({ length: state.members }, (_, id) => ({ _id: id })) },
    serverStatus: () => ({
      ok: 1,
      localTime: "localTime" in state ? state.localTime : new Date(SERVER_NOW * 1000),
      oplogTruncation: {
        processingMethod: "scanning",
        ...(state.minRetentionHours === undefined ? {} : { oplogMinRetentionHours: state.minRetentionHours }),
      },
    }),
    getCmdLineOpts: () => ({
      ok: 1,
      parsed: { storage: state.startupHours === undefined ? {} : { oplogMinRetentionHours: state.startupHours } },
    }),
    getClusterParameter: () => ({
      ok: 1,
      clusterParameters: [{ _id: "changeStreamOptions", preAndPostImages: { expireAfterSeconds: state.expireAfterSeconds } }],
    }),
    find: (doc, database) => {
      if (database === "local") {
        const natural = (doc.sort as { $natural: number }).$natural;
        return batch(database, doc, natural === 1 ? state.oplogFirstAgo : (state.oplogLastAgo ?? 0));
      }
      if (database === "config") {
        if (state.preImageError !== undefined) throw state.preImageError;
        return batch(database, doc, state.oldestPreImageAgo);
      }
      throw new Error(`unexpected find on ${database}`);
    },
  });
}

/** The context main() hands a check: the weekly record by default, `--post-apply` when asked. */
function checkCtx(db: OpsDb, postApply = false): CheckContext {
  return { ...ctxFor(db), postApply };
}

/** The server's reply when a read runs past its maxTimeMS, as the 8.0 driver raises it. */
const maxTimeExpired = () =>
  new MongoServerError({ ok: 0, code: 50, codeName: "MaxTimeMSExpired", errmsg: "operation exceeded time limit" });

/** A fresh local rs0: minutes of oplog, no minimum, expiry off, one young pre-image. */
const SHORT: WindowState = { members: 1, expireAfterSeconds: "off", oplogFirstAgo: 30 * 60, oldestPreImageAgo: 90 };
/** What `oplog-retention` leaves behind, straight after its apply: the targets set, the window still short. */
const APPLIED: WindowState = { ...SHORT, minRetentionHours: 72, expireAfterSeconds: 259200 };
/** A steady state that meets G5: 72 h of oplog, the minimum in effect and on the startup flag, expiry at 259200 s. */
const STEADY: WindowState = { ...APPLIED, startupHours: 72, oplogFirstAgo: 80 * HOUR, oplogLastAgo: 60 };

const WINDOW_REASON_SHORT =
  "the oplog window is 0.5 h; the weekly G5 record needs an observed window of at least 72 h. A minimum retention stops truncation from the moment it takes effect, but entries truncated before then are gone, so the window can stay short for up to 72 h after the apply. Until then, run with --post-apply to judge the configuration alone.";

test("oplog-window: a short window with no minimum and expiry off fails both verdicts, and sends only its seven reads", async () => {
  const mongo = windowMongo(SHORT);
  const report = await oplogWindow.plan(checkCtx(mongo.db));
  assert.deepEqual(report, {
    replica_set_members: 1,
    mode: "weekly",
    requires: ["config", "window"],
    oplog: {
      window_seconds: 1800,
      window_hours: 0.5,
      min_retention_hours: 0,
      startup_min_retention_hours: 0,
      reverts_on_restart: false,
    },
    pre_images: { expire_after_seconds: "off", oldest_age_seconds: 90, oldest_age_timed_out: false },
    verdicts: { config: "FAIL", window: "FAIL" },
    result: "FAIL",
  } satisfies OplogWindowReport);
  assert.deepEqual(oplogWindow.evaluate(report), {
    ok: false,
    reasons: [
      "the minimum oplog retention in effect is 0 h; G5 needs at least 72 h (oplog-retention sets it, and a restart reverts it to the startup value, 0 h).",
      "pre-image expiry is off, so pre-images expire only with the oplog; G5 sets expireAfterSeconds to 259200.",
      WINDOW_REASON_SHORT,
    ],
    notes: [],
  });
  // The spy: every command the check sent, in order, and nothing else.
  assert.deepEqual(
    mongo.sent.map(({ database, doc }) => [database, doc]),
    [
      ["admin", { replSetGetStatus: 1 }],
      ["admin", { serverStatus: 1 }],
      ["admin", { getCmdLineOpts: 1 }],
      ["admin", { getClusterParameter: "changeStreamOptions" }],
      ["local", { find: "oplog.rs", filter: {}, projection: { _id: 0, ts: 1 }, sort: { $natural: 1 }, limit: 1, singleBatch: true, maxTimeMS: 60000 }],
      ["local", { find: "oplog.rs", filter: {}, projection: { _id: 0, ts: 1 }, sort: { $natural: -1 }, limit: 1, singleBatch: true, maxTimeMS: 60000 }],
      [
        "config",
        { find: "system.preimages", filter: {}, projection: { _id: 0, ts: "$_id.ts" }, sort: { "_id.ts": 1 }, limit: 1, singleBatch: true, maxTimeMS: 60000 },
      ],
    ],
  );
  assert.deepEqual(mongo.writes(), []);
});

test("oplog-window: the weekly record FAILs on a short window even with the 72 h minimum and 259200 s expiry in effect", async () => {
  const report = await oplogWindow.plan(checkCtx(windowMongo(APPLIED).db));
  assert.deepEqual([report.mode, report.requires], ["weekly", ["config", "window"]]);
  assert.deepEqual(report.verdicts, { config: "PASS", window: "FAIL" });
  assert.equal(report.result, "FAIL");
  // replSetResizeOplog without the startup flag: the minimum drops back to 0 on restart.
  assert.equal(report.oplog.reverts_on_restart, true);
  assert.deepEqual(oplogWindow.evaluate(report), { ok: false, reasons: [WINDOW_REASON_SHORT], notes: [] });
});

test("oplog-window: --post-apply accepts the configuration alone, and says the run is not the weekly record", async () => {
  const report = await oplogWindow.plan(checkCtx(windowMongo(APPLIED).db, true));
  assert.deepEqual([report.mode, report.requires], ["post-apply", ["config"]]);
  assert.deepEqual(report.verdicts, { config: "PASS", window: "FAIL" });
  assert.equal(report.result, "PASS");
  assert.deepEqual(oplogWindow.evaluate(report), {
    ok: true,
    reasons: [],
    notes: [
      "post-apply: this PASS rests on the configuration alone (the minimum retention in effect and pre-image expiry). The window verdict is FAIL at 0.5 h, so this run is not the weekly G5 record.",
    ],
  });
});

test("oplog-window: --post-apply still FAILs when the configuration misses, and never on the window", async () => {
  const report = await oplogWindow.plan(checkCtx(windowMongo({ ...APPLIED, minRetentionHours: 24 }).db, true));
  assert.deepEqual(report.verdicts, { config: "FAIL", window: "FAIL" });
  assert.equal(report.result, "FAIL");
  const verdict = oplogWindow.evaluate(report);
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.reasons, [
    "the minimum oplog retention in effect is 24 h; G5 needs at least 72 h (oplog-retention sets it, and a restart reverts it to the startup value, 0 h).",
  ]);
});

test("oplog-window: the weekly record PASSes on a steady state, at 72 h exactly and above", async () => {
  const steady = await oplogWindow.plan(checkCtx(windowMongo(STEADY).db));
  assert.deepEqual([steady.verdicts, steady.result, steady.oplog.reverts_on_restart], [{ config: "PASS", window: "PASS" }, "PASS", false]);
  assert.deepEqual(oplogWindow.evaluate(steady), { ok: true, reasons: [], notes: [] });

  const exact = await oplogWindow.plan(checkCtx(windowMongo({ ...STEADY, oplogFirstAgo: 72 * HOUR + 5, oplogLastAgo: 5 }).db));
  assert.deepEqual([exact.oplog.window_seconds, exact.oplog.window_hours, exact.verdicts.window], [259200, 72, "PASS"]);
  const short = await oplogWindow.plan(checkCtx(windowMongo({ ...STEADY, oplogFirstAgo: 72 * HOUR - 1, oplogLastAgo: 0 }).db));
  assert.deepEqual([short.oplog.window_hours, short.verdicts.window, short.result], [71.99, "FAIL", "FAIL"], "the hours round down, never up to the target");

  const higher = await oplogWindow.plan(checkCtx(windowMongo({ ...STEADY, minRetentionHours: 96 }).db));
  assert.deepEqual([higher.verdicts.config, higher.result], ["PASS", "PASS"]);
});

test("oplog-window: a 72 h window with no minimum in effect passes the window verdict and fails the weekly record on config", async () => {
  // The case after an unplanned restart without the startup flag: the window
  // is still long, but nothing stops truncation inside 72 h any more.
  const report = await oplogWindow.plan(checkCtx(windowMongo({ ...STEADY, minRetentionHours: undefined, startupHours: undefined }).db));
  assert.deepEqual(report.verdicts, { config: "FAIL", window: "PASS" });
  assert.equal(report.result, "FAIL");
  assert.deepEqual(oplogWindow.evaluate(report).reasons, [
    "the minimum oplog retention in effect is 0 h; G5 needs at least 72 h (oplog-retention sets it, and a restart reverts it to the startup value, 0 h).",
  ]);
});

test("oplog-window: pre-image expiry passes the config verdict only at exactly 259200 s, and each miss says which way", async () => {
  const cases: Array<[unknown, string | null]> = [
    [259200, null],
    [3600, "pre-image expireAfterSeconds is 3600, below 259200: pre-images can expire before 72 h."],
    [604800, "pre-image expireAfterSeconds is 604800, above 259200: pre-images are kept longer than the 72 h the plan discloses."],
  ];
  for (const [expireAfterSeconds, reason] of cases) {
    const report = await oplogWindow.plan(checkCtx(windowMongo({ ...STEADY, expireAfterSeconds }).db));
    assert.equal(report.verdicts.config, reason === null ? "PASS" : "FAIL");
    assert.deepEqual(
      oplogWindow.evaluate(report),
      reason === null ? { ok: true, reasons: [], notes: [] } : { ok: false, reasons: [reason], notes: [] },
    );
  }
});

test("oplog-window: a pre-image read past its maxTimeMS reports a timed-out flag and a null age, and leaves both verdicts as they are", async () => {
  for (const [state, postApply, result] of [
    [STEADY, false, "PASS"],
    [APPLIED, true, "PASS"],
    [SHORT, false, "FAIL"],
  ] as const) {
    const mongo = windowMongo({ ...state, preImageError: maxTimeExpired() });
    const report = await oplogWindow.plan(checkCtx(mongo.db, postApply));
    assert.deepEqual(report.pre_images.oldest_age_seconds, null);
    assert.equal(report.pre_images.oldest_age_timed_out, true);
    assert.equal(report.result, result);
    const verdict = oplogWindow.evaluate(report);
    assert.equal(verdict.ok, result === "PASS");
    assert.ok(
      verdict.notes.includes(
        "the oldest pre-image read ran past its maxTimeMS (60000 ms), so its age is null; the age is reported, never judged.",
      ),
      JSON.stringify(verdict.notes),
    );
    assert.equal(mongo.sent.length, 7, "the timed-out read is the last; nothing is retried");
    assert.deepEqual(mongo.writes(), []);
  }
});

test("oplog-window: any other error on the pre-image read still halts the check", async () => {
  const errors = [
    new MongoServerError({ ok: 0, code: 13, codeName: "Unauthorized", errmsg: "not authorized on config" }),
    new Error("connection reset"),
  ];
  for (const preImageError of errors) {
    await assert.rejects(oplogWindow.plan(checkCtx(windowMongo({ ...STEADY, preImageError }).db)), preImageError);
  }
});

test("oplog-window: counts carry the mode, both verdicts and the pre-image flags as whole numbers", async () => {
  const none = await oplogWindow.plan(checkCtx(windowMongo({ ...SHORT, oldestPreImageAgo: null }).db));
  assert.equal(none.pre_images.oldest_age_seconds, null);
  assert.deepEqual(oplogWindow.counts(none), {
    replica_set_members: 1,
    post_apply_mode: 0,
    oplog_window_seconds: 1800,
    oplog_min_retention_hours: 0,
    startup_oplog_min_retention_hours: 0,
    images_expiry_off: 1,
    images_expire_after_seconds: 0,
    pre_images_none: 1,
    oldest_pre_image_timed_out: 0,
    oldest_pre_image_age_seconds: 0,
    config_verdict_failed: 1,
    window_verdict_failed: 1,
  });

  const steady = await oplogWindow.plan(checkCtx(windowMongo({ ...STEADY, oldestPreImageAgo: 7200 }).db));
  assert.deepEqual(oplogWindow.counts(steady), {
    replica_set_members: 1,
    post_apply_mode: 0,
    oplog_window_seconds: 80 * HOUR - 60,
    oplog_min_retention_hours: 72,
    startup_oplog_min_retention_hours: 72,
    images_expiry_off: 0,
    images_expire_after_seconds: 259200,
    pre_images_none: 0,
    oldest_pre_image_timed_out: 0,
    oldest_pre_image_age_seconds: 7200,
    config_verdict_failed: 0,
    window_verdict_failed: 0,
  });

  const timedOut = await oplogWindow.plan(checkCtx(windowMongo({ ...APPLIED, preImageError: maxTimeExpired() }).db, true));
  const counts = oplogWindow.counts(timedOut);
  assert.deepEqual(
    [counts.post_apply_mode, counts.pre_images_none, counts.oldest_pre_image_timed_out, counts.oldest_pre_image_age_seconds, counts.window_verdict_failed],
    [1, 0, 1, 0, 1],
    "a timed-out read is not 'no pre-images'",
  );
});

test("oplog-window: a multi-member set is reported, not refused, because the check writes nothing", async () => {
  const mongo = windowMongo({ ...SHORT, members: 3 });
  const report = await oplogWindow.plan(checkCtx(mongo.db));
  assert.equal(report.replica_set_members, 3);
  assert.deepEqual(mongo.writes(), []);
});

test("oplog-window: a pre-image stamped a moment after the server clock has age 0, not a negative age", async () => {
  const report = await oplogWindow.plan(checkCtx(windowMongo({ ...SHORT, oldestPreImageAgo: -1 }).db));
  assert.equal(report.pre_images.oldest_age_seconds, 0);
});

test("oplog-window: halts on state it cannot read safely, naming the check, and sends no write", async () => {
  const cases: Array<[Partial<WindowState>, RegExp]> = [
    [{ members: undefined }, /no members; the oplog-window check needs a replica set/],
    [{ minRetentionHours: 1.5 }, /whole number of hours; the oplog-window step halts/],
    [{ expireAfterSeconds: "sometimes" }, /neither "off" nor a positive integer; the oplog-window step halts/],
    [{ localTime: undefined }, /serverStatus has no localTime/],
    [{ oplogFirstAgo: null }, /local\.oplog\.rs returned no entry/],
    [{ ts: () => 1_790_000_000 }, /not a BSON Timestamp/],
    [{ oplogFirstAgo: 10, oplogLastAgo: 20 }, /newest oplog entry is older than the oldest/],
  ];
  for (const [override, message] of cases) {
    const mongo = windowMongo({ ...SHORT, ...override });
    await assert.rejects(oplogWindow.plan(checkCtx(mongo.db)), message, JSON.stringify(Object.keys(override)));
    assert.deepEqual(mongo.writes(), []);
  }
});
