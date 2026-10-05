import assert from "node:assert/strict";

import type { MongoClient } from "mongodb";

import type { PreimageStorageReport } from "../../src/steps/preimage-storage.ts";
import { APPLY, DRY, EXIT, digestOf, openRs0, rs0Test } from "./harness.ts";

/** The report the check printed between `plan:` and `counts:`. */
function reportOf(stdout: string): PreimageStorageReport {
  const match = /^plan:\n([\s\S]*?)\ncounts: /m.exec(stdout);
  assert.ok(match, `no report in the check output:\n${stdout}`);
  return JSON.parse(match[1]!) as PreimageStorageReport;
}

/** Every command one check run sends over the suite's two regular collections, with its database. */
const CHECK_READS = [
  { database: "admin", command: "replSetGetStatus" },
  { database: "admin", command: "serverStatus" },
  { database: "target", command: "dbStats" },
  { database: "local", command: "aggregate" },
  { database: "target", command: "listCollections" },
  { database: "target", command: "aggregate" },
  { database: "target", command: "aggregate" },
];

/** Pre-images the server's purging job has deleted so far, read outside ops-run. */
async function preImagesPurged(client: MongoClient): Promise<number> {
  const status = await client.db("admin").command({ serverStatus: 1 });
  return Number(status.changeStreamPreImages?.purgingJob?.docsDeleted ?? 0);
}

const DOCUMENTS = 20;
/** A document value the suite writes; it must never reach the output. */
const CANARY = "canary.person@example.invalid";

rs0Test("preimage-storage on rs0: a baseline, images-on and a sample of writes, then --post-apply, record a measurable pre-image and oplog delta, with reads only", async () => {
  const rs0 = await openRs0("opsrun_storage");
  try {
    await rs0.db.createCollection("users");
    await rs0.db.createCollection("offers");
    // Skipped kinds: the server refuses images on both, so neither is measured.
    await rs0.db.createCollection("active_users", { viewOn: "users", pipeline: [] });
    await rs0.db.createCollection("metrics", { timeseries: { timeField: "t" } });
    const users = rs0.db.collection("users");
    const offers = rs0.db.collection("offers");
    await users.insertMany(Array.from({ length: DOCUMENTS }, (_, seq) => ({ seq, email: CANARY, pad: "x".repeat(200) })));
    await offers.insertMany(Array.from({ length: DOCUMENTS }, (_, seq) => ({ seq, title: CANARY })));

    // 1. The baseline, before images-on.
    const baselineRun = await rs0.run(["preimage-storage", ...DRY]);
    assert.equal(baselineRun.code, EXIT.OK, baselineRun.stderr);
    assert.match(baselineRun.stdout, /^check: PASS$/m);
    assert.deepEqual(rs0.calls, CHECK_READS);
    assert.deepEqual(rs0.writesSent(), []);
    const baseline = reportOf(baselineRun.stdout);
    assert.equal(baseline.mode, "baseline");
    assert.equal(baseline.replica_set_members, 1);
    assert.deepEqual(baseline.database, {
      name: rs0.database,
      data_bytes: baseline.database.data_bytes,
      eligible: 2,
      with_images: 0,
    });
    assert.ok(baseline.database.data_bytes > 0);
    assert.deepEqual(
      baseline.collections.map(({ name, images_enabled, documents }) => [name, images_enabled, documents]),
      [
        ["offers", false, DOCUMENTS],
        ["users", false, DOCUMENTS],
      ],
    );
    for (const collection of baseline.collections) {
      assert.ok(collection.avg_obj_bytes > 0 && collection.data_bytes > 0 && collection.storage_bytes > 0, collection.name);
    }
    const usersBefore = baseline.collections.find((entry) => entry.name === "users")!;
    assert.ok(usersBefore.avg_obj_bytes > 200, "the padded documents are over 200 bytes each");
    assert.ok(baseline.filesystem.total_bytes > 0 && baseline.filesystem.used_bytes > 0);
    assert.equal(baseline.filesystem.headroom_bytes, baseline.filesystem.total_bytes - baseline.filesystem.used_bytes);
    assert.ok(baseline.oplog.max_size_bytes > 0 && baseline.oplog.size_bytes > 0 && baseline.oplog.storage_bytes > 0);

    // 2. The collMod, through ops-run's own images-on.
    const dry = await rs0.run(["images-on", ...DRY]);
    assert.equal(dry.code, EXIT.OK, dry.stderr);
    const applied = await rs0.run(["images-on", ...APPLY, "--confirm-plan-digest", digestOf(dry.stdout)]);
    assert.equal(applied.code, EXIT.OK, applied.stderr);

    // 3. A sample of writes: each update, replace and delete stores one pre-image.
    const purgedBefore = await preImagesPurged(rs0.client);
    const updated = await users.updateMany({}, { $set: { step: "updated" } });
    assert.equal(updated.modifiedCount, DOCUMENTS);
    await offers.replaceOne({ seq: 0 }, { seq: 0, title: `replaced.${CANARY}` });
    await offers.deleteOne({ seq: 1 });
    const written = DOCUMENTS + 2;

    // 4. The run after images-on and the writes.
    const callsBefore = rs0.calls.length;
    const writesBefore = rs0.writesSent().length;
    const postRun = await rs0.run(["preimage-storage", ...DRY, "--post-apply"]);
    assert.equal(postRun.code, EXIT.OK, postRun.stderr);
    assert.match(postRun.stdout, /^check: PASS$/m);
    assert.deepEqual(rs0.calls.slice(callsBefore), CHECK_READS);
    assert.deepEqual(rs0.writesSent().slice(writesBefore), [], "the check sends no write");
    const post = reportOf(postRun.stdout);
    const purged = (await preImagesPurged(rs0.client)) - purgedBefore;
    assert.equal(post.mode, "post-apply");
    assert.deepEqual([post.database.eligible, post.database.with_images], [2, 2]);
    assert.ok(post.collections.every((entry) => entry.images_enabled));

    // The delta is the impact: the pre-images the writes stored, and the oplog they grew.
    const preImageDelta = post.pre_images.documents - baseline.pre_images.documents;
    if (purged === 0) {
      assert.equal(preImageDelta, written, "one pre-image per update, replace and delete");
    } else {
      assert.ok(preImageDelta > 0, "the purging job ran, so only a positive delta is certain");
    }
    // Each pre-image holds a whole document, so the users pre-images alone exceed their average size each.
    assert.ok(
      post.pre_images.total_bytes - baseline.pre_images.total_bytes >= (purged === 0 ? DOCUMENTS * usersBefore.avg_obj_bytes : 1),
      "the pre-image bytes grew by at least the documents they hold",
    );
    if (baseline.oplog.below_max && post.oplog.below_max) {
      assert.ok(post.oplog.size_bytes > baseline.oplog.size_bytes, "below O_max, the oplog grows by the bytes written");
    } else {
      assert.match(postRun.stdout, /^check: note: the oplog is \d+ bytes against a configured maximum of \d+/m);
    }
    assert.notEqual(digestOf(baselineRun.stdout), digestOf(postRun.stdout));

    // A baseline taken now is not one: every regular collection already has images.
    const late = await rs0.run(["preimage-storage", ...DRY]);
    assert.equal(late.code, EXIT.CHECK_FAILED, late.stderr);
    for (const name of ["offers", "users"]) {
      assert.ok(
        late.stdout.includes(`\ncheck: ${rs0.database}.${name} already has changeStreamPreAndPostImages enabled, so this run is not a baseline from before images-on.\n`),
        name,
      );
    }

    // Names, counts and bytes only: no document value or pre-image reaches the output.
    for (const run of [baselineRun, postRun, late]) {
      assert.doesNotMatch(run.stdout + run.stderr, /example\.invalid|preImage"/);
    }

    // The check has no apply: --apply is refused before connecting.
    const callsBeforeRefusal = rs0.calls.length;
    const refused = await rs0.run(["preimage-storage", ...APPLY, "--confirm-plan-digest", "0123456789abcdef"]);
    assert.equal(refused.code, EXIT.USAGE, refused.stderr);
    assert.equal(rs0.calls.length, callsBeforeRefusal, "a refused apply sends nothing");
  } finally {
    await rs0.close();
  }
});
