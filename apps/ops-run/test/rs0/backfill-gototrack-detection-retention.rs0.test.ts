/**
 * #3027 S5: the GoGoTrack detection retention backfill through the real CLI
 * path on rs0. This suite proves the two updates, the digest and verify; the
 * dump suite (backfill-gototrack-retention-dump.rs0.test.ts) proves what the
 * pre-apply dump holds.
 *
 * Synthetic rows only. Every observation value starts with "synthetic-", so
 * one pattern catches a value that leaks into ops-run's output.
 *
 * The TTL monitor is switched off for most tests, so the rows the stamp
 * expires are still there to compare after the updates. Those tests delete
 * the expired rows themselves, the way the monitor would, right after the
 * stamp, because ops-run takes applied_at only once no row past its deadline
 * remains; one test leaves them, to prove applied_at is then withheld, and
 * one turns the monitor on, to prove the wait against the real server.
 */

import assert from "node:assert/strict";

import { BSON, type Collection, type Document } from "mongodb";

import { backfillGototrackDetectionRetention as step } from "../../src/steps/backfill-gototrack-detection-retention.ts";
import { APPLY, DRY, EXIT, digestOf, openRs0, rs0Test, waitFor, type Rs0, type RunHooks } from "./harness.ts";

const STEP = "backfill-gototrack-detection-retention";
const COLLECTION = "gogosense_detection_events";
const FIELDS = ["package_name", "url", "notification_text"] as const;
const DAY_MS = 86_400_000;
const RETENTION_MS = 90 * DAY_MS;
const REDACTION_FILTER = { matched: false, $or: FIELDS.map((field) => ({ [field]: { $exists: true } })) };
const STAMP_FILTER = { expires_at: { $exists: false } };

function dump(name: string): string[] {
  return ["--pre-apply-dump", `mongodump/rs0-test/retention-step-${name}`];
}

/**
 * Legacy rows (before #973) lack `expires_at`; post-#973 rows carry it. Day
 * offsets stay well clear of the 90-day line, so the run's UTC day does not
 * matter. Inserted in this order, so L1 has the lowest `_id`.
 */
function seed(now: number): Document[] {
  const ago = (days: number) => new Date(now - days * DAY_MS);
  const ahead = (days: number) => new Date(now + days * DAY_MS);
  return [
    // L1: unmatched, past the window: redacted, then stamped already expired.
    { tag: "L1", user_id: "u1", matched: false, package_name: "synthetic-package-1", observed_at: ago(120), createdAt: ago(120) },
    // L2: unmatched, inside the window, two fields: redacted, then stamped.
    { tag: "L2", user_id: "u2", matched: false, url: "synthetic-url-2", notification_text: "synthetic-text-2", observed_at: ago(10), createdAt: ago(10) },
    // L3: matched activation evidence: keeps its field and is stamped only.
    { tag: "L3", user_id: "u3", matched: true, package_name: "synthetic-package-3", observed_at: ago(5), createdAt: ago(5) },
    // L4: no observed_at: stamped from createdAt, already expired.
    { tag: "L4", user_id: "u4", matched: false, createdAt: ago(100) },
    // L5: no observation time at all: redacted, and stamped with a null deadline the TTL ignores.
    { tag: "L5", user_id: "u5", matched: false, notification_text: "synthetic-text-5" },
    // P1: post-#973 unmatched row still carrying a null field: redacted only.
    { tag: "P1", user_id: "u6", matched: false, url: null, observed_at: ago(4), createdAt: ago(4), expires_at: ahead(86) },
    // P2 to P4: untouched controls, nested values and doubles included.
    { tag: "P2", user_id: "u7", matched: false, confidence_score: 0.5, observed_at: ago(2), createdAt: ago(2), expires_at: ahead(88) },
    { tag: "P3", user_id: "u8", matched: true, package_name: "synthetic-package-8", meta: { tags: [1, [2, 3]], score: 1.5 }, observed_at: ago(3), createdAt: ago(3), expires_at: ahead(87) },
    { tag: "P4", user_id: "u9", matched: true, offer_id: 7, observed_at: ago(6), createdAt: ago(6), expires_at: ahead(84) },
    // P5: expires within the hour, so the TTL could delete it mid-run: untouched, and never a control.
    { tag: "P5", user_id: "u10", matched: true, observed_at: ago(90), createdAt: ago(90), expires_at: new Date(now + 1_800_000) },
  ];
}

function bytes(doc: Document): string {
  return Buffer.from(BSON.serialize(doc)).toString("base64");
}

/** What the backfill must leave of `original`: the redaction, then the stamp, appended last as `$set` does. */
function expectedAfter(original: Document): Document {
  const after = { ...original };
  if (after.matched === false && FIELDS.some((field) => Object.hasOwn(after, field))) {
    for (const field of FIELDS) delete after[field];
  }
  if (!Object.hasOwn(after, "expires_at")) {
    const observed = (after.observed_at ?? after.createdAt ?? null) as Date | null;
    after.expires_at = observed === null ? null : new Date(observed.getTime() + RETENTION_MS);
  }
  return after;
}

function postCounts(stdout: string): Record<string, number> {
  const line = /^post_counts: (.*)$/m.exec(stdout);
  assert.ok(line, "the ledger draft prints post_counts");
  return JSON.parse(line[1]!) as Record<string, number>;
}

interface Seeded {
  rs0: Rs0;
  events: Collection;
}

/**
 * A hook that, at the first command after the stamp, records the collection
 * as the two updates left it, then deletes the rows past their deadline as
 * the TTL monitor would, so the run's wait for pending deletions reads zero.
 */
function sweepAfterStamp(events: Collection): { hooks: RunHooks; snapshot(): Document[]; swept(): number } {
  let updates = 0;
  let snapshot: Document[] | null = null;
  let swept = 0;
  return {
    hooks: {
      beforeSend: async (command) => {
        if (command === "update") {
          updates += 1;
          return;
        }
        if (updates === 2 && snapshot === null) {
          snapshot = await events.find({}).sort({ _id: 1 }).toArray();
          swept = (await events.deleteMany({ expires_at: { $lt: new Date() } })).deletedCount;
        }
      },
    },
    snapshot: () => {
      assert.ok(snapshot, "the hook saw a command after the stamp");
      return snapshot;
    },
    swept: () => swept,
  };
}

/**
 * Opens a database, seeds it with the schema's TTL index and runs `body` with
 * the TTL monitor off, restoring the monitor and dropping the database after.
 */
async function withSeeded(prefix: string, body: (seeded: Seeded) => Promise<void>): Promise<void> {
  const rs0 = await openRs0(prefix);
  const admin = rs0.client.db("admin");
  const was = (await admin.command({ getParameter: 1, ttlMonitorEnabled: 1 })).ttlMonitorEnabled as boolean | undefined;
  await admin.command({ setParameter: 1, ttlMonitorEnabled: false });
  try {
    const events = rs0.db.collection(COLLECTION);
    // As gototrack-detection-event.schema.ts declares it.
    await events.createIndex({ expires_at: 1 }, { name: "ttl_gototrack_detection_event", expireAfterSeconds: 0 });
    await events.insertMany(seed(Date.now()));
    await body({ rs0, events });
  } finally {
    await admin.command({ setParameter: 1, ttlMonitorEnabled: was ?? true });
    await rs0.close();
  }
}

rs0Test("backfill-gototrack-detection-retention on rs0: a stale digest is refused with no update, a fresh one redacts then stamps, controls are byte-identical, and a re-plan is empty", async () => {
  await withSeeded("opsrun_retention", async ({ rs0, events }) => {
    const DUMP = dump("main");
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
    const stale = digestOf(dryRun.stdout);
    assert.deepEqual(rs0.writesSent(), [], "a dry-run sends no write");

    // A legacy app version writes an unmatched row between the dry-run and the apply.
    await events.insertOne({ tag: "L6", user_id: "u11", matched: false, package_name: "synthetic-package-11", observed_at: new Date(Date.now() - 30 * DAY_MS), createdAt: new Date(Date.now() - 30 * DAY_MS) });
    const before = await events.find({}).sort({ _id: 1 }).toArray();

    const refused = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", stale]);
    assert.equal(refused.code, EXIT.DIGEST_MISMATCH, refused.stderr);
    assert.deepEqual(rs0.writesSent(), [], "a stale digest sends no update");
    assert.deepEqual(
      (await events.find({}).sort({ _id: 1 }).toArray()).map(bytes),
      before.map(bytes),
      "every document is byte-identical after the refusal",
    );

    const fresh = digestOf(refused.stdout);
    assert.notEqual(fresh, stale);
    const plan = await step.plan(rs0.ctx());
    assert.deepEqual(plan, {
      ns: `${rs0.database}.${COLLECTION}`,
      retention_days: 90,
      redact_fields: [...FIELDS],
      redaction_matched: 5,
      stamp_matched: 6,
      stamp_expired_by_day_start: 2,
      stamp_without_observation_time: 1,
    });

    const sweep = sweepAfterStamp(events);
    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", fresh], sweep.hooks);
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.match(applied.stdout, /^verify: PASS$/m);
    assert.match(applied.stdout, /^pending deletions: none left after \d+ s\.$/m);
    assert.deepEqual(rs0.writesSent(), ["update", "update"], "the redaction, then the stamp");

    // The collection as the two updates left it, before the expired rows were deleted.
    const after = sweep.snapshot();
    assert.equal(after.length, before.length, "the TTL monitor is off, so no row was deleted before the snapshot");
    for (const [index, original] of before.entries()) {
      assert.equal(bytes(after[index]!), bytes(expectedAfter(original)), `${original.tag as string}: exactly the backfill's change`);
    }
    const byTag = Object.fromEntries(after.map((doc) => [doc.tag as string, doc]));
    const plus90 = (date: unknown) => new Date((date as Date).getTime() + RETENTION_MS);
    assert.deepEqual(byTag.L1!.expires_at, plus90(byTag.L1!.observed_at), "observed_at + 90 d");
    assert.deepEqual(byTag.L4!.expires_at, plus90(byTag.L4!.createdAt), "createdAt + 90 d when observed_at is missing");
    assert.equal(byTag.L5!.expires_at, null, "no observation time: a null deadline");
    assert.equal(byTag.L3!.package_name, "synthetic-package-3", "a matched row keeps its field");
    assert.equal(byTag.P3!.package_name, "synthetic-package-8", "a matched control keeps its field");
    for (const tag of ["L1", "L2", "L5", "L6", "P1"]) {
      assert.deepEqual(FIELDS.filter((field) => Object.hasOwn(byTag[tag]!, field)), [], `${tag}: redacted`);
    }
    assert.equal(sweep.swept(), 2, "L1 and L4 were past their deadline once stamped");
    assert.deepEqual(
      (await events.find({}).sort({ _id: 1 }).toArray()).map(bytes),
      after.filter((doc) => !["L1", "L4"].includes(doc.tag as string)).map(bytes),
      "only the expired rows are gone after the run",
    );

    const replan = await step.plan(rs0.ctx());
    assert.deepEqual(step.counts(replan), {
      documents_to_redact: 0,
      documents_to_stamp: 0,
      documents_expired_on_stamp: 0,
      documents_without_observation_time: 0,
    });

    // Only this step's keys: the pre-apply dump adds its own beside them.
    const post = postCounts(applied.stdout);
    assert.deepEqual(
      {
        documents_to_redact: post.documents_to_redact,
        documents_to_stamp: post.documents_to_stamp,
        documents_expired_on_stamp: post.documents_expired_on_stamp,
        documents_without_observation_time: post.documents_without_observation_time,
        documents_redacted: post.documents_redacted,
        documents_stamped: post.documents_stamped,
        documents_awaiting_deletion: post.documents_awaiting_deletion,
      },
      {
        documents_to_redact: 0,
        documents_to_stamp: 0,
        documents_expired_on_stamp: 0,
        documents_without_observation_time: 0,
        documents_redacted: 5,
        documents_stamped: 6,
        documents_awaiting_deletion: 0,
      },
    );

    const output = dryRun.stdout + dryRun.stderr + refused.stdout + refused.stderr + applied.stdout + applied.stderr;
    assert.doesNotMatch(output, /synthetic-/, "ops-run prints no observation value");
  });
});

rs0Test("backfill-gototrack-detection-retention on rs0: a legacy row written between the plan and the updates is changed too, and verify fails with both counts", async () => {
  await withSeeded("opsrun_retention_race", async ({ rs0, events }) => {
    const DUMP = dump("race");
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
    let inserted = false;
    const applied = await rs0.run(
      [STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digestOf(dryRun.stdout)],
      {
        beforeSend: async (command) => {
          if (command !== "update" || inserted) return;
          inserted = true;
          await events.insertOne({ tag: "L7", user_id: "u12", matched: false, url: "synthetic-url-12", observed_at: new Date(), createdAt: new Date() });
        },
      },
      // The TTL monitor is off, so the two expired rows stay: a short bound keeps the run quick.
      { pendingDeletionWait: waitFor(1_000) },
    );
    assert.equal(applied.code, EXIT.VERIFY_FAILED, applied.stderr);
    // main() joins the reasons with "; " after dropping each one's full stop.
    assert.match(applied.stderr, /the redaction updated 5 documents but the approved plan matched 4; /);
    assert.match(applied.stderr, /the stamp updated 6 documents but the approved plan matched 5; /);
    // The row arrived after the dump, so the dump does not cover it, and main() says so for each part.
    assert.match(applied.stderr, /pre-apply dump part redaction: the apply changed 5 documents but the dump holds 4, so the dump is not a complete rollback; /);
    assert.match(applied.stderr, /pre-apply dump part stamp: the apply changed 6 documents but the dump holds 5, so the dump is not a complete rollback\.$/m);
    assert.doesNotMatch(applied.stdout, /^result: PASS$/m, "no PASS ledger draft");
    // The FAIL entry needs applied_at, and the expired rows are still there, so it is withheld.
    assert.match(applied.stderr, /^ops-run: applied_at withheld: 2 documents past their deadline still await deletion after \d+ s\. /m);
    assert.doesNotMatch(applied.stdout + applied.stderr, /^(?:ops-run: )?applied_at: /m);
    assert.equal(await events.countDocuments(REDACTION_FILTER), 0, "the extra row was redacted for real");
    assert.equal(await events.countDocuments(STAMP_FILTER), 0, "and stamped");
    assert.doesNotMatch(applied.stdout + applied.stderr, /synthetic-/);
  });
});

rs0Test("backfill-gototrack-detection-retention on rs0: rows the TTL monitor deletes after the stamp, controls included, do not fail verify", async () => {
  await withSeeded("opsrun_retention_ttl", async ({ rs0, events }) => {
    const DUMP = dump("ttl");
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
    let updates = 0;
    let swept = 0;
    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digestOf(dryRun.stdout)], {
      beforeSend: async (command) => {
        if (command === "update") {
          updates += 1;
          return;
        }
        // The first command after the stamp: sweep expired rows as the TTL monitor would.
        if (updates === 2 && swept === 0) {
          swept = (await events.deleteMany({ expires_at: { $lt: new Date() } })).deletedCount;
        }
      },
    });
    assert.equal(swept, 2, "L1 and L4, including L1, the lowest-_id redaction and stamp control");
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.match(applied.stdout, /^verify: PASS$/m);
    assert.match(applied.stdout, /^pending deletions: none left after \d+ s\.$/m);
    const post = postCounts(applied.stdout);
    assert.equal(post.documents_redacted, 4);
    assert.equal(post.documents_stamped, 5);
    assert.equal(post.documents_awaiting_deletion, 0);
    assert.equal(await events.countDocuments({ tag: { $in: ["L1", "L4"] } }), 0);
  });
});

rs0Test("backfill-gototrack-detection-retention on rs0: with the TTL monitor off the expired rows outlast the bound, so applied_at is withheld and the run exits 5", async () => {
  await withSeeded("opsrun_retention_ttl_off", async ({ rs0, events }) => {
    const DUMP = dump("ttl-off");
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digestOf(dryRun.stdout)], {}, { pendingDeletionWait: waitFor(1_000) });
    assert.equal(applied.code, EXIT.VERIFY_FAILED, applied.stderr);
    assert.match(applied.stdout, /^verify: PASS$/m, "the updates themselves verified");
    assert.match(applied.stdout, /^pending deletions: 2 documents are past their deadline; waiting up to 1 s for the server to delete them before taking applied_at\.$/m);
    assert.match(applied.stderr, /^ops-run: pending deletions FAILED after apply: 2 documents past their deadline still await deletion after \d+ s\.$/m);
    assert.match(applied.stderr, /^ops-run: the target was changed; record this run in the ledger as FAIL\.$/m);
    assert.match(applied.stderr, /^ops-run: applied_at withheld: 2 documents past their deadline still await deletion after \d+ s\. /m);
    assert.doesNotMatch(applied.stdout + applied.stderr, /^(?:ops-run: )?applied_at: /m, "no applied_at at all");
    assert.doesNotMatch(applied.stdout, /^result: PASS$/m, "no PASS ledger draft");
    assert.equal(await events.countDocuments({ tag: { $in: ["L1", "L4"] } }), 2, "the monitor is off, so the expired rows are still there");
    assert.doesNotMatch(applied.stdout + applied.stderr, /synthetic-/);
  });
});

rs0Test("backfill-gototrack-detection-retention on rs0: with the TTL monitor on, applied_at waits until the server has deleted every row the stamp expired", async () => {
  const rs0 = await openRs0("opsrun_retention_ttl_on");
  const admin = rs0.client.db("admin");
  const was = await admin.command({ getParameter: 1, ttlMonitorEnabled: 1, ttlMonitorSleepSecs: 1 });
  await admin.command({ setParameter: 1, ttlMonitorEnabled: true });
  // A server already started with ttlMonitorSleepSecs=1 passes at once; otherwise the first pass may take up to 60 s.
  await admin.command({ setParameter: 1, ttlMonitorSleepSecs: 1 });
  try {
    const events = rs0.db.collection(COLLECTION);
    await events.createIndex({ expires_at: 1 }, { name: "ttl_gototrack_detection_event", expireAfterSeconds: 0 });
    const now = Date.now();
    // Fifty legacy matched rows observed 200 days ago: the redaction leaves them whole, and the stamp expires them.
    const legacy = Array.from({ length: 50 }, (_, index) => ({
      tag: `M${index}`,
      matched: true,
      package_name: `synthetic-package-m${index}`,
      observed_at: new Date(now - 200 * DAY_MS),
      createdAt: new Date(now - 200 * DAY_MS),
    }));
    await events.insertMany([
      ...legacy,
      { tag: "P1", matched: true, observed_at: new Date(now - 2 * DAY_MS), createdAt: new Date(now - 2 * DAY_MS), expires_at: new Date(now + 88 * DAY_MS) },
    ]);
    const DUMP = dump("ttl-on");
    const dryRun = await rs0.run([STEP, ...DRY, ...DUMP]);
    assert.equal(dryRun.code, EXIT.OK, dryRun.stderr);
    const applied = await rs0.run([STEP, ...APPLY, ...DUMP, "--confirm-plan-digest", digestOf(dryRun.stdout)]);
    // Read before anything else can run: what an archive taken right after the apply would hold.
    const legacyLeft = await events.countDocuments({ tag: { $regex: /^M/ } });
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.equal(legacyLeft, 0, "every row the stamp expired was deleted before the run returned");
    const appliedAt = /^applied_at: (\S+)$/m.exec(applied.stdout);
    assert.ok(appliedAt, "the PASS draft prints applied_at");
    assert.match(applied.stdout, /^verify: PASS$/m);
    assert.match(applied.stdout, /^pending deletions: none left after \d+ s\.$/m);
    assert.equal(
      await events.countDocuments({ expires_at: { $lt: new Date(appliedAt[1]!) } }),
      0,
      "no row past its deadline at applied_at remains, so an archive stamped after it holds none",
    );
    assert.equal(await events.countDocuments({ tag: "P1" }), 1, "a row inside its 90 days stays");
    const post = postCounts(applied.stdout);
    assert.equal(post.documents_stamped, 50);
    assert.equal(post.documents_awaiting_deletion, 0);
    assert.doesNotMatch(dryRun.stdout + dryRun.stderr + applied.stdout + applied.stderr, /synthetic-/);
  } finally {
    await admin.command({ setParameter: 1, ttlMonitorEnabled: (was.ttlMonitorEnabled as boolean | undefined) ?? true });
    await admin.command({ setParameter: 1, ttlMonitorSleepSecs: (was.ttlMonitorSleepSecs as number | undefined) ?? 60 });
    await rs0.close();
  }
});
