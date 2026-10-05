// Contract for scripts/pg-backup/pg-restore-verify.sh (issue #3023, slice S3).
//
// The harness runs the real script with /bin/bash (3.2 on macOS, so the
// pre-push gate proves portability) against fake psql and pg_restore on PATH,
// with the real sha256sum. No database, no network. Each fake appends one line
// per call to $FAKE_LOG so a test can assert order, arguments and the absence
// of a call. The real restore is proven by synthetic-roundtrip.sh on two
// postgres:17 containers in the PG Backup Round Trip workflow.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const dir = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(dir, "pg-restore-verify.sh");
const MANIFEST_SQL = resolve(dir, "manifest.sql");

// A value that must never reach argv, stdout, stderr or the call log.
const PASSWORD_SENTINEL = "pgpassword-sentinel-4f1c9a";
// Text the fake pg_restore prints on failure. Real errors can quote row
// values, so the script must not echo stderr by default.
const STDERR_SENTINEL = "leak-fixture-row-value@example.invalid";

const META_C =
  '{"kind":"meta","format":"pg-backup-manifest/v1","server_version_num":170011,"encoding":"UTF8","locale_provider":"c","datcollate":"en_US.utf8","datctype":"en_US.utf8","datlocale":null}';
const TABLE_MIXED =
  '{"kind":"table","schema":"public","table":"Mixed Case","rows":2,"sum":"-918273645546372819","xor":"77"}';
const TABLE_ORDERS =
  '{"kind":"table","schema":"public","table":"orders","rows":3,"sum":"123456789012345678901","xor":"-8"}';
const SEQ_ORDERS =
  '{"kind":"sequence","schema":"public","sequence":"orders_id_seq","owned_by_table":"orders","owned_by_column":"id","covers_max":true}';

function manifestText(lines) {
  return `${["[", ...lines.map((l, i) => (i < lines.length - 1 ? `${l},` : l)), "]"].join("\n")}\n`;
}
const GOOD_MANIFEST = manifestText([META_C, TABLE_MIXED, TABLE_ORDERS, SEQ_ORDERS]);

const FAKES = {
  // CREATE DATABASE (-c) and the manifest recompute (-f) are the only psql
  // calls. The recompute prints $FAKE_RESTORED_MANIFEST.
  psql: `#!/usr/bin/env bash
set -euo pipefail
if [ -n "\${PGPASSWORD:-}" ]; then pw=set; else pw=unset; fi
printf 'psql pgpassword=%s' "$pw" >> "$FAKE_LOG"
for a in "$@"; do printf ' [%s]' "$a" >> "$FAKE_LOG"; done
printf '\\n' >> "$FAKE_LOG"
recompute=0
for a in "$@"; do
  case "$a" in -f|--file=*) recompute=1 ;; esac
done
if [ "$recompute" = 1 ]; then
  if [ "\${FAKE_PSQL_RECOMPUTE_FAIL:-0}" = 1 ]; then
    printf 'psql:manifest.sql:9: ERROR:  fixture failure near %s\\n' "${STDERR_SENTINEL}" >&2
    exit 3
  fi
  cat "$FAKE_RESTORED_MANIFEST"
  exit 0
fi
if [ "\${FAKE_PSQL_CREATE_FAIL:-0}" = 1 ]; then
  printf 'ERROR:  database "restore_verify" already exists\\n' >&2
  exit 1
fi
`,
  pg_restore: `#!/usr/bin/env bash
set -euo pipefail
if [ -n "\${PGPASSWORD:-}" ]; then pw=set; else pw=unset; fi
printf 'pg_restore pgpassword=%s' "$pw" >> "$FAKE_LOG"
for a in "$@"; do printf ' [%s]' "$a" >> "$FAKE_LOG"; done
printf '\\n' >> "$FAKE_LOG"
if [ "\${FAKE_PG_RESTORE_FAIL:-0}" = 1 ]; then
  printf 'pg_restore: error: could not execute query: ERROR:  extension "pg_trgm" is not available\\n' >&2
  printf 'DETAIL:  Key (email)=(%s) already exists.\\n' "${STDERR_SENTINEL}" >&2
  printf 'pg_restore: warning: errors ignored on restore: 1\\n' >&2
  exit 1
fi
`,
};

// Runs the real script. `files` overrides the dump, sidecar and manifest
// contents; `args` replaces the default CLI; `env` adds or (with undefined)
// removes variables.
function runVerify(
  t,
  { args, env = {}, files = {}, restored = GOOD_MANIFEST, summary = false } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "pg-restore-verify-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [bin, work, tmp] = ["bin", "work", "tmp"].map((name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  });
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  }
  const dump = files.dump ?? Buffer.from("PGDMP fixture custom-format bytes\n");
  const dumpPath = join(work, "backup.dump");
  const shaPath = join(work, "backup.dump.sha256");
  const manifestPath = join(work, "backup.dump.manifest.json");
  const restoredPath = join(work, "restored.json");
  const summaryPath = join(work, "summary.txt");
  writeFileSync(dumpPath, dump);
  writeFileSync(
    shaPath,
    files.sha256 ?? `${createHash("sha256").update(dump).digest("hex")}\n`,
  );
  writeFileSync(manifestPath, files.manifest ?? GOOD_MANIFEST);
  writeFileSync(restoredPath, restored);
  const callLog = join(root, "calls.log");
  writeFileSync(callLog, "");
  const cli = args ?? [
    "--dump",
    dumpPath,
    "--sha256",
    shaPath,
    "--manifest",
    manifestPath,
    ...(summary ? ["--summary", summaryPath] : []),
  ];
  const merged = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: root,
    TMPDIR: tmp,
    FAKE_LOG: callLog,
    FAKE_RESTORED_MANIFEST: restoredPath,
    PGHOST: "pg-target.invalid",
    PGPORT: "5432",
    PGUSER: "postgres",
    PGPASSWORD: PASSWORD_SENTINEL,
    ...env,
  };
  const childEnv = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  );
  const result = spawnSync("/bin/bash", [SCRIPT, ...cli], {
    encoding: "utf8",
    env: childEnv,
    timeout: 30_000,
  });
  const calls = readFileSync(callLog, "utf8").split("\n").filter(Boolean);
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: `${result.stdout}${result.stderr}`,
    calls,
    pgCalls: calls.filter((line) => /^(psql|pg_restore) /.test(line)),
    tmpLeft: readdirSync(tmp),
    summaryText: summary ? readFileSync(summaryPath, "utf8") : "",
    paths: { dumpPath, shaPath, manifestPath },
  };
}

function assertNoLeak(run) {
  for (const text of [run.output, run.calls.join("\n")]) {
    assert.ok(!text.includes(PASSWORD_SENTINEL), "PGPASSWORD must never be printed or passed in argv");
  }
}

// --- Usage (exit 2) ----------------------------------------------------------

test("pg-restore-verify.sh > usage errors exit 2 before any pg call", (t) => {
  const cases = [
    { name: "no arguments", args: [] },
    { name: "unknown flag", args: ["--dump", "/x", "--sha256", "/y", "--manifest", "/z", "--verbose"] },
    { name: "flag without a value", args: ["--dump"] },
    { name: "missing --manifest", args: ["--dump", "/x", "--sha256", "/y"] },
  ];
  for (const c of cases) {
    const run = runVerify(t, { args: c.args });
    assert.equal(run.status, 2, `${c.name}: ${run.output}`);
    assert.deepEqual(run.pgCalls, [], c.name);
  }
  for (const bad of ["Restore", "1db", "restore-verify", "a".repeat(64), "x;drop", ""]) {
    const probe = runVerify(t);
    const run = runVerify(t, {
      args: [
        "--dump", probe.paths.dumpPath,
        "--sha256", probe.paths.shaPath,
        "--manifest", probe.paths.manifestPath,
        "--target-db", bad,
      ],
    });
    assert.equal(run.status, 2, `--target-db ${JSON.stringify(bad)}: ${run.output}`);
    assert.deepEqual(run.pgCalls, []);
  }
});

// --- SHA-256 (exit 3) --------------------------------------------------------

test("pg-restore-verify.sh > a dump that does not match its sidecar exits 3 with zero pg calls", (t) => {
  const run = runVerify(t, { files: { sha256: `${"0".repeat(64)}\n` } });
  assert.equal(run.status, 3, run.output);
  assert.deepEqual(run.pgCalls, []);
  assert.match(run.output, /sha256/i);
});

test("pg-restore-verify.sh > a malformed sidecar exits 3 with zero pg calls", (t) => {
  const good = createHash("sha256").update("PGDMP fixture custom-format bytes\n").digest("hex");
  for (const sidecar of [
    "",
    "not-a-hash\n",
    `${good.toUpperCase()}\n`,
    `${good}  backup.dump\n`,
    `${good}\n${good}\n`,
    `${good.slice(1)}\n`,
  ]) {
    const run = runVerify(t, { files: { sha256: sidecar } });
    assert.equal(run.status, 3, `${JSON.stringify(sidecar)}: ${run.output}`);
    assert.deepEqual(run.pgCalls, []);
  }
});

// --- Manifest allowlist (exit 4) -------------------------------------------

test("pg-restore-verify.sh > a manifest outside the allowlist exits 4 with zero pg calls", (t) => {
  const cases = {
    "an extra email key": manifestText([
      META_C,
      '{"kind":"table","schema":"public","table":"orders","rows":3,"sum":"1","xor":"2","email":"leak@example.invalid"}',
    ]),
    "a value-bearing kind": manifestText([META_C, '{"kind":"row","schema":"public","table":"orders","value":"x"}']),
    "a missing opening bracket": `${META_C}\n]\n`,
    "a missing meta line": manifestText([TABLE_ORDERS]),
    "two meta lines": manifestText([META_C, META_C, TABLE_ORDERS]),
    "a sequence value": manifestText([
      META_C,
      '{"kind":"sequence","schema":"public","sequence":"s","owned_by_table":null,"owned_by_column":null,"covers_max":null,"last_value":7}',
    ]),
    "a datcollate with a quote": manifestText([META_C.replace('"datcollate":"en_US.utf8"', `"datcollate":"en_US'utf8"`)]),
    "a datlocale with a quote": manifestText([
      META_C.replace('"locale_provider":"c"', '"locale_provider":"i"').replace('"datlocale":null', `"datlocale":"und'x"`),
    ]),
    "a lowercase encoding": manifestText([META_C.replace('"encoding":"UTF8"', '"encoding":"utf8"')]),
    "an icu provider without a datlocale": manifestText([META_C.replace('"locale_provider":"c"', '"locale_provider":"i"')]),
    "an empty datcollate": manifestText([META_C.replace('"datcollate":"en_US.utf8"', '"datcollate":""')]),
    "a duplicate table": manifestText([META_C, TABLE_ORDERS, TABLE_ORDERS]),
    "a missing comma": `[\n${META_C}\n${TABLE_ORDERS}\n]\n`,
    "a trailing comma on the last object": `[\n${META_C},\n${TABLE_ORDERS},\n]\n`,
  };
  for (const [name, manifest] of Object.entries(cases)) {
    const run = runVerify(t, { files: { manifest } });
    assert.equal(run.status, 4, `${name}: ${run.output}`);
    assert.deepEqual(run.pgCalls, [], name);
    assert.ok(!run.output.includes("leak@example.invalid"), `${name}: a rejected line is never echoed`);
  }
});

// --- Restore (exit 5) --------------------------------------------------------

test("pg-restore-verify.sh > a pg_restore failure exits 5 and never echoes its stderr", (t) => {
  const run = runVerify(t, { env: { FAKE_PG_RESTORE_FAIL: "1" } });
  assert.equal(run.status, 5, run.output);
  assert.ok(!run.output.includes(STDERR_SENTINEL), "pg_restore stderr can carry row values");
  assert.ok(!run.output.includes("pg_trgm"), "not even the first error line is echoed");
  assert.match(run.output, /pg_restore exit=1 error_lines=3\b/);
  assert.equal(run.pgCalls.filter((line) => line.startsWith("psql") && line.includes("[-f]")).length, 0);
  assertNoLeak(run);
});

test("pg-restore-verify.sh > PG_RESTORE_VERIFY_SHOW_ERRORS=1 is the only way to see pg_restore stderr", (t) => {
  const run = runVerify(t, { env: { FAKE_PG_RESTORE_FAIL: "1", PG_RESTORE_VERIFY_SHOW_ERRORS: "1" } });
  assert.equal(run.status, 5);
  assert.match(run.stderr, /extension "pg_trgm" is not available/);
});

test("pg-restore-verify.sh > a CREATE DATABASE failure exits 5 before pg_restore", (t) => {
  const run = runVerify(t, { env: { FAKE_PSQL_CREATE_FAIL: "1" } });
  assert.equal(run.status, 5, run.output);
  assert.ok(!run.calls.some((line) => line.startsWith("pg_restore")));
  assert.ok(!run.output.includes("already exists"), "psql stderr is not echoed either");
});

// --- Compare (exit 6) --------------------------------------------------------

test("pg-restore-verify.sh > a recomputed row-count mismatch exits 6 naming only the table and the counts", (t) => {
  const restored = manifestText([
    META_C,
    TABLE_MIXED,
    TABLE_ORDERS.replace('"rows":3', '"rows":2').replace('"sum":"123456789012345678901"', '"sum":"5"'),
    SEQ_ORDERS,
  ]);
  const run = runVerify(t, { restored });
  assert.equal(run.status, 6, run.output);
  const mismatch = run.output.split("\n").filter((line) => /^(MISMATCH|MISSING|EXTRA) /.test(line));
  assert.deepEqual(mismatch, ["MISMATCH public.orders rows source=3 restored=2"]);
  for (const hash of ["123456789012345678901", "-918273645546372819", '"sum"', '"xor"']) {
    assert.ok(!run.output.includes(hash), `checksums are never printed (${hash})`);
  }
  assertNoLeak(run);
});

test("pg-restore-verify.sh > a checksum-only difference exits 6 without printing either checksum", (t) => {
  const restored = manifestText([META_C, TABLE_MIXED.replace('"xor":"77"', '"xor":"78"'), TABLE_ORDERS, SEQ_ORDERS]);
  const run = runVerify(t, { restored });
  assert.equal(run.status, 6, run.output);
  assert.match(run.output, /^MISMATCH public\.Mixed Case checksum$/m);
  assert.ok(!/\b7[78]\b/.test(run.output));
});

test("pg-restore-verify.sh > missing and extra tables and a sequence difference each exit 6", (t) => {
  const cases = [
    {
      restored: manifestText([META_C, TABLE_ORDERS, SEQ_ORDERS]),
      line: "MISSING public.Mixed Case rows source=2 restored=-",
    },
    {
      restored: manifestText([
        META_C,
        TABLE_MIXED,
        TABLE_ORDERS,
        '{"kind":"table","schema":"extra","table":"surprise","rows":4,"sum":"1","xor":"1"}',
        SEQ_ORDERS,
      ]),
      line: "EXTRA extra.surprise rows source=- restored=4",
    },
    {
      restored: manifestText([META_C, TABLE_MIXED, TABLE_ORDERS, SEQ_ORDERS.replace('"covers_max":true', '"covers_max":false')]),
      line: "MISMATCH sequence public.orders_id_seq covers_max source=true restored=false",
    },
    {
      restored: manifestText([META_C, TABLE_MIXED, TABLE_ORDERS]),
      line: "MISSING sequence public.orders_id_seq",
    },
    {
      restored: manifestText([
        META_C,
        TABLE_MIXED,
        TABLE_ORDERS,
        SEQ_ORDERS.replace('"owned_by_column":"id"', '"owned_by_column":"other"'),
      ]),
      line: "MISMATCH sequence public.orders_id_seq owned_by",
    },
  ];
  for (const c of cases) {
    const run = runVerify(t, { restored: c.restored });
    assert.equal(run.status, 6, run.output);
    assert.ok(run.output.split("\n").includes(c.line), `expected ${c.line} in:\n${run.output}`);
  }
});

test("pg-restore-verify.sh > a table only in the restored copy is EXTRA even when the source manifest holds no table", (t) => {
  // An empty source list once made awk read the restored list as the source,
  // which reported the extra table as MISSING with the restored count.
  const run = runVerify(t, {
    files: { manifest: manifestText([META_C]) },
    restored: manifestText([
      META_C,
      '{"kind":"table","schema":"public","table":"intruder","rows":3,"sum":"1","xor":"1"}',
      SEQ_ORDERS,
    ]),
  });
  assert.equal(run.status, 6, run.output);
  const diff = run.output.split("\n").filter((line) => /^(MISMATCH|MISSING|EXTRA) /.test(line));
  assert.deepEqual(diff, ["EXTRA public.intruder rows source=- restored=3", "EXTRA sequence public.orders_id_seq"]);
});

test("pg-restore-verify.sh > a recompute failure or an invalid recomputed manifest exits 6", (t) => {
  const failed = runVerify(t, { env: { FAKE_PSQL_RECOMPUTE_FAIL: "1" } });
  assert.equal(failed.status, 6, failed.output);
  assert.ok(!failed.output.includes(STDERR_SENTINEL));
  const invalid = runVerify(t, { restored: `[\n${META_C},\n{"kind":"table","value":"leak@example.invalid"}\n]\n` });
  assert.equal(invalid.status, 6, invalid.output);
  assert.ok(!invalid.output.includes("leak@example.invalid"));
});

// --- Require rows (exit 7) ---------------------------------------------------

test("pg-restore-verify.sh > an empty manifest with --require-rows exits 7", (t) => {
  const empty = manifestText([META_C]);
  const probe = runVerify(t, { files: { manifest: empty }, restored: empty });
  assert.equal(probe.status, 0, `an empty manifest passes without --require-rows: ${probe.output}`);
  assert.match(probe.stdout, /^PASS tables=0 rows=0$/m);

  const run = runVerify(t, {
    files: { manifest: empty },
    restored: empty,
    args: [
      "--dump", probe.paths.dumpPath,
      "--sha256", probe.paths.shaPath,
      "--manifest", probe.paths.manifestPath,
      "--require-rows",
    ],
  });
  // The CLI points at probe's input files, which stay on disk until the test
  // ends and hold the same content this run wrote for itself.
  assert.equal(run.status, 7, run.output);

  const zeroRows = manifestText([META_C, '{"kind":"table","schema":"public","table":"t","rows":0,"sum":"0","xor":"0"}']);
  const zero = runVerify(t, { files: { manifest: zeroRows }, restored: zeroRows });
  const zeroRun = runVerify(t, {
    files: { manifest: zeroRows },
    restored: zeroRows,
    args: [
      "--dump", zero.paths.dumpPath,
      "--sha256", zero.paths.shaPath,
      "--manifest", zero.paths.manifestPath,
      "--require-rows",
    ],
  });
  assert.equal(zeroRun.status, 7, "one table with 0 rows is still empty");
});

// --- PASS --------------------------------------------------------------------

test("pg-restore-verify.sh > PASS restores with all five safety flags and keeps PGPASSWORD out of argv", (t) => {
  const restored = manifestText([META_C.replace("170011", "170012"), TABLE_MIXED, TABLE_ORDERS, SEQ_ORDERS]);
  const run = runVerify(t, { restored, summary: true });
  assert.equal(run.status, 0, run.output);
  assert.equal(run.stderr, "");
  assert.match(run.stdout, /^PASS tables=2 rows=5$/m);
  assertNoLeak(run);

  assert.equal(run.pgCalls.length, 3, run.calls.join("\n"));
  const [create, restore, recompute] = run.pgCalls;
  assert.match(create, /^psql pgpassword=set /);
  assert.match(create, /\[--dbname=postgres\]/);
  assert.match(
    create,
    /CREATE DATABASE "restore_verify" TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'en_US\.utf8' LC_CTYPE 'en_US\.utf8'\]/,
  );

  assert.match(restore, /^pg_restore pgpassword=set /);
  for (const flag of [
    "--exit-on-error",
    "--no-owner",
    "--no-acl",
    "--no-subscriptions",
    "--no-publications",
    "--dbname=restore_verify",
  ]) {
    assert.ok(restore.includes(`[${flag}]`), `pg_restore argv carries ${flag}: ${restore}`);
  }
  assert.ok(restore.endsWith(`[${run.paths.dumpPath}]`), "the dump is the last argument");

  assert.match(recompute, /^psql pgpassword=set /);
  assert.match(recompute, /\[--dbname=restore_verify\]/);
  assert.ok(
    recompute.indexOf("[BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY]") <
      recompute.indexOf(`[${MANIFEST_SQL}]`) &&
      recompute.indexOf(`[${MANIFEST_SQL}]`) < recompute.indexOf("[COMMIT]"),
    `recompute runs BEGIN, -f manifest.sql, COMMIT in order: ${recompute}`,
  );
  for (const flag of ["[-X]", "[-q]", "[-A]", "[-t]", "[ON_ERROR_STOP=1]"]) {
    assert.ok(recompute.includes(flag), `recompute psql carries ${flag}`);
  }

  assert.equal(run.summaryText, "tables=2\nrows=5\nresult=PASS\n");
  assert.deepEqual(run.tmpLeft, [], "the work directory is removed");
});

test("pg-restore-verify.sh > --target-db and PG_BACKUP_MANIFEST_SQL are honoured", (t) => {
  const probe = runVerify(t);
  const altSql = join(dirname(probe.paths.dumpPath), "alt-manifest.sql");
  writeFileSync(altSql, "-- fixture\n");
  const run = runVerify(t, {
    env: { PG_BACKUP_MANIFEST_SQL: altSql },
    args: [
      "--dump", probe.paths.dumpPath,
      "--sha256", probe.paths.shaPath,
      "--manifest", probe.paths.manifestPath,
      "--target-db", "restore_n3",
    ],
  });
  assert.equal(run.status, 0, run.output);
  assert.match(run.pgCalls[0], /CREATE DATABASE "restore_n3" /);
  assert.ok(run.pgCalls[1].includes("[--dbname=restore_n3]"));
  assert.ok(run.pgCalls[2].includes(`[${altSql}]`));
});

test("pg-restore-verify.sh > CREATE DATABASE follows the manifest's ICU and builtin locale providers", (t) => {
  const icu = META_C.replace('"locale_provider":"c"', '"locale_provider":"i"').replace('"datlocale":null', '"datlocale":"und-x-icu"');
  const builtin = META_C.replace('"locale_provider":"c"', '"locale_provider":"b"').replace('"datlocale":null', '"datlocale":"C.UTF-8"');
  const cases = [
    [icu, /LOCALE_PROVIDER icu ICU_LOCALE 'und-x-icu' LC_COLLATE 'en_US\.utf8' LC_CTYPE 'en_US\.utf8'\]/],
    [builtin, /LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C\.UTF-8' LC_COLLATE 'en_US\.utf8' LC_CTYPE 'en_US\.utf8'\]/],
  ];
  for (const [meta, expected] of cases) {
    const manifest = manifestText([meta, TABLE_ORDERS]);
    const run = runVerify(t, { files: { manifest }, restored: manifest });
    assert.equal(run.status, 0, run.output);
    assert.match(run.pgCalls[0], expected);
  }
});

test("pg-restore-verify.sh > a failing run still writes a value-free summary", (t) => {
  const run = runVerify(t, { env: { FAKE_PG_RESTORE_FAIL: "1" }, summary: true });
  assert.equal(run.status, 5);
  assert.equal(run.summaryText, "tables=2\nrows=5\nresult=RESTORE_FAILED\n");
});

// --- Static contract ---------------------------------------------------------

test("pg-restore-verify.sh > static safety contract", () => {
  const script = readFileSync(SCRIPT, "utf8");
  const code = script.replace(/^\s*#.*$/gm, "");
  assert.match(script, /^#!\/usr\/bin\/env bash\nset -euo pipefail$/m);
  assert.match(code, /umask 077/);
  assert.doesNotMatch(code, /set -x|xtrace/, "never trace: the environment carries PGPASSWORD");
  assert.doesNotMatch(code, /\$\{?PGPASSWORD/, "the script never reads the password; libpq does");
  assert.doesNotMatch(code, /\bdeclare -A\b|\bmapfile\b|\breadarray\b|\$\{[a-zA-Z_]+,,\}|\bcoproc\b/, "bash 3.2-safe");
  assert.doesNotMatch(code, /DROP DATABASE/i, "the verifier never drops a database");
});

test("manifest.sql > shape contract", () => {
  const sql = readFileSync(MANIFEST_SQL, "utf8");
  const code = sql.replace(/--.*$/gm, "");
  assert.doesNotMatch(code, /^\s*(BEGIN|COMMIT|START TRANSACTION|ROLLBACK)\b/im, "the caller owns the transaction");
  assert.doesNotMatch(code, /json_build_object|jsonb_build_object/, "json_build_object adds spaces");
  assert.doesNotMatch(code, /string_agg\([^)]*\(r\.\*\)/, "row text is never aggregated");
  assert.match(code, /^\\gexec$/m);
  for (const setting of [
    "SET LOCAL TimeZone = 'UTC';",
    "SET LOCAL DateStyle = 'ISO, YMD';",
    "SET LOCAL IntervalStyle = 'postgres';",
    "SET LOCAL extra_float_digits = 3;",
    "SET LOCAL bytea_output = 'hex';",
    "SET LOCAL lc_monetary = 'C';",
    "SET LOCAL search_path = 'pg_catalog';",
    "SET LOCAL row_security = off;",
    // A role or database default must not cancel the one long statement or
    // end the transaction that holds the snapshot (pg_dump zeroes the same
    // settings). lock_timeout stays bounded, as pg_dump's --lock-wait-timeout.
    "SET LOCAL statement_timeout = 0;",
    "SET LOCAL transaction_timeout = 0;",
    "SET LOCAL lock_timeout = '300s';",
  ]) {
    assert.ok(code.includes(setting), `manifest.sql pins ${setting}`);
  }
  assert.match(code, /FROM ONLY %I\.%I AS r/);
  assert.match(code, /hashtextextended\(\(r\.\*\)::text, 0\)/);
  assert.match(code, /deptype = 'e'/, "extension members are excluded");
  assert.doesNotMatch(code, /"last_value"|\\"last_value/, "sequence values are never emitted");
});

test("synthetic-seed.sql > ASCII only, and the role password comes from \\getenv", () => {
  const seed = readFileSync(resolve(dir, "fixtures/synthetic-seed.sql"), "utf8");
  assert.doesNotMatch(seed, /[^\x09\x0a\x20-\x7e]/, "ASCII only; use E'\\u00e9' escapes");
  assert.match(seed, /^\\getenv backup_ro_password PGRT_BACKUP_RO_PASSWORD$/m);
  assert.match(seed, /PASSWORD :'backup_ro_password';/);
  assert.match(seed, /GRANT pg_read_all_data TO backup_ro WITH INHERIT TRUE;/);
});
