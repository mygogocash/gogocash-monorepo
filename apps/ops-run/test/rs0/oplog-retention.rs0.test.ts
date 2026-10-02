import assert from "node:assert/strict";

import type { MongoClient } from "mongodb";

import { oplogRetention } from "../../src/steps/oplog-retention.ts";
import { APPLY, DRY, EXIT, digestOf, openRs0, rs0Test } from "./harness.ts";

interface Retention {
  minRetentionHours: number;
  expireAfterSeconds: unknown;
}

/** The two G5 settings, read the way the step reads them (VERIFIED on 8.0.28; see the step module). */
async function retention(client: MongoClient): Promise<Retention> {
  const admin = client.db("admin");
  const status = await admin.command({ serverStatus: 1 });
  const cluster = await admin.command({ getClusterParameter: "changeStreamOptions" });
  return {
    minRetentionHours: (status.oplogTruncation?.oplogMinRetentionHours as number | undefined) ?? 0,
    expireAfterSeconds: cluster.clusterParameters[0].preAndPostImages.expireAfterSeconds,
  };
}

/**
 * Out-of-band setup and teardown, outside ops-run. These are server-wide
 * settings, which is one reason the rs0 suites only ever target a disposable
 * replica set.
 */
async function reset(client: MongoClient, expireAfterSeconds: number | "off" = "off"): Promise<void> {
  const admin = client.db("admin");
  await admin.command({ replSetResizeOplog: 1, minRetentionHours: 0 });
  await admin.command({ setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds } } } });
}

rs0Test("oplog-retention on rs0: a stale digest is refused with no write, a fresh one sets 72 h and 259200 s, and a re-plan is empty", async () => {
  const rs0 = await openRs0("opsrun_oplog");
  try {
    await reset(rs0.client);
    assert.deepEqual(await retention(rs0.client), { minRetentionHours: 0, expireAfterSeconds: "off" });

    const stale = digestOf((await rs0.run(["oplog-retention", ...DRY])).stdout);
    assert.deepEqual(rs0.writesSent(), [], "a dry-run sends no write");

    // Someone changes the expiry out of band between the dry-run and the apply.
    await reset(rs0.client, 3600);
    const refused = await rs0.run(["oplog-retention", ...APPLY, "--confirm-plan-digest", stale]);
    assert.equal(refused.code, EXIT.DIGEST_MISMATCH, refused.stderr);
    assert.deepEqual(rs0.writesSent(), [], "a stale digest sends no write");
    assert.deepEqual(await retention(rs0.client), { minRetentionHours: 0, expireAfterSeconds: 3600 });

    const fresh = digestOf(refused.stdout);
    assert.notEqual(fresh, stale);
    const applied = await rs0.run(["oplog-retention", ...APPLY, "--confirm-plan-digest", fresh]);
    assert.equal(applied.code, EXIT.OK, applied.stderr);
    assert.deepEqual(rs0.writesSent(), ["replSetResizeOplog", "setClusterParameter"]);
    assert.deepEqual(await retention(rs0.client), { minRetentionHours: 72, expireAfterSeconds: 259200 });

    const replan = await oplogRetention.plan(rs0.ctx());
    assert.deepEqual(replan.changes, []);
    assert.equal(replan.min_retention_hours, 72);
    assert.equal(replan.images_expire_after_seconds, 259200);
    // The startup flag is untouched by replSetResizeOplog: the value the server
    // reverts to on restart, which the plan reports for the founder's G5 step.
    const cmdLine = await rs0.client.db("admin").command({ getCmdLineOpts: 1 });
    assert.equal(replan.startup_min_retention_hours, cmdLine.parsed.storage?.oplogMinRetentionHours ?? 0);
    assert.deepEqual(await oplogRetention.verify(rs0.ctx(), replan), { ok: true, reasons: [] });
  } finally {
    await reset(rs0.client);
    await rs0.close();
  }
});
