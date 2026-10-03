import assert from "node:assert/strict";

import { imagesCoverage, type ImagesCoverageReport } from "../../src/steps/images-coverage.ts";
import { APPLY, DRY, EXIT, digestOf, openRs0, rs0Test } from "./harness.ts";

/** The report the check printed between `plan:` and `counts:`. */
function reportOf(stdout: string): ImagesCoverageReport {
  const match = /^plan:\n([\s\S]*?)\ncounts: /m.exec(stdout);
  assert.ok(match, `no report in the check output:\n${stdout}`);
  return JSON.parse(match[1]!) as ImagesCoverageReport;
}

function entryFor(report: ImagesCoverageReport, name: string) {
  const entry = report.databases.find((database) => database.name === name);
  assert.ok(entry, `database ${name} is missing from the report`);
  return entry;
}

/**
 * Database A is the suite's target, covered by images-on through the CLI.
 * Database B is a second application database images-on never touches. The
 * throwaway mongod may hold other databases, so only A's and B's entries and
 * reasons are asserted.
 */
rs0Test("images-coverage on rs0: exit 6 names every regular collection in a second database, none in the covered target, and sends no write", async () => {
  const rs0 = await openRs0("opsrun_cov_a");
  const other = rs0.client.db(`opsrun_cov_b_${process.pid}_${Date.now().toString(36)}`);
  try {
    for (const name of ["users", "offers"]) await rs0.db.createCollection(name);
    const dry = await rs0.run(["images-on", ...DRY]);
    assert.equal(dry.code, EXIT.OK, dry.stderr);
    const applied = await rs0.run(["images-on", ...APPLY, "--confirm-plan-digest", digestOf(dry.stdout)]);
    assert.equal(applied.code, EXIT.OK, applied.stderr);

    await other.dropDatabase();
    for (const name of ["orders", "refunds"]) await other.createCollection(name);
    // Skipped kinds: the server refuses images on both, so neither may count as missing.
    await other.createCollection("active_orders", { viewOn: "orders", pipeline: [] });
    await other.createCollection("metrics", { timeseries: { timeField: "t" } });

    const callsBefore = rs0.calls.length;
    const writesBefore = rs0.writesSent().length;
    const failed = await rs0.run(["images-coverage", ...DRY]);
    assert.equal(failed.code, EXIT.CHECK_FAILED, failed.stderr);
    assert.deepEqual(rs0.writesSent().slice(writesBefore), [], "the check sends no write");

    const calls = rs0.calls.slice(callsBefore);
    assert.deepEqual(calls[0], { database: "admin", command: "listDatabases" });
    for (const call of calls.slice(1)) {
      assert.equal(call.command, "listCollections");
      assert.match(call.database, /^listed:/);
    }
    const listed = calls.slice(1).map((call) => call.database);
    assert.ok(listed.includes(`listed:${rs0.database}`) && listed.includes(`listed:${other.databaseName}`));
    assert.ok(!listed.some((database) => /^listed:(admin|local|config)$/.test(database)), "server databases are skipped");

    const report = reportOf(failed.stdout);
    assert.equal(report.target, rs0.database);
    assert.equal(report.target_listed, true);
    assert.deepEqual(entryFor(report, rs0.database), { name: rs0.database, eligible: 2, enabled: 2, without_images: [] });
    assert.deepEqual(entryFor(report, other.databaseName), {
      name: other.databaseName,
      eligible: 2,
      enabled: 0,
      without_images: ["orders", "refunds"],
    });

    assert.match(failed.stdout, /^check: FAIL$/m);
    for (const name of ["orders", "refunds"]) {
      assert.ok(
        failed.stdout.includes(`\ncheck: ${other.databaseName}.${name} does not have changeStreamPreAndPostImages enabled.\n`),
        `the reasons name ${other.databaseName}.${name}`,
      );
    }
    assert.ok(!failed.stdout.includes(`check: ${rs0.database}.`), "the covered target is never named");
    assert.ok(!failed.stdout.includes(`${other.databaseName}.active_orders`) && !failed.stdout.includes(`${other.databaseName}.metrics`));
    assert.match(failed.stdout, /^check: note: images-on changes only the database in OPS_RUN_MONGO_URI; run it once per database\.$/m);

    // The §7 collMod for B, done the way a per-database images-on run would.
    for (const name of ["orders", "refunds"]) {
      await other.command({ collMod: name, changeStreamPreAndPostImages: { enabled: true } });
    }
    const covered = await rs0.run(["images-coverage", ...DRY]);
    assert.ok(covered.code === EXIT.OK || covered.code === EXIT.CHECK_FAILED, covered.stderr);
    const after = reportOf(covered.stdout);
    assert.deepEqual(entryFor(after, other.databaseName).without_images, []);
    assert.deepEqual(entryFor(after, rs0.database).without_images, []);
    assert.ok(!covered.stdout.includes(`check: ${other.databaseName}.`) && !covered.stdout.includes(`check: ${rs0.database}.`));
    assert.deepEqual(rs0.writesSent().slice(writesBefore), [], "neither check run sent a write");

    // The check has no apply: --apply is refused before connecting.
    const callsBeforeRefusal = rs0.calls.length;
    const refused = await rs0.run(["images-coverage", ...APPLY, "--confirm-plan-digest", "0123456789abcdef"]);
    assert.equal(refused.code, EXIT.USAGE, refused.stderr);
    assert.equal(rs0.calls.length, callsBeforeRefusal, "a refused apply sends nothing");
  } finally {
    await other.dropDatabase();
    await rs0.close();
  }
});

rs0Test("images-coverage on rs0: a guarded re-plan through the harness context reads listed:<name> as that database", async () => {
  const rs0 = await openRs0("opsrun_cov_guard");
  try {
    await rs0.db.createCollection("users", { changeStreamPreAndPostImages: { enabled: true } });
    const report = await imagesCoverage.plan({ ...rs0.ctx(), postApply: false });
    assert.deepEqual(entryFor(report, rs0.database), { name: rs0.database, eligible: 1, enabled: 1, without_images: [] });
  } finally {
    await rs0.close();
  }
});
