/**
 * #3027 S5: the GoGoTrack retention backfill takes its field-only pre-apply
 * dump on rs0, through the real CLI path, before its first write. The step's
 * own suite (backfill-gototrack-detection-retention.rs0.test.ts) proves the
 * updates; this one proves what the dump holds and when it is taken.
 *
 * Synthetic rows only. Every observation value starts with "synthetic-", so
 * one pattern catches a value that leaks into ops-run's output or the dump
 * metadata.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { BSON, type Document } from "mongodb";

import { APPLY, DRY, EXIT, digestOf, openRs0, rs0Test } from "./harness.ts";

const STEP = "backfill-gototrack-detection-retention";
const COLLECTION = "gogosense_detection_events";
const FIELDS = ["package_name", "url", "notification_text"] as const;
const KEY = "mongodump/rs0-test/gototrack-retention";
const DUMP = ["--pre-apply-dump", KEY];
const DAY_MS = 86_400_000;
/** The retention the rs0 harness configures for its dump directory. */
const RETENTION_DAYS = 30;

/** Legacy rows lack `expires_at`; post-#973 rows carry it. */
function seed(now: number): Document[] {
  const ago = (days: number) => new Date(now - days * DAY_MS);
  const ahead = (days: number) => new Date(now + days * DAY_MS);
  return [
    // Legacy unmatched row past the window: redacted, then stamped already expired.
    { matched: false, package_name: "synthetic-package-a", observed_at: ago(120), createdAt: ago(120) },
    // Legacy unmatched row inside the window with two fields: redacted, then stamped.
    { matched: false, url: "synthetic-url-b", notification_text: "synthetic-text-b", observed_at: ago(10), createdAt: ago(10) },
    // Legacy matched row: activation evidence keeps its field and is stamped only.
    { matched: true, package_name: "synthetic-package-c", observed_at: ago(5), createdAt: ago(5) },
    // Legacy row without observed_at: stamped from createdAt.
    { matched: false, createdAt: ago(20) },
    // Post-#973 unmatched rows still carrying an empty or null field: redacted only.
    { matched: false, notification_text: "", observed_at: ago(1), createdAt: ago(1), expires_at: ahead(89) },
    { matched: false, url: null, observed_at: ago(4), createdAt: ago(4), expires_at: ahead(86) },
    // Rows already in the target state: in neither part.
    { matched: false, observed_at: ago(2), createdAt: ago(2), expires_at: ahead(88) },
    { matched: true, package_name: "synthetic-package-h", observed_at: ago(3), createdAt: ago(3), expires_at: ahead(87) },
  ];
}

/** `_id` plus each of `fields` the document has, which is what a field-only dump keeps. */
function pick(doc: Document, fields: readonly string[]): Document {
  const kept: Document = { _id: doc._id };
  for (const field of fields) if (Object.hasOwn(doc, field)) kept[field] = doc[field];
  return kept;
}

/** A gzipped part file read back as the concatenated BSON documents mongorestore expects after gunzip. */
function bsonDocuments(gz: Buffer): Document[] {
  const raw = gunzipSync(gz);
  const docs: Document[] = [];
  let offset = 0;
  while (offset < raw.length) {
    assert.ok(offset + 4 <= raw.length, "the dump ends inside a BSON length prefix");
    const size = raw.readInt32LE(offset);
    assert.ok(size >= 5 && offset + size <= raw.length, "the dump is a sequence of whole BSON documents");
    docs.push(BSON.deserialize(raw.subarray(offset, offset + size)));
    offset += size;
  }
  return docs;
}

/** `YYYY-MM-DD` of the UTC day of `at`, plus `days`. */
function utcDatePlus(at: Date, days: number): string {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + days)).toISOString().slice(0, 10);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function modeOf(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

rs0Test("backfill-gototrack-detection-retention on rs0: ops-run dumps the redacted fields and the stamped ids, value-free, before its first update", async () => {
  const rs0 = await openRs0("opsrun_retention_dump");
  const admin = rs0.client.db("admin");
  const was = (await admin.command({ getParameter: 1, ttlMonitorEnabled: 1 })).ttlMonitorEnabled as boolean | undefined;
  // The TTL monitor stays off, so the expired row is deleted only by the hook below, after the updates are recorded.
  await admin.command({ setParameter: 1, ttlMonitorEnabled: false });
  try {
    const events = rs0.db.collection(COLLECTION);
    await events.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 });
    await events.insertMany(seed(Date.now()));
    const before = await events.find({}).sort({ _id: 1 }).toArray();

    const expectedRedaction = before
      .filter((doc) => doc.matched === false && FIELDS.some((field) => Object.hasOwn(doc, field)))
      .map((doc) => pick(doc, FIELDS));
    const expectedStamp = before.filter((doc) => !Object.hasOwn(doc, "expires_at")).map((doc) => pick(doc, []));
    assert.equal(expectedRedaction.length, 4, "seed: four unmatched rows carry an observation field");
    assert.equal(expectedStamp.length, 4, "seed: four legacy rows lack expires_at");

    const ns = `${rs0.database}.${COLLECTION}`;
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
    assert.deepEqual(rs0.writesSent(), [], "a dry-run sends no write");
    // The dry-run names what the dump will hold and how long it is kept, since both are bound into the digest.
    assert.match(
      dryRun.stdout,
      new RegExp(`^pre_apply_dump_parts: ${escapeRegExp(`redaction ${ns} [${FIELDS.join(", ")}]; stamp ${ns} [_id only]`)}$`, "m"),
    );
    assert.match(dryRun.stdout, new RegExp(`^pre_apply_dump_retention_days: ${RETENTION_DAYS}$`, "m"));
    const keyDir = join(rs0.dumpDir, KEY);
    await assert.rejects(stat(keyDir), { code: "ENOENT" }, "a dry-run takes no dump");
    const digest = digestOf(dryRun.stdout);

    const start = rs0.calls.length;
    const startedAt = new Date();
    // At the first command after the stamp, record the redacted rows as the
    // updates left them, then delete the expired row as the TTL monitor would,
    // so the run's wait for pending deletions reads zero.
    let updatesSeen = 0;
    let afterUpdates: Document[] | null = null;
    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digest], {
      beforeSend: async (command) => {
        if (command === "update") {
          updatesSeen += 1;
          return;
        }
        if (updatesSeen === 2 && afterUpdates === null) {
          afterUpdates = await events.find({}).sort({ _id: 1 }).toArray();
          await events.deleteMany({ expires_at: { $lt: new Date() } });
        }
      },
    });
    const finishedAt = new Date();
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.deepEqual(rs0.writesSent(), ["update", "update"], "the redaction, then the stamp");
    assert.ok(afterUpdates, "the hook saw a command after the stamp");
    const updated: Document[] = afterUpdates;

    // Only _id plus the fields each redacted row had, with the values it had.
    const redaction = bsonDocuments(await readFile(join(keyDir, "redaction.bson.gz")));
    assert.deepStrictEqual(redaction, expectedRedaction);
    // Only _id, for exactly the rows that lacked expires_at.
    const stamp = bsonDocuments(await readFile(join(keyDir, "stamp.bson.gz")));
    assert.deepStrictEqual(stamp, expectedStamp);

    // The dump is the only copy left of what the redaction removed.
    for (const dumped of redaction) {
      const now = updated.find((doc) => String(doc._id) === String(dumped._id));
      assert.ok(now !== undefined, "a redacted row is still present after the updates");
      assert.deepEqual(FIELDS.filter((field) => Object.hasOwn(now, field)), [], "the redaction removed every observation field");
    }

    const metadataText = await readFile(join(keyDir, "metadata.json"), "utf8");
    const metadata = JSON.parse(metadataText) as Record<string, unknown> & {
      parts: Array<{ name: string; ns: string; fields: string[]; documents: number; file: string; sha256: string; bytes: number }>;
    };
    assert.equal(metadata.format, "ops-run-pre-apply-dump/v1");
    assert.equal(metadata.step_id, STEP);
    assert.equal(metadata.step_version, 1);
    assert.equal(metadata.evidence_key, KEY);
    assert.equal(metadata.environment, "preview");
    assert.equal(metadata.plan_digest, digest);
    assert.equal(metadata.retention_days, RETENTION_DAYS);
    assert.deepEqual(
      metadata.parts.map(({ name, ns, fields, documents, file }) => ({ name, ns, fields, documents, file })),
      [
        { name: "redaction", ns, fields: [...FIELDS], documents: expectedRedaction.length, file: "redaction.bson.gz" },
        { name: "stamp", ns, fields: [], documents: expectedStamp.length, file: "stamp.bson.gz" },
      ],
    );
    for (const part of metadata.parts) {
      const gz = await readFile(join(keyDir, part.file));
      assert.equal(part.bytes, gz.length, `${part.name}: bytes is the file size`);
      assert.equal(part.sha256, createHash("sha256").update(gz).digest("hex"), `${part.name}: sha256 is the file's`);
      assert.equal(await modeOf(join(keyDir, part.file)), 0o600, `${part.name}: the file is 0600`);
    }
    assert.equal(await modeOf(join(keyDir, "metadata.json")), 0o600, "metadata.json is 0600");
    assert.equal(await modeOf(keyDir), 0o700, "the key directory is 0700");
    // The last day of the retention: the dump's UTC date plus the retention minus one; the run may straddle midnight UTC.
    assert.ok(
      [utcDatePlus(startedAt, RETENTION_DAYS - 1), utcDatePlus(finishedAt, RETENTION_DAYS - 1)].includes(metadata.delete_by as string),
      `delete_by is today (UTC) + ${RETENTION_DAYS - 1}: the last day of a ${RETENTION_DAYS}-day retention`,
    );
    assert.match(
      applied.stdout,
      new RegExp(
        `^pre_apply_dump: wrote ${escapeRegExp(KEY)} \\(documents: redaction ${expectedRedaction.length}, stamp ${expectedStamp.length}; ` +
          `delete by the end of ${metadata.delete_by as string} UTC\\)$`,
        "m",
      ),
    );

    // Every dump read precedes the first write, on the target database. The
    // step itself reads with count and aggregate only, so every find is a dump
    // page: one page of rows and one empty page per part.
    const calls = rs0.calls.slice(start);
    const finds = calls.flatMap((call, index) => (call.command === "find" ? [index] : []));
    const updates = calls.flatMap((call, index) => (call.command === "update" ? [index] : []));
    assert.equal(updates.length, 2);
    assert.equal(finds.length, 4, "two pages per part: the rows, then the empty page that ends it");
    assert.ok(Math.max(...finds) < Math.min(...updates), "every dump find comes before the first update");
    assert.ok(finds.every((index) => calls[index]!.database === "target"), "the dump reads only the target database");

    const postLine = /^post_counts: (.*)$/m.exec(applied.stdout);
    assert.ok(postLine, "the ledger draft prints post_counts");
    const post = JSON.parse(postLine[1]!) as Record<string, number>;
    // One dumped count per part, beside the part's applied count, so each can be matched on its own.
    assert.equal(post.pre_apply_dump_documents_redaction, expectedRedaction.length);
    assert.equal(post.pre_apply_dump_documents_stamp, expectedStamp.length);
    assert.equal(post.documents_redacted, expectedRedaction.length);
    assert.equal(post.documents_stamped, expectedStamp.length);
    assert.equal(post.pre_apply_dump_documents, undefined, "no summed count that could hide a gap in one part");
    assert.equal(post.documents_awaiting_deletion, 0);

    const output = dryRun.stdout + dryRun.stderr + applied.stdout + applied.stderr;
    assert.doesNotMatch(output, /synthetic-/, "ops-run prints no observation value");
    assert.doesNotMatch(metadataText, /synthetic-/, "the metadata holds no observation value");
  } finally {
    await admin.command({ setParameter: 1, ttlMonitorEnabled: was ?? true });
    await rs0.close();
  }
});

rs0Test("backfill-gototrack-detection-retention on rs0: _ids of two BSON types halt the dump before any write, so no row is redacted or stamped", async () => {
  const rs0 = await openRs0("opsrun_retention_dump_id_types");
  try {
    const events = rs0.db.collection<Document & { _id: unknown }>(COLLECTION);
    await events.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 });
    const observed = new Date(Date.now() - 10 * DAY_MS);
    // A full page of string _ids, then five ObjectId _ids: paging by `_id > last` after the first page would skip them.
    await events.insertMany(
      Array.from({ length: 1000 }, (_, index) => ({
        _id: `r${String(index).padStart(4, "0")}`,
        matched: false,
        url: `synthetic-url-${index}`,
        observed_at: observed,
        createdAt: observed,
      })),
    );
    await rs0.db
      .collection(COLLECTION)
      .insertMany(Array.from({ length: 5 }, (_, index) => ({ matched: false, url: `synthetic-url-oid-${index}`, observed_at: observed, createdAt: observed })));
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);

    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digestOf(dryRun.stdout)]);
    assert.equal(applied.code, EXIT.UNEXPECTED, applied.stderr);
    assert.match(
      applied.stderr,
      /^ops-run: pre-apply dump failed before any write: PreApplyDumpError \(ID_TYPES\): Part redaction: its _id values have 2 BSON types \(objectId, string\)/m,
    );
    assert.deepEqual(rs0.writesSent(), [], "no update was sent");
    await assert.rejects(stat(join(rs0.dumpDir, KEY)), { code: "ENOENT" }, "the partial key directory was removed");
    assert.equal(await events.countDocuments({ url: { $exists: true } }), 1005, "no row was redacted");
    assert.equal(await events.countDocuments({ expires_at: { $exists: true } }), 0, "no row was stamped");
    assert.doesNotMatch(applied.stdout + applied.stderr, /synthetic-|r0\d{3}/);
  } finally {
    await rs0.close();
  }
});
