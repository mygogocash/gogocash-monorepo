import assert from "node:assert/strict";

import type { MongoClient } from "mongodb";

import type { OplogWindowReport } from "../../src/steps/oplog-window.ts";
import { APPLY, DRY, EXIT, openRs0, rs0Test } from "./harness.ts";

/**
 * Out-of-band G5 settings, outside ops-run: what `oplog-retention` applies,
 * set directly so this suite proves the check only reads. These are
 * server-wide, so `test:rs0` runs its files one at a time.
 */
async function setRetention(client: MongoClient, minRetentionHours: number, expireAfterSeconds: number | "off"): Promise<void> {
  const admin = client.db("admin");
  await admin.command({ replSetResizeOplog: 1, minRetentionHours });
  await admin.command({ setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds } } } });
}

/** The report the check printed between `plan:` and `counts:`. */
function reportOf(stdout: string): OplogWindowReport {
  const match = /^plan:\n([\s\S]*?)\ncounts: /m.exec(stdout);
  assert.ok(match, `no report in the check output:\n${stdout}`);
  return JSON.parse(match[1]!) as OplogWindowReport;
}

/** Every command the check sends, with its database, and nothing else. */
const CHECK_READS = [
  { database: "admin", command: "replSetGetStatus" },
  { database: "admin", command: "serverStatus" },
  { database: "admin", command: "getCmdLineOpts" },
  { database: "admin", command: "getClusterParameter" },
  { database: "local", command: "find" },
  { database: "local", command: "find" },
  { database: "config", command: "find" },
];

/** Images on, then an update that records the old document, so there is one pre-image to read. */
async function writePreImage(rs0: Awaited<ReturnType<typeof openRs0>>): Promise<void> {
  await rs0.db.createCollection("users", { changeStreamPreAndPostImages: { enabled: true } });
  const users = rs0.db.collection("users");
  await users.insertOne({ email: "before@example.invalid" });
  await users.updateOne({}, { $set: { email: "after@example.invalid" } });
}

rs0Test("oplog-window on rs0: a short window fails the weekly record with exit 6, with and without the 72 h configuration; --post-apply passes on the configuration alone; no write is ever sent", async () => {
  const rs0 = await openRs0("opsrun_window");
  try {
    await setRetention(rs0.client, 0, "off");
    await writePreImage(rs0);
    const startupHours =
      ((await rs0.client.db("admin").command({ getCmdLineOpts: 1 })).parsed.storage?.oplogMinRetentionHours as number | undefined) ?? 0;

    const short = await rs0.run(["oplog-window", ...DRY]);
    assert.equal(short.code, EXIT.CHECK_FAILED, short.stderr);
    const failed = reportOf(short.stdout);
    assert.ok(failed.oplog.window_seconds < 72 * 3600, "this suite needs a disposable replica set younger than 72 h");
    assert.deepEqual([failed.mode, failed.oplog.min_retention_hours, failed.verdicts], ["weekly", 0, { config: "FAIL", window: "FAIL" }]);
    assert.equal(failed.oplog.startup_min_retention_hours, startupHours);
    assert.equal(failed.pre_images.expire_after_seconds, "off");
    assert.equal(typeof failed.pre_images.oldest_age_seconds, "number", "the pre-image written above is readable by its ts");
    assert.equal(failed.pre_images.oldest_age_timed_out, false);
    assert.equal(failed.result, "FAIL");
    assert.match(short.stdout, /^check: FAIL$/m);
    assert.deepEqual(rs0.calls, CHECK_READS);
    assert.deepEqual(rs0.writesSent(), []);
    // The update's values are in the oplog and the pre-image; neither may surface.
    assert.doesNotMatch(short.stdout + short.stderr, /example\.invalid|nsUUID|preImage/);

    await setRetention(rs0.client, 72, 259200);
    // The weekly record: the configuration is in effect, but the observed window is still short.
    const weekly = await rs0.run(["oplog-window", ...DRY]);
    assert.equal(weekly.code, EXIT.CHECK_FAILED, weekly.stderr);
    const configured = reportOf(weekly.stdout);
    assert.ok(configured.oplog.window_seconds < 72 * 3600);
    assert.deepEqual(
      [configured.oplog.min_retention_hours, configured.pre_images.expire_after_seconds, configured.verdicts, configured.result],
      [72, 259200, { config: "PASS", window: "FAIL" }, "FAIL"],
    );
    assert.equal(configured.oplog.reverts_on_restart, startupHours < 72);
    assert.match(weekly.stdout, /^check: the oplog window is [0-9.]+ h; the weekly G5 record needs an observed window of at least 72 h\./m);

    // Straight after oplog-retention: the configuration alone, said so in the output.
    const postApply = await rs0.run(["oplog-window", ...DRY, "--post-apply"]);
    assert.equal(postApply.code, EXIT.OK, postApply.stderr);
    const applied = reportOf(postApply.stdout);
    assert.deepEqual([applied.mode, applied.requires, applied.verdicts, applied.result], ["post-apply", ["config"], { config: "PASS", window: "FAIL" }, "PASS"]);
    assert.match(postApply.stdout, /^check: PASS$/m);
    assert.match(postApply.stdout, /^check: note: post-apply: this PASS rests on the configuration alone .* so this run is not the weekly G5 record\.$/m);
    assert.notEqual(/^plan_digest: (\w+)$/m.exec(weekly.stdout)?.[1], /^plan_digest: (\w+)$/m.exec(postApply.stdout)?.[1], "the mode is bound into the digest");
    assert.deepEqual(rs0.calls, [...CHECK_READS, ...CHECK_READS, ...CHECK_READS]);
    assert.deepEqual(rs0.writesSent(), []);

    // The check has no apply: --apply is refused before connecting.
    const refused = await rs0.run(["oplog-window", ...APPLY, "--confirm-plan-digest", "0123456789abcdef"]);
    assert.equal(refused.code, EXIT.USAGE, refused.stderr);
    assert.equal(rs0.calls.length, 3 * CHECK_READS.length, "a refused apply sends nothing");
  } finally {
    await setRetention(rs0.client, 0, "off");
    await rs0.close();
  }
});

rs0Test("oplog-window on rs0: a pre-image read the server times out (code 50) is reported as timed out and does not block the verdict", async (t) => {
  const rs0 = await openRs0("opsrun_window_timeout");
  const admin = rs0.client.db("admin");
  // failCommand needs a mongod started with --setParameter enableTestCommands=1.
  const failPoint = {
    configureFailPoint: "failCommand",
    mode: { times: 1 },
    data: {
      failCommands: ["find"],
      namespace: "config.system.preimages",
      appName: "ops-run/oplog-window/dry-run",
      errorCode: 50,
    },
  };
  try {
    await setRetention(rs0.client, 72, 259200);
    await writePreImage(rs0);
    try {
      await admin.command(failPoint);
    } catch {
      t.skip("failCommand is unavailable: start the throwaway mongod with --setParameter enableTestCommands=1");
      return;
    }
    const result = await rs0.run(["oplog-window", ...DRY, "--post-apply"]);
    assert.equal(result.code, EXIT.OK, result.stderr);
    const report = reportOf(result.stdout);
    assert.deepEqual(
      [report.pre_images.oldest_age_seconds, report.pre_images.oldest_age_timed_out, report.verdicts.config, report.result],
      [null, true, "PASS", "PASS"],
    );
    assert.match(result.stdout, /^check: note: the oldest pre-image read ran past its maxTimeMS/m);
    assert.deepEqual(rs0.calls.at(-1), { database: "config", command: "find" });
    assert.deepEqual(rs0.writesSent(), []);
  } finally {
    await admin.command({ configureFailPoint: "failCommand", mode: "off" }).catch(() => undefined);
    await setRetention(rs0.client, 0, "off");
    await rs0.close();
  }
});
