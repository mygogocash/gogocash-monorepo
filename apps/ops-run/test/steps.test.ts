import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { imagesOff } from "../src/steps/images-off.ts";
import { imagesOn } from "../src/steps/images-on.ts";
import { oplogRetention } from "../src/steps/oplog-retention.ts";
import { purgeIdentityDocuments } from "../src/steps/purge-identity-documents.ts";
import type { CommandDocument, CommandReply, DatabaseName, OpsDb, StepContext } from "../src/types.ts";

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
