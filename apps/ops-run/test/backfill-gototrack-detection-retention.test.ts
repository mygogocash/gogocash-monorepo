import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  backfillGototrackDetectionRetention as step,
  loadRetentionManifest,
} from "../src/steps/backfill-gototrack-detection-retention.ts";
import type { CommandDocument, CommandReply, DatabaseName, OpsDb, StepContext } from "../src/types.ts";

// The steps.test.ts helpers are not exported, so this file carries its own
// fake. Writes are spelled out rather than imported from commands.ts, so a
// widened allowlist there cannot quietly widen what these tests accept.
const WRITES = new Set(["collMod", "update", "replSetResizeOplog", "setClusterParameter"]);

type Doc = Record<string, unknown>;

interface Sent {
  database: DatabaseName;
  name: string;
  doc: CommandDocument;
}

const DAY = 86_400_000;
const RETENTION_MS = 90 * DAY;
/** The fake server clock: `$$NOW` evaluates to this. */
const NOW = new Date(Date.UTC(2026, 9, 3, 12, 0, 0));
const NS = "gogosense_detection_events";
const QUALIFIED = `gogocash.${NS}`;
const FIELDS = ["package_name", "url", "notification_text"];

const MANIFEST = {
  ns: NS,
  retention_ms: RETENTION_MS,
  redaction: {
    filter: {
      matched: false,
      $or: [{ package_name: { $exists: true } }, { url: { $exists: true } }, { notification_text: { $exists: true } }],
    },
    unset: FIELDS,
  },
  stamp: {
    filter: { expires_at: { $exists: false } },
    pipeline: [{ $set: { expires_at: { $add: [{ $ifNull: ["$observed_at", "$createdAt"] }, RETENTION_MS] } } }],
  },
};
const REDACTION_FILTER = MANIFEST.redaction.filter;
const STAMP_FILTER = MANIFEST.stamp.filter;
const OBSERVATION_TIME = { $ifNull: ["$observed_at", "$createdAt"] };
const EXPIRED_QUERY = {
  $and: [
    STAMP_FILTER,
    {
      $expr: {
        $and: [
          { $eq: [{ $type: OBSERVATION_TIME }, "date"] },
          {
            $lt: [
              OBSERVATION_TIME,
              { $subtract: [{ $dateTrunc: { date: "$$NOW", unit: "day", timezone: "UTC" } }, RETENTION_MS] },
            ],
          },
        ],
      },
    },
  ],
};
const WITHOUT_OBSERVATION_QUERY = { $and: [STAMP_FILTER, { observed_at: null }, { createdAt: null }] };
const UNTOUCHED_MATCH = {
  $nor: [REDACTION_FILTER, STAMP_FILTER],
  $expr: { $gt: ["$expires_at", { $add: ["$$NOW", 3_600_000] }] },
};

// ---------------------------------------------------------------- a small evaluator for the fake

function typeOf(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (value instanceof Date) return "date";
  if (typeof value === "number") return "double";
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "bool";
  if (Array.isArray(value)) return "array";
  return "object";
}

/** BSON comparison order for the types the fake holds; missing compares as null. */
const RANK: Record<string, number> = { missing: 1, null: 1, double: 2, string: 3, object: 4, array: 5, bool: 6, date: 7 };

function compare(a: unknown, b: unknown): number {
  const order = RANK[typeOf(a)]! - RANK[typeOf(b)]!;
  if (order !== 0 || a === null || a === undefined) return order;
  if (a instanceof Date) return a.getTime() - (b as Date).getTime();
  if (typeof a === "number") return a - (b as number);
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function fingerprintText(doc: Doc): string {
  return JSON.stringify(doc);
}

function evaluate(expr: unknown, doc: Doc): unknown {
  if (typeof expr === "string") {
    if (expr === "$$NOW") return NOW;
    if (expr === "$$ROOT") return doc;
    if (expr.startsWith("$")) return doc[expr.slice(1)];
    return expr;
  }
  if (expr === null || typeof expr !== "object" || Array.isArray(expr) || expr instanceof Date) return expr;
  const [op, arg] = Object.entries(expr)[0]!;
  const args = Array.isArray(arg) ? arg.map((item) => evaluate(item, doc)) : [];
  switch (op) {
    case "$ifNull":
      return args.find((value) => value !== null && value !== undefined) ?? args.at(-1);
    case "$add":
    case "$subtract": {
      const [left, right] = args;
      if (left === null || left === undefined || right === null || right === undefined) return null;
      const sign = op === "$add" ? 1 : -1;
      return new Date((left as Date).getTime() + sign * (right as number));
    }
    case "$dateTrunc": {
      const { date, unit, timezone } = arg as { date: unknown; unit: string; timezone: string };
      assert.equal(unit, "day");
      assert.equal(timezone, "UTC");
      const time = (evaluate(date, doc) as Date).getTime();
      return new Date(time - (time % DAY));
    }
    case "$lt":
      return compare(args[0], args[1]) < 0;
    case "$gt":
      return compare(args[0], args[1]) > 0;
    case "$eq":
      return compare(args[0], args[1]) === 0;
    case "$ne":
      return compare(args[0], args[1]) !== 0;
    case "$and":
      return args.every(Boolean);
    case "$or":
      return args.some(Boolean);
    case "$type":
      return typeOf(evaluate(arg, doc));
    case "$bsonSize":
      return fingerprintText(evaluate(arg, doc) as Doc).length;
    case "$toHashedIndexKey":
      return createHash("sha256").update(fingerprintText(evaluate(arg, doc) as Doc)).digest("hex");
    default:
      throw new Error(`fake has no ${op} expression`);
  }
}

/** Just enough of the query language for the manifest and the step: $and, $or, $nor, $expr, $exists, $lt, null and equality. */
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === "$and") return (condition as Doc[]).every((branch) => matches(doc, branch));
    if (key === "$or") return (condition as Doc[]).some((branch) => matches(doc, branch));
    if (key === "$nor") return !(condition as Doc[]).some((branch) => matches(doc, branch));
    if (key === "$expr") return evaluate(condition, doc) === true;
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      const ops = condition as { $exists?: boolean; $lt?: unknown };
      // As in MongoDB, $lt matches only values of the operand's type, so a null or missing deadline never matches a date.
      if (Object.keys(ops).join(",") === "$lt") return typeOf(doc[key]) === typeOf(ops.$lt) && compare(doc[key], ops.$lt) < 0;
      assert.deepEqual(Object.keys(ops), ["$exists"], "fake supports $exists and $lt only");
      return Object.hasOwn(doc, key) === ops.$exists;
    }
    if (condition === null) return doc[key] === null || doc[key] === undefined;
    return compare(doc[key], condition) === 0 && typeOf(doc[key]) === typeOf(condition);
  });
}

function without(doc: Doc, fields: readonly string[]): Doc {
  return Object.fromEntries(Object.entries(doc).filter(([key]) => !fields.includes(key)));
}

// ---------------------------------------------------------------- the fake database

const at = (iso: string) => new Date(iso);

/**
 * e1, e4 and e8 are unmatched and carry an observation field (3 to redact).
 * e1, e2, e4 and e6 have no expires_at (4 to stamp); e1 and e4 expired before
 * the UTC day start minus 90 days (2); e6 has no observation time (1).
 * e3, e5 and e9 are the untouched controls; e7 expires within the hour, so it
 * is never one.
 */
const SEED: Doc[] = [
  { _id: "e1", user_id: "u1", matched: false, package_name: "synthetic-pkg-1", observed_at: at("2026-06-01T00:00:00Z"), createdAt: at("2026-06-01T00:00:00Z") },
  { _id: "e2", user_id: "u2", matched: true, url: "synthetic-url-2", observed_at: at("2026-08-01T00:00:00Z") },
  { _id: "e3", user_id: "u3", matched: true, package_name: "synthetic-pkg-3", observed_at: at("2026-09-01T00:00:00Z"), expires_at: at("2026-11-30T00:00:00Z") },
  { _id: "e4", user_id: "u4", matched: false, notification_text: "synthetic-note-4", createdAt: at("2026-06-15T00:00:00Z") },
  { _id: "e5", user_id: "u5", matched: false, observed_at: at("2026-10-01T00:00:00Z"), expires_at: at("2026-12-30T00:00:00Z") },
  { _id: "e6", user_id: "u6", matched: false },
  { _id: "e7", user_id: "u7", matched: true, observed_at: at("2026-07-05T12:00:00Z"), expires_at: at("2026-10-03T12:30:00Z") },
  { _id: "e8", user_id: "u8", matched: false, url: "synthetic-url-8", observed_at: at("2026-09-20T00:00:00Z"), expires_at: at("2026-12-19T00:00:00Z") },
  { _id: "e9", user_id: "u9", matched: true, observed_at: at("2026-09-25T00:00:00Z"), expires_at: at("2026-12-24T00:00:00Z") },
];

function seed(): Doc[] {
  return SEED.map((doc) => ({ ...doc }));
}

type Which = "redaction" | "stamp";

interface FakeOptions {
  /** A fixed reply instead of applying the update. */
  replies?: Partial<Record<Which, CommandReply>>;
  /** A fixed first batch for every `$count` aggregate. */
  countBatch?: Doc[];
  /** Leaves one document out of an update, as a server that missed it would. */
  skip?: Partial<Record<Which, string>>;
  /** Runs on the live documents just before an update applies, to stand in for a concurrent app write. */
  beforeUpdate?: (docs: Doc[], which: Which) => void;
  /** Deletes stamped documents whose expires_at has passed, as the TTL monitor does. */
  ttlAfterStamp?: boolean;
  /** A fixed `hello` reply instead of one whose `localTime` is NOW. */
  hello?: CommandReply;
}

function fakeMongo(docs: Doc[] = seed(), options: FakeOptions = {}) {
  const sent: Sent[] = [];
  const replies: string[] = [];
  const handlers: Record<string, (doc: CommandDocument) => CommandReply> = {
    hello: () => options.hello ?? { ok: 1, isWritablePrimary: true, localTime: NOW },
    count: (doc) => {
      assert.equal(doc.count, NS);
      return { ok: 1, n: docs.filter((row) => matches(row, doc.query as Doc)).length };
    },
    aggregate: (doc) => {
      assert.equal(doc.aggregate, NS);
      const counting = (doc.pipeline as Doc[]).some((stage) => "$count" in stage);
      if (counting && options.countBatch) return { ok: 1, cursor: { id: 0, ns: `gogocash.${NS}`, firstBatch: options.countBatch } };
      let rows = docs.map((row) => ({ ...row }));
      for (const stage of doc.pipeline as Doc[]) {
        const [op, arg] = Object.entries(stage)[0]!;
        if (op === "$match") rows = rows.filter((row) => matches(row, arg as Doc));
        else if (op === "$sort") rows.sort((a, b) => String(a._id).localeCompare(String(b._id)));
        else if (op === "$limit") rows = rows.slice(0, arg as number);
        else if (op === "$count") rows = rows.length === 0 ? [] : [{ [arg as string]: rows.length }];
        else if (op === "$unset") rows = rows.map((row) => without(row, arg as string[]));
        else if (op === "$project") {
          rows = rows.map((row) =>
            Object.fromEntries(
              Object.entries(arg as Doc).map(([key, value]) => [key, value === 1 ? row[key] : evaluate(value, row)]),
            ),
          );
        } else throw new Error(`fake aggregate has no ${op} stage`);
      }
      replies.push(JSON.stringify(rows));
      return { ok: 1, cursor: { id: 0, ns: `gogocash.${NS}`, firstBatch: rows } };
    },
    update: (doc) => {
      assert.equal(doc.update, NS);
      const [statement] = doc.updates as Array<{ q: Doc; u: unknown }>;
      const which: Which = Array.isArray(statement!.u) ? "stamp" : "redaction";
      const fixed = options.replies?.[which];
      if (fixed) return fixed;
      options.beforeUpdate?.(docs, which);
      let n = 0;
      for (const row of docs) {
        if (!matches(row, statement!.q)) continue;
        n += 1;
        if (row._id === options.skip?.[which]) continue;
        if (which === "redaction") {
          for (const field of Object.keys((statement!.u as { $unset: Doc }).$unset)) delete row[field];
        } else {
          for (const stage of statement!.u as Array<{ $set: Doc }>) {
            for (const [field, expr] of Object.entries(stage.$set)) row[field] = evaluate(expr, row);
          }
        }
      }
      if (which === "stamp" && options.ttlAfterStamp) {
        const survivors = docs.filter((row) => !(row.expires_at instanceof Date && row.expires_at < NOW));
        docs.splice(0, docs.length, ...survivors);
      }
      return { ok: 1, n, nModified: n };
    },
  };
  const db: OpsDb = {
    async command(database, doc) {
      const name = Object.keys(doc)[0] ?? "";
      sent.push({ database, name, doc: structuredClone(doc) });
      const handler = handlers[name];
      if (!handler) throw new Error(`fake has no handler for ${name}`);
      assert.equal(database, "target");
      return handler(doc);
    },
  };
  return { db, sent, docs, replies, writes: () => sent.filter((entry) => WRITES.has(entry.name)) };
}

function ctxFor(db: OpsDb, mode: StepContext["mode"] = "dry-run"): StepContext {
  return { db, database: "gogocash", mode };
}

async function applied(mongo: ReturnType<typeof fakeMongo>) {
  const plan = await step.plan(ctxFor(mongo.db));
  await step.apply(ctxFor(mongo.db, "apply"), plan);
  return plan;
}

const EXPECTED_PLAN = {
  ns: QUALIFIED,
  retention_days: 90,
  redact_fields: FIELDS,
  redaction_matched: 3,
  stamp_matched: 4,
  stamp_expired_by_day_start: 2,
  stamp_without_observation_time: 1,
};

const REDACTION_WRITE = {
  update: NS,
  updates: [{ q: REDACTION_FILTER, u: { $unset: { package_name: "", url: "", notification_text: "" } }, multi: true }],
  ordered: true,
  writeConcern: { w: "majority" },
};
const STAMP_WRITE = {
  update: NS,
  updates: [{ q: STAMP_FILTER, u: MANIFEST.stamp.pipeline, multi: true }],
  ordered: true,
  writeConcern: { w: "majority" },
};

// ---------------------------------------------------------------- definition and manifest

test("retention: the step is irreversible-flagged, its inputs are the manifest file and its dump parts come from it", () => {
  const file = JSON.parse(
    readFileSync(new URL("../manifests/backfill-gototrack-detection-retention.json", import.meta.url), "utf8"),
  ) as unknown;
  assert.deepEqual(file, MANIFEST, "the manifest file holds exactly the reviewed manifest");
  assert.equal(step.id, "backfill-gototrack-detection-retention");
  assert.equal(step.version, 1);
  assert.equal(step.requiresPreApplyDump, true);
  assert.deepEqual(step.inputs, file);
  assert.deepEqual(step.preApplyDump, [
    { name: "redaction", ns: NS, filter: REDACTION_FILTER, fields: FIELDS },
    { name: "stamp", ns: NS, filter: STAMP_FILTER, fields: [] },
  ]);
});

test("retention: loadRetentionManifest accepts the reviewed manifest and refuses every malformed variant", () => {
  assert.deepEqual(loadRetentionManifest(structuredClone(MANIFEST)), MANIFEST);
  const variant = (change: (manifest: Doc) => void): unknown => {
    const copy = structuredClone(MANIFEST) as unknown as Doc;
    change(copy);
    return copy;
  };
  const refused: Array<[string, unknown, RegExp]> = [
    ["null", null, /exactly ns, retention_ms, redaction and stamp/],
    ["an extra key", variant((m) => (m.total = true)), /exactly ns, retention_ms, redaction and stamp/],
    ["a missing key", variant((m) => delete m.stamp), /exactly ns, retention_ms, redaction and stamp/],
    ["an extra redaction key", variant((m) => ((m.redaction as Doc).pipeline = [])), /redaction must have exactly filter and unset/],
    ["an extra stamp key", variant((m) => ((m.stamp as Doc).unset = [])), /stamp must have exactly filter and pipeline/],
    ["a system ns", variant((m) => (m.ns = "system.views")), /plain, non-system collection name/],
    ["a non-plain ns", variant((m) => (m.ns = "events$x")), /plain, non-system collection name/],
    ["a non-string ns", variant((m) => (m.ns = 7)), /plain, non-system collection name/],
    ["a dotted unset name", variant((m) => ((m.redaction as Doc).unset = ["profile.url"])), /top-level field names/],
    ["an operator unset name", variant((m) => ((m.redaction as Doc).unset = ["$url"])), /top-level field names/],
    ["an empty unset list", variant((m) => ((m.redaction as Doc).unset = [])), /top-level field names/],
    ["an empty redaction filter", variant((m) => ((m.redaction as Doc).filter = {})), /redaction filter must be a non-empty object/],
    ["an array redaction filter", variant((m) => ((m.redaction as Doc).filter = [])), /redaction filter must be a non-empty object/],
    ["an empty stamp filter", variant((m) => ((m.stamp as Doc).filter = {})), /stamp filter must be a non-empty object/],
    ["a fractional retention", variant((m) => (m.retention_ms = RETENTION_MS + 0.5)), /whole number of days/],
    ["a retention of part of a day", variant((m) => (m.retention_ms = RETENTION_MS + 1)), /whole number of days/],
    ["a zero retention", variant((m) => (m.retention_ms = 0)), /whole number of days/],
    [
      "an $add operand other than retention_ms",
      variant((m) => ((m.stamp as Doc).pipeline = [{ $set: { expires_at: { $add: [OBSERVATION_TIME, RETENTION_MS + DAY] } } }])),
      /\$add.*retention_ms/,
    ],
    [
      "an $add from the clock rather than the observation",
      variant((m) => ((m.stamp as Doc).pipeline = [{ $set: { expires_at: { $add: ["$$NOW", RETENTION_MS] } } }])),
      /\$add.*retention_ms/,
    ],
    [
      "a second pipeline stage",
      variant((m) => ((m.stamp as Doc).pipeline = [...MANIFEST.stamp.pipeline, { $unset: ["url"] }])),
      /\$add.*retention_ms/,
    ],
  ];
  for (const [label, raw, message] of refused) {
    assert.throws(() => loadRetentionManifest(raw), message, label);
  }
});

// ---------------------------------------------------------------- plan

// The count command has no $$NOW on MongoDB 8.0 (Location51144, "Builtin
// variable '$$NOW' is not available"), so the one server-clock count is an
// aggregate that returns nothing but the count.
const EXPIRED_COUNT = { aggregate: NS, pipeline: [{ $match: EXPIRED_QUERY }, { $count: "n" }], cursor: {} };

test("retention: plan sends only counts, has no total, and counts the stamp's deletions server side", async () => {
  const mongo = fakeMongo();
  const plan = await step.plan(ctxFor(mongo.db));
  assert.deepEqual(plan, EXPECTED_PLAN);
  assert.equal("total" in plan, false, "a total would make every digest stale");
  assert.deepEqual(
    mongo.sent.map(({ database, doc }) => [database, doc]),
    [
      ["target", { count: NS, query: REDACTION_FILTER }],
      ["target", { count: NS, query: STAMP_FILTER }],
      ["target", EXPIRED_COUNT],
      ["target", { count: NS, query: WITHOUT_OBSERVATION_QUERY }],
    ],
  );
  for (const { doc } of mongo.sent.filter(({ name }) => name === "count")) {
    assert.notDeepEqual(doc.query, {}, "no count of the whole collection");
  }
  assert.deepEqual(step.counts(plan), {
    documents_to_redact: 3,
    documents_to_stamp: 4,
    documents_expired_on_stamp: 2,
    documents_without_observation_time: 1,
  });
});

test("retention: the expired count uses the server clock truncated to the UTC day, and never counts a row the stamp leaves null", async () => {
  const mongo = fakeMongo();
  await step.plan(ctxFor(mongo.db));
  assert.equal(mongo.sent[2]!.name, "aggregate");
  const expired = JSON.stringify(mongo.sent[2]!.doc);
  assert.match(expired, /"\$\$NOW"/);
  assert.match(expired, /"\$dateTrunc":\{"date":"\$\$NOW","unit":"day","timezone":"UTC"\}/);

  // The cutoff is 2026-07-05T00:00Z: one millisecond before it counts, the
  // cutoff itself does not, and neither does a row that expires later today,
  // so a dry-run and an apply on the same UTC day agree.
  const edge = fakeMongo([
    { _id: "a", matched: true, observed_at: at("2026-07-04T23:59:59.999Z") },
    { _id: "b", matched: true, observed_at: at("2026-07-05T00:00:00Z") },
    { _id: "c", matched: true, observed_at: at("2026-07-05T11:00:00Z") },
    { _id: "d", matched: true, observed_at: null, createdAt: at("2026-01-01T00:00:00Z") },
    { _id: "e", matched: true, observed_at: null, createdAt: null },
    { _id: "f", matched: true },
  ]);
  const plan = await step.plan(ctxFor(edge.db));
  assert.equal(plan.stamp_matched, 6);
  assert.equal(plan.stamp_expired_by_day_start, 2, "a and d (createdAt stands in for a null observed_at)");
  assert.equal(plan.stamp_without_observation_time, 2, "e and f: the stamp writes null and TTL never deletes them");

  // $count emits no document when nothing matches, which is a count of 0;
  // anything but one document holding only a usable n halts the plan.
  const none = fakeMongo(seed(), { countBatch: [] });
  assert.equal((await step.plan(ctxFor(none.db))).stamp_expired_by_day_start, 0);
  for (const batch of [[{ n: -1 }], [{ n: 1.5 }], [{ n: "2" }], [{ n: 2, observed_at: 1 }], [{ n: 1 }, { n: 1 }]]) {
    const bad = fakeMongo(seed(), { countBatch: batch });
    await assert.rejects(step.plan(ctxFor(bad.db)), /count for rows the stamp expires returned no usable n/, JSON.stringify(batch));
  }
});

// ---------------------------------------------------------------- apply

test("retention: apply sends the redaction and then the stamp, each one multi update with majority write concern", async () => {
  const mongo = fakeMongo();
  await applied(mongo);
  assert.deepEqual(
    mongo.writes().map(({ database, doc }) => [database, doc]),
    [
      ["target", REDACTION_WRITE],
      ["target", STAMP_WRITE],
    ],
  );
});

test("retention: an empty plan sends no write, and with nothing to redact only the stamp is sent", async () => {
  const done = fakeMongo(
    seed()
      .map((row) => (row.matched === false ? without(row, FIELDS) : row))
      .map((row) => ({ expires_at: at("2026-12-01T00:00:00Z"), ...row })),
  );
  const empty = await applied(done);
  assert.deepEqual(step.counts(empty), {
    documents_to_redact: 0,
    documents_to_stamp: 0,
    documents_expired_on_stamp: 0,
    documents_without_observation_time: 0,
  });
  assert.deepEqual(done.writes(), []);
  assert.deepEqual(step.appliedCounts?.(empty), { documents_redacted: 0, documents_stamped: 0 });
  assert.deepEqual(await step.verify(ctxFor(done.db), empty), { ok: true, reasons: [] });

  const stampOnly = fakeMongo(seed().map((row) => (row.matched === false ? without(row, FIELDS) : row)));
  const plan = await applied(stampOnly);
  assert.equal(plan.redaction_matched, 0);
  assert.deepEqual(
    stampOnly.writes().map(({ doc }) => doc),
    [STAMP_WRITE],
  );
  assert.deepEqual(step.appliedCounts?.(plan), { documents_redacted: 0, documents_stamped: 4 });
});

test("retention: write errors reject with their codes only, and a failed redaction sends no stamp", async () => {
  const errmsg = "not authorized on gogocash; synthetic-pkg-1";
  const redaction = fakeMongo(seed(), { replies: { redaction: { ok: 1, n: 0, writeErrors: [{ index: 0, code: 13, errmsg }] } } });
  const plan = await step.plan(ctxFor(redaction.db));
  await assert.rejects(step.apply(ctxFor(redaction.db, "apply"), plan), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "The redaction update reported write errors (codes 13).");
    return true;
  });
  assert.deepEqual(
    redaction.writes().map(({ doc }) => doc),
    [REDACTION_WRITE],
    "no stamp after a failed redaction",
  );

  const stamp = fakeMongo(seed(), { replies: { stamp: { ok: 1, n: 0, writeErrors: [{ index: 0, code: 16554, errmsg }] } } });
  await assert.rejects(step.apply(ctxFor(stamp.db, "apply"), await step.plan(ctxFor(stamp.db))), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "The stamp update reported write errors (codes 16554).");
    return true;
  });

  for (const which of ["redaction", "stamp"] as const) {
    const concern = fakeMongo(seed(), { replies: { [which]: { ok: 1, n: 3, writeConcernError: { code: 64, errmsg } } } });
    await assert.rejects(
      step.apply(ctxFor(concern.db, "apply"), await step.plan(ctxFor(concern.db))),
      new RegExp(`^Error: The ${which} update reported a write concern error\\.$`),
    );
    for (const reply of [{ ok: 1 }, { ok: 1, n: -1 }, { ok: 1, n: 1.5 }, { ok: 1, n: "3" }]) {
      const unusable = fakeMongo(seed(), { replies: { [which]: reply } });
      await assert.rejects(
        step.apply(ctxFor(unusable.db, "apply"), await step.plan(ctxFor(unusable.db))),
        new RegExp(`the ${which} update returned no usable n`),
        `${which} ${JSON.stringify(reply)}`,
      );
      if (which === "redaction") assert.equal(unusable.writes().length, 1, "no stamp after an unusable redaction reply");
    }
  }
});

// ---------------------------------------------------------------- verify

test("retention: verify passes after apply, only unmatched rows lose the fields, expires_at follows the observation, and a re-plan is empty", async () => {
  const mongo = fakeMongo();
  const plan = await applied(mongo);
  assert.deepEqual(await step.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
  assert.deepEqual(step.appliedCounts?.(plan), { documents_redacted: 3, documents_stamped: 4 });

  const byId = Object.fromEntries(mongo.docs.map((row) => [row._id as string, row]));
  const original = Object.fromEntries(SEED.map((row) => [row._id as string, row]));
  const plus90 = (date: unknown) => new Date((date as Date).getTime() + RETENTION_MS);
  assert.deepEqual(byId.e1, { ...without(original.e1!, FIELDS), expires_at: plus90(original.e1!.observed_at) });
  assert.deepEqual(byId.e2, { ...original.e2, expires_at: plus90(original.e2!.observed_at) }, "a matched row keeps its fields");
  assert.deepEqual(byId.e4, { ...without(original.e4!, FIELDS), expires_at: plus90(original.e4!.createdAt) }, "createdAt stands in");
  assert.deepEqual(byId.e6, { ...original.e6, expires_at: null }, "no observation time: the stamp writes null");
  assert.deepEqual(byId.e8, without(original.e8!, FIELDS));
  for (const id of ["e3", "e5", "e7", "e9"]) assert.deepEqual(byId[id], original[id], `${id} untouched`);

  const replan = await step.plan(ctxFor(mongo.db));
  assert.deepEqual(step.counts(replan), {
    documents_to_redact: 0,
    documents_to_stamp: 0,
    documents_expired_on_stamp: 0,
    documents_without_observation_time: 0,
  });
});

test("retention: verify fails while documents still need the redaction or the stamp", async () => {
  const redaction = fakeMongo(seed(), { skip: { redaction: "e8" } });
  const plan = await applied(redaction);
  assert.deepEqual(await step.verify(ctxFor(redaction.db), plan), {
    ok: false,
    reasons: [`${QUALIFIED}: 1 unmatched documents still carry package_name, url or notification_text.`],
  });

  const stamp = fakeMongo(seed(), { skip: { stamp: "e2" } });
  const stampPlan = await applied(stamp);
  assert.deepEqual(await step.verify(ctxFor(stamp.db), stampPlan), {
    ok: false,
    reasons: [`${QUALIFIED}: 1 documents still lack expires_at.`],
  });
});

test("retention: verify fails with both counts when an update matched more than the approved plan", async () => {
  // A legacy app version writes an unmatched row without expires_at between the plan and the updates.
  const mongo = fakeMongo(seed(), {
    beforeUpdate: (docs, which) => {
      if (which === "redaction") docs.push({ _id: "e10", matched: false, url: "synthetic-url-10", observed_at: at("2026-10-02T00:00:00Z") });
    },
  });
  const plan = await applied(mongo);
  assert.deepEqual(step.appliedCounts?.(plan), { documents_redacted: 4, documents_stamped: 5 });
  assert.deepEqual(await step.verify(ctxFor(mongo.db), plan), {
    ok: false,
    reasons: [
      `${QUALIFIED}: the redaction updated 4 documents but the approved plan matched 3.`,
      `${QUALIFIED}: the stamp updated 5 documents but the approved plan matched 4.`,
    ],
  });
});

test("retention: a redaction control that still carries a field, or a stamp control that still lacks expires_at, fails verify", async () => {
  const carries = fakeMongo(seed(), { skip: { redaction: "e1" } });
  const plan = await applied(carries);
  assert.deepEqual((await step.verify(ctxFor(carries.db), plan)).reasons, [
    `${QUALIFIED}: 1 unmatched documents still carry package_name, url or notification_text.`,
    `${QUALIFIED}: the redaction control document still carries package_name, url or notification_text after apply.`,
  ]);

  const lacks = fakeMongo(seed(), { skip: { stamp: "e1" } });
  const lacksPlan = await applied(lacks);
  assert.deepEqual((await step.verify(ctxFor(lacks.db), lacksPlan)).reasons, [
    `${QUALIFIED}: 1 documents still lack expires_at.`,
    `${QUALIFIED}: the stamp control document still lacks expires_at after apply.`,
  ]);
});

test("retention: a control the TTL monitor deleted after the stamp passes verify, because deletion is the intended outcome", async () => {
  const mongo = fakeMongo(seed(), { ttlAfterStamp: true });
  const plan = await applied(mongo);
  assert.equal(mongo.docs.some((row) => row._id === "e1"), false, "the fake TTL deleted the controls' document");
  assert.deepEqual(await step.verify(ctxFor(mongo.db), plan), { ok: true, reasons: [] });
});

test("retention: untouched controls pass when any one is identical and fail, by count only, when every one changed", async () => {
  const one = fakeMongo(seed(), { beforeUpdate: (docs) => (docs.find((row) => row._id === "e3")!.user_id = "changed") });
  assert.deepEqual(await step.verify(ctxFor(one.db), await applied(one)), { ok: true, reasons: [] });

  for (const change of [
    (docs: Doc[]) => docs.filter((row) => ["e3", "e5", "e9"].includes(row._id as string)).forEach((row) => (row.user_id = "changed")),
    (docs: Doc[]) => docs.splice(0, docs.length, ...docs.filter((row) => !["e3", "e5", "e9"].includes(row._id as string))),
  ]) {
    const mongo = fakeMongo(seed(), { beforeUpdate: (docs, which) => which === "stamp" && change(docs) });
    const result = await step.verify(ctxFor(mongo.db), await applied(mongo));
    assert.deepEqual(result, {
      ok: false,
      reasons: [
        `${QUALIFIED}: control mismatch: all 3 untouched control documents changed or disappeared after apply; an app write to each of them during the update also causes this.`,
      ],
    });
    assert.doesNotMatch(result.reasons.join(" "), /changed"|e3|e5|e9|user_id|still/);
  }

  // e7 expires within the hour, so the TTL could delete it mid-run: it is never a control.
  const single = fakeMongo(
    seed().filter((row) => !["e5", "e9"].includes(row._id as string)),
    { beforeUpdate: (docs) => (docs.find((row) => row._id === "e3")!.user_id = "changed") },
  );
  assert.deepEqual((await step.verify(ctxFor(single.db), await applied(single))).reasons, [
    `${QUALIFIED}: control mismatch: the untouched control document changed or disappeared after apply; an app write to it during the update also causes this.`,
  ]);
});

test("retention: verify without a preceding apply fails closed", async () => {
  const mongo = fakeMongo();
  const plan = await step.plan(ctxFor(mongo.db));
  const result = await step.verify(ctxFor(mongo.db), plan);
  assert.equal(result.ok, false);
  assert.match(result.reasons.join(" "), /No control documents were captured; verify must follow apply in the same run\./);
  assert.throws(() => step.appliedCounts?.(plan), /appliedCounts must follow apply/);
});

test("retention: no command ever returns an observation value", async () => {
  const mongo = fakeMongo();
  const plan = await applied(mongo);
  await step.verify(ctxFor(mongo.db), plan);
  assert.deepEqual([...new Set(mongo.sent.map(({ name }) => name))].sort(), ["aggregate", "count", "update"]);
  const pipelines = mongo.sent.filter((entry) => entry.name === "aggregate").map(({ doc }) => doc.pipeline as Doc[]);
  const fingerprint = { $project: { _id: 1, size: { $bsonSize: "$$ROOT" }, hash: { $toHashedIndexKey: "$$ROOT" } } };
  const carries = {
    $project: {
      _id: 1,
      carries: {
        $or: [
          { $ne: [{ $type: "$package_name" }, "missing"] },
          { $ne: [{ $type: "$url" }, "missing"] },
          { $ne: [{ $type: "$notification_text" }, "missing"] },
        ],
      },
    },
  };
  const stamped = { $project: { _id: 1, stamped: { $ne: [{ $type: "$expires_at" }, "missing"] } } };
  const first = (filter: Doc) => [{ $match: filter }, { $sort: { _id: 1 } }, { $limit: 1 }, { $project: { _id: 1 } }];
  assert.deepEqual(pipelines, [
    // plan: the server-clock count, which returns the count alone.
    EXPIRED_COUNT.pipeline,
    // apply: the two controls by _id only, then up to three untouched controls that the TTL cannot delete mid-run.
    first(REDACTION_FILTER),
    first(STAMP_FILTER),
    [{ $match: UNTOUCHED_MATCH }, { $sort: { _id: 1 } }, { $limit: 3 }, { $unset: FIELDS }, fingerprint],
    // verify: each control on the fields its update touches plus _id, then the first untouched control, which is identical.
    [{ $match: { _id: "e1" } }, carries],
    [{ $match: { _id: "e1" } }, stamped],
    [{ $match: { _id: "e3" } }, { $unset: FIELDS }, fingerprint],
  ]);
  assert.ok(mongo.replies.length > 0);
  for (const reply of mongo.replies) {
    assert.doesNotMatch(reply, /synthetic-|package_name|notification_text|observed_at|createdAt|expires_at|user_id|"url"/);
  }
});

// ---------------------------------------------------------------- pending deletions

const PAST_DEADLINE_COUNT = { count: NS, query: { expires_at: { $lt: NOW } }, readConcern: { level: "majority" } };

test("retention: pendingDeletions reads the server clock once, then counts rows whose deadline is before it, at majority read concern", async () => {
  const mongo = fakeMongo();
  const plan = await applied(mongo);
  const start = mongo.sent.length;
  // After the stamp, e1 and e4 are past their 90 days at NOW; e7 expires later that day, and e6 has a null deadline.
  assert.equal(await step.pendingDeletions!(ctxFor(mongo.db), plan), 2);
  mongo.docs.splice(0, mongo.docs.length, ...mongo.docs.filter((row) => row._id !== "e1"));
  assert.equal(await step.pendingDeletions!(ctxFor(mongo.db), plan), 1, "the next read counts against the same cutoff");
  const sent = mongo.sent.slice(start);
  assert.deepEqual(sent.map(({ name }) => name), ["hello", "count", "count"]);
  assert.deepEqual(sent.slice(1).map(({ doc }) => doc), [PAST_DEADLINE_COUNT, PAST_DEADLINE_COUNT]);
  assert.ok(sent.every(({ database }) => database === "target"));
});

test("retention: pendingDeletions reads zero once the TTL monitor has deleted every row the stamp expired", async () => {
  const mongo = fakeMongo(seed(), { ttlAfterStamp: true });
  const plan = await applied(mongo);
  assert.equal(await step.pendingDeletions!(ctxFor(mongo.db), plan), 0);
});

test("retention: pendingDeletions halts, value-free, on a hello reply without a usable localTime, and sends no count", async () => {
  for (const hello of [{ ok: 1 }, { ok: 1, localTime: "2026-10-03T12:00:00Z" }, { ok: 1, localTime: new Date(Number.NaN) }]) {
    const mongo = fakeMongo(seed(), { hello });
    const plan = await applied(mongo);
    const start = mongo.sent.length;
    await assert.rejects(step.pendingDeletions!(ctxFor(mongo.db), plan), /^Error: hello returned no usable localTime; the retention step halts\.$/);
    assert.deepEqual(mongo.sent.slice(start).map(({ name }) => name), ["hello"]);
  }
});

test("retention: the counts and appliedCounts keys do not overlap", async () => {
  const mongo = fakeMongo();
  const plan = await applied(mongo);
  const planned = Object.keys(step.counts(plan));
  const reported = Object.keys(step.appliedCounts!(plan));
  assert.deepEqual(planned.filter((key) => reported.includes(key)), []);
  assert.deepEqual(reported.sort(), ["documents_redacted", "documents_stamped"]);
});
