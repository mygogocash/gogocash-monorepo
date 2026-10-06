/**
 * #3027 S5: the identity purge takes its field-only pre-apply dump on rs0,
 * through the real CLI path, before its update. The purge's own suite
 * (purge-identity-documents.rs0.test.ts) proves the update; this one proves
 * what the dump holds, where it goes and when it is taken.
 *
 * Synthetic users only: identity values start with "synthetic-" and emails end
 * in example.invalid, so one pattern catches a value in the output.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { BSON, type Document } from "mongodb";

import { APPLY, DRY, DUMP_RETENTION_DAYS, EXIT, digestOf, openRs0, rs0Test } from "./harness.ts";

const STEP = "purge-identity-documents";
const FIELDS = ["id_card", "passport"] as const;
const KEY = "mongodump/rs0-test/identity-dump";
const DUMP = ["--pre-apply-dump", KEY];
const IDENTITY_FILTER = { $or: [{ id_card: { $exists: true } }, { passport: { $exists: true } }] };
/** The retention the rs0 harness configures for its dump directory. */
const RETENTION_DAYS = DUMP_RETENTION_DAYS;

// Five documents carry a field (populated, empty or null); two carry neither.
const SEED: Document[] = [
  { email: "a@example.invalid", id_card: "synthetic-id-card-a", profile: { tags: [1, [2, 3]], score: 1.5 }, createdAt: new Date(0) },
  { email: "b@example.invalid", passport: "" },
  { email: "c@example.invalid", id_card: "", passport: "synthetic-passport-c", points: 10 },
  { email: "d@example.invalid", id_card: null },
  { email: "e@example.invalid", profile: { tags: [] }, createdAt: new Date(1) },
  { email: "f@example.invalid" },
  { email: "g@example.invalid", passport: "synthetic-passport-g", id_card: "synthetic-id-card-g" },
];

function bsonDocuments(gz: Buffer): Document[] {
  const raw = gunzipSync(gz);
  const docs: Document[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const size = raw.readInt32LE(offset);
    assert.ok(size >= 5 && offset + size <= raw.length, "the part is a sequence of whole BSON documents");
    docs.push(BSON.deserialize(raw.subarray(offset, offset + size)));
    offset += size;
  }
  return docs;
}

/** The bytes BSON gives one value, so "byte-equal to the seed" is checked per field, whatever the key order. */
function valueBytes(value: unknown): string {
  return Buffer.from(BSON.serialize({ v: value })).toString("base64");
}

function utcDatePlus(at: Date, days: number): string {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + days)).toISOString().slice(0, 10);
}

rs0Test("purge-identity-documents on rs0: a stale digest takes no dump; a fresh apply dumps only _id and the identity fields, value-free, before the update", async () => {
  const rs0 = await openRs0("opsrun_identity_dump");
  try {
    const users = rs0.db.collection("users");
    await users.insertMany(SEED.slice(0, 6).map((doc) => ({ ...doc })));
    const keyDir = join(rs0.dumpDir, KEY);

    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
    assert.match(dryRun.stdout, new RegExp(`^pre_apply_dump_parts: identity-fields ${rs0.database}\\.users \\[id_card, passport\\]$`, "m"));
    assert.match(dryRun.stdout, new RegExp(`^pre_apply_dump_retention_days: ${RETENTION_DAYS}$`, "m"));
    const stale = digestOf(dryRun.stdout);

    // A fifth matching document arrives, so the dry-run's digest is stale.
    await users.insertOne({ ...SEED[6]! });
    const refused = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", stale]);
    assert.equal(refused.code, EXIT.DIGEST_MISMATCH, refused.stderr);
    assert.deepEqual(rs0.writesSent(), []);
    assert.deepEqual(await readdir(rs0.dumpDir), [], "a stale-digest apply creates no dump directory");

    const before = await users.find({}).sort({ _id: 1 }).toArray();
    const carrying = before.filter((doc) => FIELDS.some((field) => Object.hasOwn(doc, field)));
    assert.equal(carrying.length, 5, "seed: five documents carry id_card or passport");

    const start = rs0.calls.length;
    const startedAt = new Date();
    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digestOf(refused.stdout)]);
    const finishedAt = new Date();
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.deepEqual(rs0.writesSent(), ["update"]);
    assert.match(
      applied.stdout,
      new RegExp(`^pre_apply_dump: wrote ${KEY} \\(documents: identity-fields 5; delete by the end of \\d{4}-\\d{2}-\\d{2} UTC\\)$`, "m"),
    );
    assert.equal(await users.countDocuments(IDENTITY_FILTER), 0, "the purge ran after the dump");

    // Exactly the five carrying documents, each with _id and only the fields it had, byte-equal to the seed.
    const dumped = bsonDocuments(await readFile(join(keyDir, "identity-fields.bson.gz")));
    assert.deepEqual(
      dumped.map((doc) => String(doc._id)),
      carrying.map((doc) => String(doc._id)),
    );
    for (const [index, doc] of dumped.entries()) {
      const original = carrying[index]!;
      const had = FIELDS.filter((field) => Object.hasOwn(original, field));
      assert.deepEqual(Object.keys(doc).sort(), ["_id", ...had].sort(), `${String(doc._id)}: only _id and the fields it had`);
      for (const field of ["_id", ...had]) {
        assert.equal(valueBytes(doc[field]), valueBytes(original[field]), `${String(doc._id)}.${field} is byte-equal to the seed`);
      }
    }

    const metadataText = await readFile(join(keyDir, "metadata.json"), "utf8");
    const metadata = JSON.parse(metadataText) as {
      step_id: string;
      step_version: number;
      evidence_key: string;
      delete_by: string;
      retention_days: number;
      parts: Array<{ name: string; ns: string; fields: string[]; documents: number; file: string; sha256: string; bytes: number }>;
    };
    assert.equal(metadata.step_id, STEP);
    assert.equal(metadata.step_version, 2);
    assert.equal(metadata.evidence_key, KEY);
    assert.equal(metadata.retention_days, RETENTION_DAYS);
    assert.ok(
      [utcDatePlus(startedAt, RETENTION_DAYS - 1), utcDatePlus(finishedAt, RETENTION_DAYS - 1)].includes(metadata.delete_by),
      `delete_by is today (UTC) + ${RETENTION_DAYS - 1}: the last day of a ${RETENTION_DAYS}-day retention`,
    );
    assert.deepEqual(
      metadata.parts.map(({ name, ns, fields, documents, file }) => ({ name, ns, fields, documents, file })),
      [{ name: "identity-fields", ns: `${rs0.database}.users`, fields: [...FIELDS], documents: 5, file: "identity-fields.bson.gz" }],
    );
    const gz = await readFile(join(keyDir, "identity-fields.bson.gz"));
    assert.equal(metadata.parts[0]!.sha256, createHash("sha256").update(gz).digest("hex"));
    assert.equal(metadata.parts[0]!.bytes, gz.length);
    assert.equal((await lstat(keyDir)).mode & 0o777, 0o700);
    assert.equal((await lstat(join(keyDir, "identity-fields.bson.gz"))).mode & 0o777, 0o600);

    // Every dump read precedes the update, on the target database.
    const calls = rs0.calls.slice(start);
    const finds = calls.flatMap((call, index) => (call.command === "find" ? [index] : []));
    const update = calls.findIndex((call) => call.command === "update");
    assert.ok(finds.length >= 2, "the part ends on an empty page");
    assert.ok(update > Math.max(...finds), "every dump find comes before the update");
    assert.ok(finds.every((index) => calls[index]!.database === "target"));

    assert.match(applied.stdout, /^post_counts: \{"documents_matched":0,"documents_purged":5,"documents_with_values":0,"pre_apply_dump_documents_identity_fields":5\}$/m);
    assert.match(applied.stdout, /^applied_at: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/m);
    assert.match(applied.stdout, new RegExp(`to be deleted by the end of ${metadata.delete_by} \\(UTC\\)\\.`));
    assert.match(applied.stdout, new RegExp(`delete by the end of ${metadata.delete_by} UTC\\)$`, "m"));

    const output = dryRun.stdout + dryRun.stderr + refused.stdout + refused.stderr + applied.stdout + applied.stderr;
    assert.doesNotMatch(output, /synthetic-/, "ops-run prints no identity value");
    assert.doesNotMatch(output, /example\.invalid/, "ops-run prints no email");
    assert.doesNotMatch(metadataText, /synthetic-|example\.invalid/, "the metadata holds no value");
  } finally {
    await rs0.close();
  }
});

rs0Test("purge-identity-documents on rs0: the dump reads pages of 1000 documents, so 1050 carrying users take three finds", async () => {
  const rs0 = await openRs0("opsrun_identity_dump_pages");
  try {
    const users = rs0.db.collection("users");
    await users.insertMany(
      Array.from({ length: 1050 }, (_, index) => ({ email: `u${index}@example.invalid`, id_card: `synthetic-id-card-${index}` })),
    );
    await users.insertOne({ email: "control@example.invalid" });
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);

    const start = rs0.calls.length;
    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digestOf(dryRun.stdout)]);
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    // 1000, then 50, then the empty page that ends the part. Without batchSize the server stops a first batch at 101.
    assert.equal(rs0.calls.slice(start).filter((call) => call.command === "find").length, 3);
    const dumped = bsonDocuments(await readFile(join(rs0.dumpDir, KEY, "identity-fields.bson.gz")));
    assert.equal(dumped.length, 1050);
    assert.equal(new Set(dumped.map((doc) => String(doc._id))).size, 1050, "no document is dumped twice");
    assert.ok(dumped.every((doc) => Object.keys(doc).join(",") === "_id,id_card"));
    assert.match(applied.stdout, /^post_counts: \{"documents_matched":0,"documents_purged":1050,"documents_with_values":0,"pre_apply_dump_documents_identity_fields":1050\}$/m);
    assert.doesNotMatch(applied.stdout + applied.stderr, /synthetic-|example\.invalid/);
  } finally {
    await rs0.close();
  }
});

rs0Test("purge-identity-documents on rs0: _ids of two BSON types halt the dump before any write, so no value is destroyed that the dump does not hold", async () => {
  const rs0 = await openRs0("opsrun_identity_dump_id_types");
  try {
    const users = rs0.db.collection("users");
    // A full page of ObjectId _ids, then one Date _id: paging by `_id > last` after the first page would skip it.
    await users.insertMany(
      Array.from({ length: 1000 }, (_, index) => ({ email: `u${index}@example.invalid`, id_card: `synthetic-id-card-${index}` })),
    );
    const dateIds = rs0.db.collection<Document & { _id: Date }>("users");
    await dateIds.insertOne({ _id: new Date(0), email: "date@example.invalid", passport: "synthetic-passport-date" });
    await users.insertOne({ email: "control@example.invalid" });
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);

    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digestOf(dryRun.stdout)]);
    assert.equal(applied.code, EXIT.UNEXPECTED, applied.stderr);
    assert.match(
      applied.stderr,
      /^ops-run: pre-apply dump failed before any write: PreApplyDumpError \(ID_TYPES\): Part identity-fields: its _id values have 2 BSON types \(date, objectId\)/m,
    );
    assert.deepEqual(rs0.writesSent(), [], "no update was sent");
    await assert.rejects(stat(join(rs0.dumpDir, KEY)), { code: "ENOENT" }, "the partial key directory was removed");
    assert.equal(await users.countDocuments(IDENTITY_FILTER), 1001, "every value is still in place");
    assert.equal((await dateIds.findOne({ _id: new Date(0) }))?.passport, "synthetic-passport-date");
    assert.doesNotMatch(applied.stdout + applied.stderr, /synthetic-|example\.invalid|1970-01-01/);
  } finally {
    await rs0.close();
  }
});
