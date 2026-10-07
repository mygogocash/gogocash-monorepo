// `migration-loader load` (#3022): argument and input refusals exit 2 before
// any archive byte is read or any connection is made, --check-args proves an
// invocation without either, and a PASS run writes load-report.json into a
// new private directory outside the repository.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { main } from "../src/cli.ts";
import { EXIT } from "../src/io.ts";
import { archiveOf, cleanDocs, EXPECT_DB, REPO_ROOT } from "./support/loader-archive.ts";

const root = mkdtempSync(join(tmpdir(), "cli-load-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

const KEY = "mongo/railway-2026-10-01T044029Z.archive.gz";
let serial = 0;
const fresh = (name: string) => join(root, `${name}-${(serial += 1)}`);

/** An empty ledger entries directory, or one holding a purge applied at `appliedAt`. */
function ledger(appliedAt?: string): string {
  const dir = fresh("entries");
  mkdirSync(dir, { recursive: true });
  if (appliedAt !== undefined) {
    writeFileSync(
      join(dir, "purge-identity-documents.md"),
      [
        "---",
        "step_id: purge-identity-documents",
        "environment: production",
        "plan_digest: 0123456789abcdef",
        "operator: founder",
        "approver: founder",
        'approval_quote: "approved"',
        "approved_at: 2026-09-30T00:00:00Z",
        `applied_at: ${appliedAt}`,
        "pre_counts: none",
        "post_counts: none",
        "run_id: dashboard",
        "result: PASS",
        "---",
        "",
        "Recorded.",
        "",
      ].join("\n"),
    );
  }
  return dir;
}

async function run(argv: readonly string[], deps: { ledgerEntriesDir?: string } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["load", ...argv], { out: (line) => out.push(line), err: (line) => err.push(line) }, {
    ledgerEntriesDir: deps.ledgerEntriesDir ?? ledger(),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const base = (overrides: Record<string, string | null> = {}) => {
  const flags: Record<string, string | null> = {
    "--archive": join(root, "does-not-exist.archive.gz"),
    "--expect-db": EXPECT_DB,
    "--target": "pglite",
    "--register-status": "any",
    "--scope": "present",
    "--out": fresh("out"),
    ...overrides,
  };
  return Object.entries(flags).flatMap(([flag, value]) => (value === null ? [] : [flag, value]));
};

test("an unknown command or flag is a usage error", async () => {
  const unknownCommand = await main(["unload"], { out: () => {}, err: () => {} });
  assert.equal(unknownCommand, EXIT.USAGE);
  assert.equal((await run([...base(), "--force"])).code, EXIT.USAGE);
  assert.equal((await run([...base(), "--target", "pglite"])).code, EXIT.USAGE, "a repeated flag");
  assert.equal((await run(base({ "--target": "sqlite" }))).code, EXIT.USAGE);
  assert.equal((await run(base({ "--scope": "some" }))).code, EXIT.USAGE);
  assert.equal((await run(base({ "--expect-db": "admin" }))).code, EXIT.USAGE);
});

test("--defer-uniques is a load-only switch accepted by --check-args", async () => {
  const checked = await run([...base(), "--defer-uniques", "--check-args"]);
  assert.equal(checked.code, EXIT.PASS, checked.err);
  assert.match(checked.out, /arguments ok/);
  const repeated = await run([...base(), "--defer-uniques", "--defer-uniques", "--check-args"]);
  assert.equal(repeated.code, EXIT.USAGE);
});

test("--out must be given, outside the repository, and new or empty", async () => {
  assert.equal((await run(base({ "--out": null }))).code, EXIT.USAGE);
  const inside = join(REPO_ROOT, "apps/migration-loader/.tmp-out-refused");
  const refused = await run(base({ "--out": inside }));
  assert.equal(refused.code, EXIT.USAGE);
  assert.match(refused.err, /OUT_INSIDE_REPOSITORY/);
  assert.equal(existsSync(inside), false);
  const full = fresh("full");
  mkdirSync(full);
  writeFileSync(join(full, "earlier.json"), "{}");
  const notEmpty = await run(base({ "--out": full }));
  assert.equal(notEmpty.code, EXIT.USAGE);
  assert.match(notEmpty.err, /OUT_NOT_EMPTY/);
});

test("--target psql needs --archive-key, and the pglite and psql flags do not mix", async () => {
  assert.equal((await run(base({ "--target": "psql" }))).code, EXIT.USAGE);
  assert.equal((await run(base({ "--psql": "/usr/bin/psql" }))).code, EXIT.USAGE);
  assert.equal((await run(base({ "--target": "psql", "--archive-key": KEY, "--pglite-dir": fresh("pg") }))).code, EXIT.USAGE);
});

test("the committed register is all proposed, so the default --register-status signed refuses it", async () => {
  const refused = await run([...base({ "--register-status": null }), "--check-args"]);
  assert.equal(refused.code, EXIT.USAGE);
  assert.match(refused.err, /register-not-signed/);
});

test("the HMAC key file must be mode 0600 and hold at least 32 bytes of hex", async () => {
  const loose = fresh("loose.key");
  writeFileSync(loose, `${"ab".repeat(32)}\n`);
  chmodSync(loose, 0o644);
  const looseRun = await run([...base(), "--hmac-key-file", loose, "--check-args"]);
  assert.equal(looseRun.code, EXIT.USAGE);
  assert.match(looseRun.err, /hmac-key-mode/);

  const short = fresh("short.key");
  writeFileSync(short, `${"ab".repeat(31)}\n`, { mode: 0o600 });
  chmodSync(short, 0o600);
  const shortRun = await run([...base(), "--hmac-key-file", short, "--check-args"]);
  assert.equal(shortRun.code, EXIT.USAGE);
  assert.match(shortRun.err, /hmac-key-invalid/);
  assert.ok(!shortRun.err.includes("abab"), "the key never reaches the output");

  const good = fresh("good.key");
  writeFileSync(good, `${"ab".repeat(32)}\n`, { mode: 0o600 });
  chmodSync(good, 0o600);
  assert.equal((await run([...base(), "--hmac-key-file", good, "--check-args"])).code, EXIT.PASS);
});

test("--check-args passes with an archive that does not exist and creates nothing", async () => {
  const out = fresh("out");
  const checked = await run([...base({ "--out": out }), "--check-args"]);
  assert.equal(checked.code, EXIT.PASS, checked.err);
  assert.match(checked.out, /arguments ok/);
  assert.equal(existsSync(out), false);
});

test("--check-args enforces the archive-age rule on --archive-key", async () => {
  const stale = await run([...base({ "--archive-key": KEY }), "--check-args"], {
    ledgerEntriesDir: ledger("2026-10-02T10:00:00Z"),
  });
  assert.equal(stale.code, EXIT.USAGE);
  assert.match(stale.err, /ARCHIVE_NOT_NEWER_THAN_LAST_APPLY/);
  assert.ok(!stale.err.includes(KEY), "the key is never echoed");

  const newer = await run([...base({ "--archive-key": KEY }), "--check-args"], {
    ledgerEntriesDir: ledger("2026-09-30T10:00:00Z"),
  });
  assert.equal(newer.code, EXIT.PASS, newer.err);

  const badKey = await run([...base({ "--archive-key": "mongo/latest.archive.gz" }), "--check-args"]);
  assert.equal(badKey.code, EXIT.USAGE);
  assert.match(badKey.err, /ARCHIVE_KEY_INVALID/);

  const psql = await run([...base({ "--target": "psql", "--archive-key": KEY }), "--check-args"]);
  assert.equal(psql.code, EXIT.PASS, "--check-args never connects");
});

test("a PASS run writes load-report.json, mode 0600, into a private --out", async () => {
  const archive = fresh("clean.archive");
  writeFileSync(archive, archiveOf(cleanDocs()));
  const out = fresh("out");
  const result = await run(base({ "--archive": archive, "--out": out }));
  assert.equal(result.code, EXIT.PASS, result.err);
  const path = join(out, "load-report.json");
  assert.equal(statSync(out).mode & 0o777, 0o700);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const report = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(report.version, 1);
  assert.equal(report.result, "PASS");
  assert.match(result.out, /PASS/);
  // No --archive-key (pglite only) and no oplog: there is no start to stamp.
  assert.equal(report.t0_source, "empty-oplog");
  assert.equal(report.t0, null);
});

test("with --archive-key and an empty archive oplog, T0 is the key's stamp minus 10 minutes (plan §6.1)", async () => {
  const archive = fresh("clean.archive");
  writeFileSync(archive, archiveOf(cleanDocs()));
  const out = fresh("out");
  const result = await run(base({ "--archive": archive, "--archive-key": KEY, "--out": out }));
  assert.equal(result.code, EXIT.PASS, result.err);
  const report = JSON.parse(readFileSync(join(out, "load-report.json"), "utf8"));
  assert.equal(report.t0_source, "archive-key-minus-10m");
  assert.deepEqual(report.t0, { t: Date.UTC(2026, 9, 1, 4, 40, 29) / 1000 - 600, i: 0 });
});
