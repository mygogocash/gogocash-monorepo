import assert from "node:assert/strict";

import { BSON, type Document } from "mongodb";

import { purgeIdentityDocuments } from "../../src/steps/purge-identity-documents.ts";
import { APPLY, DRY, EXIT, digestOf, openRs0, rs0Test } from "./harness.ts";

const IDENTITY_FILTER = { $or: [{ id_card: { $exists: true } }, { passport: { $exists: true } }] };
const DUMP = ["--pre-apply-dump", "mongodump/rs0-test/synthetic.archive.gz"];

// Synthetic users only. Values are obviously fake so no scanner mistakes them for real identity numbers.
const SEED: Document[] = [
  { email: "a@example.invalid", id_card: "synthetic-id-card-a", profile: { tags: [1, [2, 3]], score: 1.5 }, createdAt: new Date(0) },
  { email: "b@example.invalid", passport: "" },
  { email: "c@example.invalid", id_card: "", passport: "synthetic-passport-c", points: 10 },
  { email: "d@example.invalid", id_card: null },
  { email: "e@example.invalid", profile: { tags: [] }, createdAt: new Date(1) },
  { email: "f@example.invalid" },
];

function bytes(doc: Document): string {
  return Buffer.from(BSON.serialize(doc)).toString("base64");
}

function without(doc: Document, fields: string[]): Document {
  const copy = { ...doc };
  for (const field of fields) delete copy[field];
  return copy;
}

rs0Test("purge-identity-documents on rs0: a stale digest is refused with no update, a fresh one purges, controls are byte-identical, and a re-plan is empty", async () => {
  const rs0 = await openRs0("opsrun_purge");
  try {
    const users = rs0.db.collection("users");
    await users.insertMany(SEED.map((doc) => ({ ...doc })));

    const dryRun = await rs0.run(["purge-identity-documents", ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
    const stale = digestOf(dryRun.stdout);
    assert.deepEqual(rs0.writesSent(), [], "a dry-run sends no write");
    assert.doesNotMatch(dryRun.stdout + dryRun.stderr, /synthetic-|example\.invalid/, "the dry-run prints no value");

    // A matching document arrives between the dry-run and the apply.
    await users.insertOne({ email: "g@example.invalid", passport: "synthetic-passport-g" });
    const before = await users.find({}).sort({ _id: 1 }).toArray();

    const refused = await rs0.run(["purge-identity-documents", ...APPLY, ...DUMP, "--confirm-plan-digest", stale]);
    assert.equal(refused.code, EXIT.DIGEST_MISMATCH, refused.stderr);
    assert.deepEqual(rs0.writesSent(), [], "a stale digest sends no update");
    assert.deepEqual(
      (await users.find({}).sort({ _id: 1 }).toArray()).map(bytes),
      before.map(bytes),
      "every document is byte-identical after the refusal",
    );

    const fresh = digestOf(refused.stdout);
    assert.notEqual(fresh, stale);
    const fresher = await purgeIdentityDocuments.plan(rs0.ctx());
    assert.deepEqual(fresher, { ns: `${rs0.database}.users`, unset: ["id_card", "passport"], matched: 5, populated: 3 });

    const applied = await rs0.run(["purge-identity-documents", ...APPLY, ...DUMP, "--confirm-plan-digest", fresh]);
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.deepEqual(rs0.writesSent(), ["update"], "exactly one multi update");
    assert.doesNotMatch(applied.stdout + applied.stderr, /synthetic-|example\.invalid/, "the apply prints no value");
    // The ledger's post counts carry the update's own n beside the empty re-plan.
    assert.match(applied.stdout, /^post_counts: \{"documents_matched":0,"documents_purged":5,"documents_with_values":0,"pre_apply_dump_documents_identity_fields":5\}$/m);

    assert.equal(await users.countDocuments(IDENTITY_FILTER), 0);
    const after = await users.find({}).sort({ _id: 1 }).toArray();
    assert.equal(after.length, before.length);
    for (const [index, original] of before.entries()) {
      const carried = "id_card" in original || "passport" in original;
      assert.equal(
        bytes(after[index]!),
        bytes(carried ? without(original, ["id_card", "passport"]) : original),
        `${original.email as string}: ${carried ? "only the two fields removed" : "untouched control byte-identical"}`,
      );
    }

    const replan = await purgeIdentityDocuments.plan(rs0.ctx());
    assert.deepEqual(purgeIdentityDocuments.counts(replan), { documents_matched: 0, documents_with_values: 0 });
  } finally {
    await rs0.close();
  }
});

async function seeded(prefix: string) {
  const rs0 = await openRs0(prefix);
  const users = rs0.db.collection("users");
  await users.insertMany(SEED.map((doc) => ({ ...doc })));
  const dryRun = await rs0.run(["purge-identity-documents", ...DRY, ...DUMP]);
  assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
  return { rs0, users, digest: digestOf(dryRun.stdout) };
}

rs0Test("purge-identity-documents on rs0: a document that gains a field between the plan and the update is purged too, and verify fails with both counts", async () => {
  const { rs0, users, digest } = await seeded("opsrun_purge_race");
  try {
    const applied = await rs0.run(["purge-identity-documents", ...APPLY, ...DUMP, "--confirm-plan-digest", digest], {
      beforeSend: async (command) => {
        if (command === "update") await users.insertOne({ email: "h@example.invalid", passport: "synthetic-passport-h" });
      },
    });
    assert.equal(applied.code, EXIT.VERIFY_FAILED, applied.stderr);
    assert.match(applied.stderr, /the update purged 5 documents but the approved plan matched 4; /);
    // The document gained its field after the dump, so main() also reports the dump as an incomplete rollback.
    assert.match(applied.stderr, /pre-apply dump part identity-fields: the apply changed 5 documents but the dump holds 4, so the dump is not a complete rollback\.$/m);
    assert.match(applied.stderr, /^ops-run: applied_at: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z \(record it in this run's FAIL ledger entry; the archive rule reads it\)\.$/m);
    assert.doesNotMatch(applied.stdout, /^result: PASS$/m, "no PASS ledger draft");
    assert.equal(await users.countDocuments(IDENTITY_FILTER), 0, "the extra document was purged for real");
    assert.doesNotMatch(applied.stdout + applied.stderr, /synthetic-|example\.invalid/);
  } finally {
    await rs0.close();
  }
});

rs0Test("purge-identity-documents on rs0: app writes to the purged control and to one untouched control during the update do not fail verify", async () => {
  const { rs0, users, digest } = await seeded("opsrun_purge_appwrite");
  try {
    const applied = await rs0.run(["purge-identity-documents", ...APPLY, ...DUMP, "--confirm-plan-digest", digest], {
      beforeSend: async (command) => {
        if (command !== "update") return;
        // The lowest-_id purged document and the lowest-_id untouched one, as the app would touch them.
        await users.updateOne({ email: "a@example.invalid" }, { $set: { lastLoginAt: new Date(2) } });
        await users.updateOne({ email: "e@example.invalid" }, { $set: { lastLoginAt: new Date(3) } });
      },
    });
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.match(applied.stdout, /^verify: PASS$/m);
    assert.match(applied.stdout, /^post_counts: \{"documents_matched":0,"documents_purged":4,"documents_with_values":0,"pre_apply_dump_documents_identity_fields":4\}$/m);
  } finally {
    await rs0.close();
  }
});

rs0Test("purge-identity-documents on rs0: when every untouched control changes, verify reports a control mismatch, not remaining fields", async () => {
  const { rs0, users, digest } = await seeded("opsrun_purge_mismatch");
  try {
    const applied = await rs0.run(["purge-identity-documents", ...APPLY, ...DUMP, "--confirm-plan-digest", digest], {
      beforeSend: async (command) => {
        if (command === "update") await users.updateMany({ $nor: [IDENTITY_FILTER] }, { $set: { lastLoginAt: new Date(4) } });
      },
    });
    assert.equal(applied.code, EXIT.VERIFY_FAILED, applied.stderr);
    assert.match(applied.stderr, /control mismatch: all 2 untouched control documents changed or disappeared after apply/);
    assert.doesNotMatch(applied.stderr, /still carry/);
    assert.equal(await users.countDocuments(IDENTITY_FILTER), 0);
  } finally {
    await rs0.close();
  }
});
