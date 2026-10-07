// The D3 verify suite on PGlite (#3022): a clean load of the #3029 synthetic
// archive verifies PASS with every document compared, and each planted
// difference (a one-byte fidelity change, a money change, a deleted row, an
// extra row) is found as its own value-free failure. No report or output
// line carries a fixture canary. I3's own cases are in verify-money.test.ts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { main } from "../src/cli.ts";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { verifyLoad, type VerifyReport } from "../src/verify.ts";
import {
  archiveOf,
  assertNoCanary,
  chunks,
  cleanDocs,
  EXPECT_DB,
  expectedCounts,
} from "./support/loader-archive.ts";

const HMAC_ID = /^hmac:[0-9a-f]{64}$/;
const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-verify-"));
const archive = archiveOf(cleanDocs());
const expected = expectedCounts(cleanDocs());

let base: PGlite;
let loadReport: LoadReport;

test.before(async () => {
  base = new PGlite();
  const port = await pglitePort({ db: base });
  loadReport = await loadArchive({
    archive: chunks(archive),
    port,
    contracts: inputs.contracts,
    domains: inputs.domains,
    register: inputs.register,
    expectDb: EXPECT_DB,
    spoolDir: mkdtempSync(join(scratch, "load-")),
    runKey: randomBytes(32),
    scope: "present",
  });
  await port.close();
  assert.equal(loadReport.result, "PASS", JSON.stringify(loadReport.failure));
});

test.after(async () => {
  await base?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** The table of `ns` whose name ends in `.suffix`, from the load report. */
function tableOf(ns: string, suffix: string): string {
  const entry = loadReport.namespaces.find((found) => found.ns === ns);
  assert.ok(entry, `${ns} reported`);
  const table = Object.keys(entry.rows).find((name) => name.endsWith(`.${suffix}`));
  assert.ok(table, `${ns} has ${suffix}`);
  return table;
}

const quoted = (qualified: string) => {
  const at = qualified.indexOf(".");
  return `"${qualified.slice(0, at)}"."${qualified.slice(at + 1)}"`;
};

/** Verifies a clone of the clean load after `plant` changes it, against `report` (default the load's own). */
async function verifyAfter(
  plant?: (db: PGlite) => Promise<void>,
  report: LoadReport = loadReport,
): Promise<VerifyReport> {
  // clone() is typed as the interface; it returns a PGlite.
  const db = (await base.clone()) as PGlite;
  try {
    if (plant !== undefined) await plant(db);
    const port = await pglitePort({ db });
    const verified = await verifyLoad({
      archive: chunks(archive),
      port,
      contracts: inputs.contracts,
      domains: inputs.domains,
      register: inputs.register,
      expectDb: EXPECT_DB,
      spoolDir: mkdtempSync(join(scratch, "verify-")),
      runKey: randomBytes(32),
      loadReport: report,
      scope: "present",
    });
    await port.close();
    assertNoCanary(JSON.stringify(verified), "the verify report");
    return verified;
  } finally {
    await db.close();
  }
}

const check = (report: VerifyReport, id: string) => {
  const found = report.checks.find((entry) => entry.id === id);
  assert.ok(found, `check ${id}`);
  return found;
};

test("a clean load verifies PASS: every check passes, none is SKIPPED, and every document is compared", async () => {
  const report = await verifyAfter();
  assert.equal(report.version, 1);
  assert.equal(report.relation, "v1");
  assert.equal(report.result, "PASS", JSON.stringify(report.checks.filter((c) => c.result === "FAIL")));
  for (const id of ["I1", "I2", "I3", "I6", "I7", "orphans", "anomalies", "frozen-counts"]) {
    assert.equal(check(report, id).result, "PASS", id);
    assert.equal(check(report, id).failures, 0, id);
    assert.deepEqual(check(report, id).sample, [], id);
  }
  // Zero false positives, and 100% of the loaded documents were compared.
  let loaded = 0;
  for (const entry of loadReport.namespaces) {
    if (entry.kind === "contract" || entry.kind === "raw-only") loaded += entry.archive_documents;
  }
  assert.ok(loaded > 0);
  assert.equal(report.documents, loaded);
  assert.equal(report.checked, report.documents);
  assert.equal(report.equal, report.documents);
  // The fixture's money: 0.1 + 0.2, -0 and an int32 in usermycashbacks
  // balances, and one money copy.
  assert.equal(check(report, "I3").values, 4);
  // Orphans compare the census's scan 7 on both sides (verify-orphans.test.ts).
  assert.equal(check(report, "orphans").oracle, "census-evaluator");
  // The register's one row (0.1 + 0.2 THB) against the census money rules
  // on the withdraws (17) and usermycashbacks (2) inventory fields
  // (verify-anomalies.test.ts).
  assert.equal(check(report, "anomalies").oracle, "census-evaluator");
  assert.deepEqual(check(report, "anomalies").reconciliation, {
    paths: 19,
    register_rows: expected.anomalies,
    census_rows: expected.anomalies,
    currency_unjudged: 0,
    untyped: 0,
  });
  // Frozen counts: every loaded namespace, with no --frozen-counts file
  // (verify-frozen.test.ts).
  assert.deepEqual(check(report, "frozen-counts").frozen, {
    namespaces: loadReport.namespaces.filter((entry) => entry.kind === "contract" || entry.kind === "raw-only").length,
    documents: loaded,
    file: false,
  });
  // The media report is non-gating and never SKIPPED (verify-media.test.ts).
  assert.equal(check(report, "media").result, "PASS");
  assert.equal(check(report, "media").gating, false);
  assert.deepEqual(
    report.checks.map((entry) => [entry.id, entry.result]),
    ["I1", "I2", "I3", "I6", "I7", "orphans", "anomalies", "frozen-counts", "media"].map((id) => [id, "PASS"]),
  );
  // I1 records each table's count(*), including the link owners and anomalies.
  const rows = check(report, "I1").rows!;
  assert.equal(rows["identity.mycashback_link_owner"], expected.linkOwners);
  assert.equal(rows["sync.money_conversion_anomalies"], expected.anomalies);
  assert.equal(typeof report.timings.t_verify_ms, "number");
  assert.ok(report.timings.t_verify_ms >= 0);
});

test("a planted one-byte fidelity change is exactly one I2 failure with an HMAC id and a path", async () => {
  const users = quoted(tableOf("gogocash.users", "users"));
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `UPDATE ${users} SET email = (CASE WHEN left(email, 1) = 'X' THEN 'Y' ELSE 'X' END) || substr(email, 2)
        WHERE id = (SELECT min(id) FROM ${users} WHERE email IS NOT NULL)`,
    );
  });
  assert.equal(report.result, "FAIL");
  const i2 = check(report, "I2");
  assert.equal(i2.result, "FAIL");
  assert.equal(i2.failures, 1);
  assert.deepEqual(
    i2.sample.map(({ ns, path, kind }) => ({ ns, path, kind })),
    [{ ns: "gogocash.users", path: "email", kind: "value" }],
  );
  assert.match(i2.sample[0]!.id ?? "", HMAC_ID);
  assert.equal(check(report, "I1").result, "PASS");
  assert.equal(check(report, "I7").result, "PASS");
  assert.equal(report.checked, report.documents);
  assert.equal(report.equal, report.documents - 1);
});

test("a planted money change in a usermycashbacks numeric cell is an I2 failure and an I3 value and sum failure", async () => {
  const balance = quoted(tableOf("gogocash.usermycashbacks", "usermycashbacks__balance"));
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `UPDATE ${balance} SET amount = amount + 1
        WHERE (parent_id, ordinal) = (SELECT parent_id, ordinal FROM ${balance}
                                       WHERE amount IS NOT NULL ORDER BY parent_id, ordinal LIMIT 1)`,
    );
  });
  const i2 = check(report, "I2");
  assert.equal(i2.result, "FAIL");
  assert.equal(i2.failures, 1);
  assert.equal(i2.sample[0]!.ns, "gogocash.usermycashbacks");
  assert.match(i2.sample[0]!.id ?? "", HMAC_ID);
  assert.match(i2.sample[0]!.path, /^balance\[\d+\]\.amount$/);
  const i3 = check(report, "I3");
  assert.equal(i3.result, "FAIL");
  assert.deepEqual(
    i3.sample.map(({ ns, kind }) => ({ ns, kind })).sort((a, b) => a.kind.localeCompare(b.kind)),
    [
      { ns: "gogocash.usermycashbacks", kind: "sum" },
      { ns: "gogocash.usermycashbacks", kind: "value" },
    ],
  );
  for (const entry of i3.sample) assert.match(entry.id ?? "", HMAC_ID);
  assert.match(i3.sample.find((entry) => entry.kind === "value")!.path, /^balance\[\d+\]\.amount$/);
  assert.equal(check(report, "I1").result, "PASS");
  assert.equal(check(report, "I7").result, "PASS");
});

test("a deleted users row fails I1 for gogocash.users and is one I7 missing id", async () => {
  const users = quoted(tableOf("gogocash.users", "users"));
  const report = await verifyAfter(async (db) => {
    await db.exec(`DELETE FROM ${users} WHERE id = (SELECT max(id) FROM ${users})`);
  });
  assert.equal(report.result, "FAIL");
  const i1 = check(report, "I1");
  assert.equal(i1.result, "FAIL");
  assert.deepEqual(
    i1.sample.map(({ ns, kind }) => ({ ns, kind })),
    [{ ns: "gogocash.users", kind: "count-archive" }],
  );
  const i7 = check(report, "I7");
  assert.equal(i7.failures, 1);
  assert.equal(i7.sample[0]!.kind, "missing");
  assert.equal(i7.sample[0]!.ns, "gogocash.users");
  assert.match(i7.sample[0]!.id ?? "", HMAC_ID);
  assert.equal(check(report, "I2").result, "PASS");
});

test("a copy inserted under a new id is one I7 extra id", async () => {
  const users = quoted(tableOf("gogocash.users", "users"));
  const report = await verifyAfter(async (db) => {
    // The post-load uniques would refuse a copy; this test is about the id set.
    const uniques = await db.query<{ name: string }>(
      `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS name
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE i.indrelid = to_regclass($1) AND i.indisunique AND NOT i.indisprimary`,
      [users],
    );
    for (const { name } of uniques.rows) await db.exec(`DROP INDEX ${name}`);
    await db.exec(
      `CREATE TEMP TABLE planted AS SELECT * FROM ${users} WHERE id = (SELECT min(id) FROM ${users});
       UPDATE planted SET id = 'ffffffffffffffffffffffff';
       INSERT INTO ${users} SELECT * FROM planted;`,
    );
  });
  const i7 = check(report, "I7");
  assert.equal(i7.result, "FAIL");
  assert.equal(i7.failures, 1);
  assert.equal(i7.sample[0]!.kind, "extra");
  assert.match(i7.sample[0]!.id ?? "", HMAC_ID);
  assert.equal(check(report, "I2").result, "PASS");
  assert.equal(check(report, "I1").result, "FAIL");
});

/** The I1 sample as (ns, path, kind), sorted, for exact comparison. */
const i1Entries = (report: VerifyReport) =>
  check(report, "I1")
    .sample.map(({ ns, path, kind }) => ({ ns, path, kind }))
    .sort((a, b) => `${a.ns}|${a.path}|${a.kind}`.localeCompare(`${b.ns}|${b.path}|${b.kind}`));

test("a lost link-owner row and a lost anomaly row each fail I1 against the toPg totals", async () => {
  // I2 rebuilds documents without these two tables, so I1's count is the
  // only check that covers them.
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `DELETE FROM "identity"."mycashback_link_owner"
        WHERE mycashback_id = (SELECT min(mycashback_id) FROM "identity"."mycashback_link_owner");
       DELETE FROM "sync"."money_conversion_anomalies"
        WHERE ctid = (SELECT min(ctid) FROM "sync"."money_conversion_anomalies");`,
    );
  });
  assert.equal(report.result, "FAIL");
  assert.equal(check(report, "I1").failures, 2);
  assert.deepEqual(i1Entries(report), [
    { ns: "*", path: "identity.mycashback_link_owner", kind: "count-toPg" },
    { ns: "*", path: "sync.money_conversion_anomalies", kind: "count-toPg" },
  ]);
  assert.equal(check(report, "I1").rows!["identity.mycashback_link_owner"], expected.linkOwners - 1);
  assert.equal(check(report, "I1").rows!["sync.money_conversion_anomalies"], expected.anomalies - 1);
  // The anomaly reconciliation sees the lost row too.
  assert.equal(check(report, "anomalies").result, "FAIL");
  assert.equal(check(report, "I2").result, "PASS");
  assert.equal(check(report, "I7").result, "PASS");
});

test("a lost child row fails I1 for its child table against toPg", async () => {
  const balance = tableOf("gogocash.usermycashbacks", "usermycashbacks__balance");
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `DELETE FROM ${quoted(balance)}
        WHERE (parent_id, ordinal) = (SELECT parent_id, ordinal FROM ${quoted(balance)} ORDER BY parent_id DESC, ordinal DESC LIMIT 1)`,
    );
  });
  assert.equal(report.result, "FAIL");
  assert.deepEqual(i1Entries(report), [{ ns: "gogocash.usermycashbacks", path: balance, kind: "count-toPg" }]);
  // The parent rebuilt without that item differs from its archive document.
  assert.equal(check(report, "I2").result, "FAIL");
  assert.equal(check(report, "I7").result, "PASS");
});

test("a load report whose archive count disagrees with the archive fails I1 count-load-report", async () => {
  const altered: LoadReport = {
    ...loadReport,
    namespaces: loadReport.namespaces.map((entry) =>
      entry.ns === "gogocash.users" ? { ...entry, archive_documents: entry.archive_documents + 1 } : entry,
    ),
  };
  const report = await verifyAfter(undefined, altered);
  assert.equal(report.result, "FAIL");
  assert.deepEqual(i1Entries(report), [{ ns: "gogocash.users", path: "gogocash.users", kind: "count-load-report" }]);
  assert.equal(check(report, "I2").result, "PASS");
  assert.equal(check(report, "I7").result, "PASS");
});

test("child rows whose parent_id matches no parent are I7 extra-child, before the first parent and after the last", async () => {
  const balance = tableOf("gogocash.usermycashbacks", "usermycashbacks__balance");
  const report = await verifyAfter(async (db) => {
    // Drop any foreign key, which would refuse the orphans; this test is about the verify.
    const keys = await db.query<{ name: string }>(
      "SELECT quote_ident(conname) AS name FROM pg_constraint WHERE conrelid = to_regclass($1) AND contype = 'f'",
      [quoted(balance)],
    );
    for (const { name } of keys.rows) await db.exec(`ALTER TABLE ${quoted(balance)} DROP CONSTRAINT ${name}`);
    // Copies of the first child row under ids below and above every parent id.
    for (const [name, parentId] of [["low", "000000000000000000000000"], ["high", "ffffffffffffffffffffffff"]]) {
      await db.exec(
        `CREATE TEMP TABLE ${name} AS SELECT * FROM ${quoted(balance)} ORDER BY parent_id, ordinal LIMIT 1;
         UPDATE ${name} SET parent_id = '${parentId}';
         INSERT INTO ${quoted(balance)} SELECT * FROM ${name};`,
      );
    }
  });
  const i7 = check(report, "I7");
  assert.equal(i7.result, "FAIL");
  assert.equal(i7.failures, 2);
  assert.deepEqual(
    i7.sample.map(({ ns, path, kind }) => ({ ns, path, kind })),
    [
      { ns: "gogocash.usermycashbacks", path: balance, kind: "extra-child" },
      { ns: "gogocash.usermycashbacks", path: balance, kind: "extra-child" },
    ],
  );
  for (const entry of i7.sample) assert.match(entry.id ?? "", HMAC_ID);
  assert.equal(check(report, "I2").result, "PASS", "an orphan joins no parent");
  assert.deepEqual(i1Entries(report), [{ ns: "gogocash.usermycashbacks", path: balance, kind: "count-toPg" }]);
});

test("the HMAC ids change with the run key, so they cannot be joined across runs", async () => {
  const users = quoted(tableOf("gogocash.users", "users"));
  const plant = async (db: PGlite) => {
    await db.exec(`DELETE FROM ${users} WHERE id = (SELECT max(id) FROM ${users})`);
  };
  const a = await verifyAfter(plant);
  const b = await verifyAfter(plant);
  assert.notEqual(check(a, "I7").sample[0]!.id, check(b, "I7").sample[0]!.id);
});

// ---------------------------------------------------------------- the CLI

async function cli(argv: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main([...argv], { out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("verify on the CLI: load to a PGlite dir, verify it, write verify-report.json, no canary anywhere", async () => {
  const dir = mkdtempSync(join(scratch, "cli-"));
  const archivePath = join(dir, "clean.archive");
  writeFileSync(archivePath, archive);
  const pgliteDir = join(dir, "pglite");
  const common = [
    "--archive", archivePath,
    "--expect-db", EXPECT_DB,
    "--target", "pglite",
    "--pglite-dir", pgliteDir,
    "--register-status", "any",
    "--scope", "present",
  ];
  const load = await cli(["load", ...common, "--out", join(dir, "load")]);
  assert.equal(load.code, 0, load.err);
  const loadReportPath = join(dir, "load", "load-report.json");

  const checked = await cli(["verify", ...common, "--load-report", loadReportPath, "--out", join(dir, "checked"), "--check-args"]);
  assert.equal(checked.code, 0, checked.err);
  assert.throws(() => statSync(join(dir, "checked")), "--check-args creates nothing");
  const deferred = await cli(["verify", ...common, "--load-report", loadReportPath, "--out", join(dir, "deferred"), "--defer-uniques"]);
  assert.equal(deferred.code, 2, "verify refuses the load-only --defer-uniques flag");

  const verify = await cli(["verify", ...common, "--load-report", loadReportPath, "--out", join(dir, "verify")]);
  assert.equal(verify.code, 0, verify.err);
  assert.deepEqual(readdirSync(join(dir, "verify")), ["verify-report.json"]);
  const path = join(dir, "verify", "verify-report.json");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const text = readFileSync(path, "utf8");
  const report = JSON.parse(text) as VerifyReport;
  assert.equal(report.result, "PASS");
  assert.equal(report.checked, report.documents);
  assert.match(verify.out, /^verify: PASS \(I1 PASS, I2 PASS, I3 PASS, I6 PASS, I7 PASS, orphans PASS, anomalies PASS, frozen-counts PASS; media PASS \(non-gating\); 0 SKIPPED; \d+ documents, \d+ checked\)/m);
  for (const [where, body] of [["verify-report.json", text], ["the CLI output", `${load.out}\n${load.err}\n${verify.out}\n${verify.err}`]]) {
    assertNoCanary(body!, where!);
  }
});

test("verify refuses a missing or invalid --load-report with exit 2, and a planted change exits 1", async () => {
  const dir = mkdtempSync(join(scratch, "cli-bad-"));
  const archivePath = join(dir, "clean.archive");
  writeFileSync(archivePath, archive);
  const pgliteDir = join(dir, "pglite");
  const common = [
    "--archive", archivePath,
    "--expect-db", EXPECT_DB,
    "--target", "pglite",
    "--pglite-dir", pgliteDir,
    "--register-status", "any",
    "--scope", "present",
  ];
  assert.equal((await cli(["verify", ...common, "--out", join(dir, "a")])).code, 2);
  const invalid = join(dir, "invalid.json");
  writeFileSync(invalid, JSON.stringify({ version: 2 }));
  assert.equal((await cli(["verify", ...common, "--load-report", invalid, "--out", join(dir, "b")])).code, 2);
  assert.equal((await cli(["verify", ...common, "--load-report", join(dir, "absent.json"), "--out", join(dir, "c")])).code, 2);

  const load = await cli(["load", ...common, "--out", join(dir, "load")]);
  assert.equal(load.code, 0, load.err);
  const db = new PGlite(pgliteDir);
  await db.exec(`DELETE FROM ${quoted(tableOf("gogocash.users", "users"))} WHERE id = (SELECT max(id) FROM ${quoted(tableOf("gogocash.users", "users"))})`);
  await db.close();
  const verify = await cli(["verify", ...common, "--load-report", join(dir, "load", "load-report.json"), "--out", join(dir, "verify")]);
  assert.equal(verify.code, 1, verify.err);
  // No scan 7 source references the deleted user, so orphans stays PASS;
  // the users table no longer holds the archive's count at verify start.
  assert.match(verify.out, /^verify: FAIL \(I1 FAIL, I2 PASS, I3 PASS, I6 PASS, I7 FAIL, orphans PASS, anomalies PASS, frozen-counts FAIL; media PASS \(non-gating\); 0 SKIPPED;/m);
  assertNoCanary(`${verify.out}\n${verify.err}`, "the CLI output");
});
