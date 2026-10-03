// Contract for the Postgres → R2 producer, scripts/pg-backup/pg-r2-backup.sh
// (#3023, Amendment A1: PlanetScale Postgres 17, plain pg_dump).
//
// The harness runs the real script against fake pg_dump, psql, aws, curl,
// sleep and timeout on PATH=<bin>:/usr/bin:/bin:/usr/sbin:/sbin: no network,
// no Postgres, no R2. Each fake appends one line per call to $FAKE_LOG, so a
// test can assert the order of calls and the environment each call received
// (variable NAMES only, never values). The synthetic round trip on real
// postgres:17 containers is the receipt for the libpq and pg_dump paths.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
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
const SCRIPT = resolve(dir, "pg-r2-backup.sh");
// Read lazily, so a missing script fails each test rather than the import.
const readScript = () => readFileSync(SCRIPT, "utf8");

const PRIMARY = {
  account: "primary-acct",
  keyId: "fixture-primary-key-id",
  secret: "fixture-primary-secret",
  bucket: "pg-primary-bucket",
};
const OFFSITE = {
  account: "offsite-acct",
  keyId: "fixture-offsite-key-id",
  secret: "fixture-offsite-secret",
  bucket: "pg-offsite-bucket",
};
const URL_SENTINEL = "url-sentinel";
const DB_HOST = `db-${URL_SENTINEL}.invalid`;
const DATABASE_URL = `postgresql://backup_ro@${DB_HOST}:5432/gogocash?sslmode=verify-full&sslrootcert=system`;
const PASSWORD_SENTINEL = "pw-sentinel-c0ffee";
const SNAPSHOT_ID = "00000003-0000001B-1";
const DEADMAN_URL = "https://deadman.invalid/fixture";
const STAMP = String.raw`\d{4}-\d{2}-\d{2}T\d{6}Z`;
const BASE_RE = new RegExp(`^pg/gogocash-prod-${STAMP}\\.dump$`);

const MANIFEST_LINES = [
  "[",
  '{"kind":"meta","format":"pg-backup-manifest/v1","server_version_num":170006,"encoding":"UTF8","locale_provider":"c","datcollate":"C.UTF-8","datctype":"C.UTF-8","datlocale":null},',
  '{"kind":"table","schema":"public","table":"orders","rows":5,"sum":"-9007199254740993","xor":"42"},',
  '{"kind":"table","schema":"public","table":"we\\"ird name","rows":3,"sum":"7","xor":"-7"},',
  '{"kind":"sequence","schema":"public","sequence":"orders_id_seq","owned_by_table":"orders","owned_by_column":"id","covers_max":true}',
  "]",
];
const MANIFEST = `${MANIFEST_LINES.join("\n")}\n`;

// --- Fakes -------------------------------------------------------------------
// Sourced by every fake. fake_env records whether PGPASSWORD holds the expected
// password (set), another value (wrong) or nothing (unset), the umask, and the
// NAMES of exported PG* and AWS_* variables. fake_hit implements the failure
// knobs: RULES is "glob=N ...", and the first N calls whose subject matches a
// glob fail.
const FAKE_LIB = `
fake_env() {
  local pw=unset names
  if [ -n "\${PGPASSWORD:-}" ]; then
    if [ "$PGPASSWORD" = "\${FAKE_EXPECT_PASSWORD:-}" ]; then pw=set; else pw=wrong; fi
  fi
  names="$( { compgen -e | grep -E '^(PG|AWS_)' || true; } | LC_ALL=C sort | tr '\\n' ',')"
  printf 'pgpassword=%s umask=%s env=%s' "$pw" "$(umask)" "\${names%,}"
}
fake_hit() {
  local rules="$1" subject="$2" i=0 rule pattern limit count file
  set -f
  for rule in $rules; do
    i=$((i + 1))
    pattern="\${rule%=*}"
    limit="\${rule##*=}"
    case "$subject" in
      $pattern)
        file="$FAKE_STATE/$3.$i"
        count=$(( $(cat "$file" 2>/dev/null || echo 0) + 1 ))
        echo "$count" > "$file"
        set +f
        [ "$count" -le "$limit" ]
        return
        ;;
    esac
  done
  set +f
  return 1
}
`;

const FAKES = {
  // Objects land under $FAKE_R2/<account>/<bucket>/<key>, where <account> is
  // the endpoint's first label, so the two accounts are separate stores.
  aws: `#!/usr/bin/env bash
set -euo pipefail
. "$FAKE_LIB"
read_timeout='' endpoint='' args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --cli-read-timeout) read_timeout="$2"; shift 2 ;;
    --cli-connect-timeout) shift 2 ;;
    --endpoint-url) endpoint="$2"; shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
host="\${endpoint#https://}"
account="\${host%%.*}"
info="$(fake_env) akid=\${AWS_ACCESS_KEY_ID:-} secret=\${AWS_SECRET_ACCESS_KEY:-} host=$host region=\${AWS_DEFAULT_REGION:-} req=\${AWS_REQUEST_CHECKSUM_CALCULATION:-} resp=\${AWS_RESPONSE_CHECKSUM_VALIDATION:-} rt=$read_timeout"
set -- "\${args[@]}"
op="$1 $2"
shift 2
case "$op" in
  's3 cp')
    src="$1" dest="\${2#s3://}"
    printf 'aws s3 cp %s | %s\\n' "$dest" "$info" >> "$FAKE_LOG"
    if fake_hit "\${FAKE_FAIL_PUT:-}" "$account/$dest" put; then
      printf 'upload failed: %s to s3://%s An error occurred (InternalError) when calling the PutObject operation via %s\\n' "$src" "$dest" "$endpoint" >&2
      exit 1
    fi
    mkdir -p "$(dirname "$FAKE_R2/$account/$dest")"
    cp "$src" "$FAKE_R2/$account/$dest"
    printf 'upload: %s to s3://%s\\n' "$src" "$dest"
    ;;
  's3api '*)
    bucket='' key='' source=''
    while [ $# -gt 0 ]; do
      case "$1" in
        --bucket) bucket="$2"; shift 2 ;;
        --key) key="$2"; shift 2 ;;
        --copy-source) source="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    object="$FAKE_R2/$account/$bucket/$key"
    case "$op" in
      's3api head-object')
        printf 'aws s3api head-object %s/%s | %s\\n' "$bucket" "$key" "$info" >> "$FAKE_LOG"
        if [ ! -f "$object" ]; then
          printf 'An error occurred (404) when calling the HeadObject operation: Not Found via %s\\n' "$endpoint" >&2
          exit 254
        fi
        size="$(wc -c < "$object" | tr -d ' ')"
        if fake_hit "\${FAKE_HEAD_SHORT:-}" "$account/$bucket/$key" head; then
          size=$((size - 1))
        fi
        printf '%s\\n' "$size"
        ;;
      's3api copy-object')
        printf 'aws s3api copy-object %s %s/%s | %s\\n' "$source" "$bucket" "$key" "$info" >> "$FAKE_LOG"
        if fake_hit "\${FAKE_FAIL_COPY:-}" "$account/$bucket/$key" copy; then
          printf 'An error occurred (AccessDenied) when calling the CopyObject operation via %s\\n' "$endpoint" >&2
          exit 254
        fi
        mkdir -p "$(dirname "$object")"
        cp "$FAKE_R2/$account/$source" "$object"
        printf '{"CopyObjectResult":{}}\\n'
        ;;
      's3api delete-object')
        printf 'aws s3api delete-object %s/%s | %s\\n' "$bucket" "$key" "$info" >> "$FAKE_LOG"
        if fake_hit "\${FAKE_FAIL_DELETE:-}" "$account/$bucket/$key" delete; then
          printf 'An error occurred (AccessDenied) when calling the DeleteObject operation via %s\\n' "$endpoint" >&2
          exit 254
        fi
        rm -f "$object"
        ;;
      *)
        printf 'aws %s UNEXPECTED | %s\\n' "$op" "$info" >> "$FAKE_LOG"
        exit 2
        ;;
    esac
    ;;
  *)
    printf 'aws %s UNEXPECTED | %s\\n' "$op" "$info" >> "$FAKE_LOG"
    exit 2
    ;;
esac
`,
  // Two modes, as in the script: with -c it is the manifest session and prints
  // $FAKE_MANIFEST; without, it is the exporter session, which answers the
  // snapshot export on stdout and logs each statement it reads from stdin.
  // Both echo the connection target to stderr, as libpq errors do, so a test
  // can prove the script never replays it.
  psql: `#!/usr/bin/env bash
set -euo pipefail
. "$FAKE_LIB"
info="$(fake_env) appname=\${PGAPPNAME:-}"
flags='' parts='' manifest=0 dbname=''
while [ $# -gt 0 ]; do
  case "$1" in
    -c) manifest=1; parts="$parts c=[$2]"; shift 2 ;;
    -f) parts="$parts f=[$2]"; shift 2 ;;
    -v) flags="$flags -v $2"; shift 2 ;;
    --dbname=*) dbname="\${1#--dbname=}"; flags="$flags --dbname=<redacted>"; shift ;;
    *) flags="$flags $1"; shift ;;
  esac
done
if [ "$manifest" = 1 ]; then
  printf 'psql manifest%s flags=[%s] | %s\\n' "$parts" "\${flags# }" "$info" >> "$FAKE_LOG"
  printf 'psql: notice: fixture manifest session on %s\\n' "$dbname" >&2
  if [ "\${FAKE_MANIFEST_EXIT:-0}" != 0 ]; then
    exit "$FAKE_MANIFEST_EXIT"
  fi
  cat "$FAKE_MANIFEST"
  exit 0
fi
printf 'psql exporter open flags=[%s] | %s\\n' "\${flags# }" "$info" >> "$FAKE_LOG"
printf 'psql: notice: fixture exporter session on %s\\n' "$dbname" >&2
if [ "\${FAKE_EXPORTER:-ok}" = die-early ]; then
  printf 'psql: error: connection to %s failed\\n' "$dbname" >&2
  exit 2
fi
while IFS= read -r statement; do
  printf 'psql exporter statement %s\\n' "$statement" >> "$FAKE_LOG"
  if [ "$statement" = 'SELECT pg_export_snapshot();' ]; then
    printf '%s\\n' "\${FAKE_SNAPSHOT_ID-${SNAPSHOT_ID}}"
  fi
done
printf 'psql exporter closed\\n' >> "$FAKE_LOG"
exit "\${FAKE_EXPORTER_EXIT:-0}"
`,
  pg_dump: `#!/usr/bin/env bash
set -euo pipefail
. "$FAKE_LIB"
info="$(fake_env) appname=\${PGAPPNAME:-}"
args='' out='' dbname=''
for a in "$@"; do
  case "$a" in
    --dbname=*) dbname="\${a#--dbname=}"; args="$args --dbname=<redacted>" ;;
    --file=*) out="\${a#--file=}"; args="$args $a" ;;
    *) args="$args $a" ;;
  esac
done
printf 'pg_dump%s | %s\\n' "$args" "$info" >> "$FAKE_LOG"
ls -A "$TMPDIR" >> "$FAKE_STATE/tmp-seen"
printf 'pg_dump: fixture progress on %s\\n' "$dbname" >&2
if [ "\${FAKE_PG_DUMP_EXIT:-0}" != 0 ]; then
  printf 'pg_dump: error: connection to %s failed\\n' "$dbname" >&2
  exit "$FAKE_PG_DUMP_EXIT"
fi
{ printf '%s fixture custom-format archive\\n' "\${FAKE_DUMP_MAGIC:-PGDMP}"; head -c 4096 /dev/zero; } > "$out"
`,
  curl: `#!/usr/bin/env bash
. "$FAKE_LIB"
printf 'curl %s | %s\\n' "$*" "$(fake_env)" >> "$FAKE_LOG"
exit "\${FAKE_CURL_EXIT:-0}"
`,
  // macOS has no timeout(1); Debian does. Record the options, the bound and
  // the command name, then run the command. FAKE_TIMEOUT_EXPIRE=<command>
  // makes that command's bound expire: it never runs and timeout exits 124.
  timeout: `#!/usr/bin/env bash
opts=''
while [ $# -gt 0 ]; do
  case "$1" in
    -s|-k) opts="$opts $1 $2"; shift 2 ;;
    *) break ;;
  esac
done
printf 'timeout%s %s %s\\n' "$opts" "$1" "$2" >> "$FAKE_LOG"
shift
if [ -n "\${FAKE_TIMEOUT_EXPIRE:-}" ] && [ "$1" = "$FAKE_TIMEOUT_EXPIRE" ]; then
  exit 124
fi
exec "$@"
`,
  // Never really sleep: record the backoff so the schedule itself is asserted.
  sleep: `#!/usr/bin/env bash
printf 'sleep %s\\n' "$1" >> "$FAKE_LOG"
`,
};

function listObjects(root, prefix = "") {
  const base = join(root, prefix);
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true }).flatMap((entry) => {
    const key = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listObjects(root, key) : [key];
  });
}

// "pgpassword=set umask=0077 env=A,B akid=..." → { pgpassword: "set", env: ["A","B"], ... }
function parseInfo(line) {
  const info = {};
  const tail = line.split(" | ")[1] ?? "";
  for (const token of tail.split(" ").filter(Boolean)) {
    const at = token.indexOf("=");
    info[token.slice(0, at)] = token.slice(at + 1);
  }
  info.env = info.env ? info.env.split(",") : [];
  return info;
}

const BASE_ENV = {
  PG_BACKUP_DATABASE_URL: DATABASE_URL,
  PG_BACKUP_DATABASE_PASSWORD: PASSWORD_SENTINEL,
  PG_BACKUP_R2_ACCOUNT_ID: PRIMARY.account,
  PG_BACKUP_R2_ACCESS_KEY_ID: PRIMARY.keyId,
  PG_BACKUP_R2_SECRET_ACCESS_KEY: PRIMARY.secret,
  PG_BACKUP_R2_BUCKET: PRIMARY.bucket,
  PG_BACKUP_OFFSITE_R2_ACCOUNT_ID: OFFSITE.account,
  PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID: OFFSITE.keyId,
  PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY: OFFSITE.secret,
  PG_BACKUP_OFFSITE_R2_BUCKET: OFFSITE.bucket,
  PG_BACKUP_DEADMAN_URL: DEADMAN_URL,
  PG_BACKUP_RETRY_BASE_SECONDS: "0",
};

// Runs the real script with only the fakes, /usr/bin, /bin, /usr/sbin and
// /sbin on PATH (macOS keeps sha256sum in /sbin; Debian in /usr/bin). Pass
// `undefined` in `env` to unset a default.
function runBackup(t, { env = {}, manifest = MANIFEST } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pg-r2-backup-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [bin, r2, state, tmp] = ["bin", "r2", "state", "tmp"].map((name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  });
  const callLog = join(root, "calls.log");
  writeFileSync(callLog, "");
  const fakeLib = join(root, "fake-lib.sh");
  writeFileSync(fakeLib, FAKE_LIB);
  const manifestSql = join(root, "manifest.sql");
  writeFileSync(manifestSql, "-- fixture: the fake psql never reads this file\n");
  const manifestOut = join(root, "manifest.fixture.json");
  writeFileSync(manifestOut, manifest);
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  }
  const merged = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: root,
    TMPDIR: tmp,
    FAKE_LOG: callLog,
    FAKE_R2: r2,
    FAKE_STATE: state,
    FAKE_LIB: fakeLib,
    FAKE_MANIFEST: manifestOut,
    FAKE_EXPECT_PASSWORD: PASSWORD_SENTINEL,
    PG_BACKUP_MANIFEST_SQL: manifestSql,
    ...BASE_ENV,
    ...env,
  };
  const childEnv = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  );
  const started = Date.now();
  const result = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: childEnv,
    timeout: 90_000,
  });
  const elapsed = Date.now() - started;
  const calls = readFileSync(callLog, "utf8").split("\n").filter(Boolean);
  const cmds = calls.map((line) => line.split(" | ")[0]);
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    error: result.error,
    elapsed,
    manifestSql,
    tmp,
    calls,
    cmds,
    count: (pattern) => cmds.filter((cmd) => pattern.test(cmd)).length,
    first: (pattern) => cmds.findIndex((cmd) => pattern.test(cmd)),
    last: (pattern) => cmds.findLastIndex((cmd) => pattern.test(cmd)),
    linesOf: (pattern) => calls.filter((_, i) => pattern.test(cmds[i])),
    objects: (account) => listObjects(join(r2, account)).sort(),
    read: (account, path) => readFileSync(join(r2, account, path)),
    tmpLeft: readdirSync(tmp),
    tmpSeen: existsSync(join(state, "tmp-seen"))
      ? readFileSync(join(state, "tmp-seen"), "utf8").split("\n").filter(Boolean)
      : [],
  };
}

function everythingPrinted(run) {
  return `${run.stdout}\n${run.stderr}\n${run.calls.join("\n")}`;
}

function assertNoSecrets(run) {
  const all = everythingPrinted(run);
  assert.ok(!all.includes(URL_SENTINEL), "the database URL must never be printed or logged");
  assert.ok(!all.includes(PASSWORD_SENTINEL), "the password must never be printed or logged");
  const output = `${run.stdout}${run.stderr}`;
  for (const value of [PRIMARY.secret, OFFSITE.secret, PRIMARY.keyId, OFFSITE.keyId]) {
    assert.ok(!output.includes(value), "R2 credentials must never be printed");
  }
  assert.ok(
    !output.includes("cloudflarestorage"),
    "aws messages carry the endpoint; the script must not replay them",
  );
}

// The final dump key of a run, from its first primary staging put.
function baseKey(run) {
  const put = run.cmds.find((cmd) => cmd.startsWith(`aws s3 cp ${PRIMARY.bucket}/pg/.incoming/`));
  assert.ok(put, `no primary staging put in:\n${run.cmds.join("\n")}`);
  const key = put.slice(`aws s3 cp ${PRIMARY.bucket}/`.length).replace("pg/.incoming/", "pg/");
  const dump = key.replace(/(\.sha256|\.manifest\.json)$/, "");
  assert.match(dump, BASE_RE);
  return dump;
}

// The calls that open a libpq session (the exporter logs its statements too).
const PG_SESSION = /^(pg_dump |psql exporter open |psql manifest )/;
const DEADMAN = /^curl -fsS --max-time 20 https:\/\/deadman\.invalid\/fixture$/;
const ANY_AWS = /^aws /;
const ANY_CURL = /^curl /;

// --- 1. Guard matrix ---------------------------------------------------------
const REQUIRED = Object.keys(BASE_ENV).filter(
  (name) => name !== "PG_BACKUP_DEADMAN_URL" && name !== "PG_BACKUP_RETRY_BASE_SECONDS",
);
const withQuery = (query, authority = `backup_ro@${DB_HOST}:5432`) =>
  `postgresql://${authority}/gogocash${query === null ? "" : `?${query}`}`;
// Built by concatenation so no credential-shaped URL literal sits in source.
const passwordUrl = "postgresql://backup_ro" + ":" + PASSWORD_SENTINEL + "@" + DB_HOST + ":5432/gogocash?sslmode=verify-full";
const emptyPasswordUrl = "postgresql://backup_ro" + ":" + "@" + DB_HOST + ":5432/gogocash?sslmode=verify-full";

const GUARD_CASES = [
  ...REQUIRED.flatMap((name) => [
    [`${name} unset`, { [name]: undefined }, name],
    [`${name} empty`, { [name]: "" }, name],
  ]),
  ["sslmode=require", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=require") }],
  ["no query, so no sslmode", { PG_BACKUP_DATABASE_URL: withQuery(null) }],
  ["a query without sslmode", { PG_BACKUP_DATABASE_URL: withQuery("sslrootcert=system") }],
  ["sslmode=verify-full overridden later", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full&sslmode=disable") }],
  ["percent-encoded sslmode", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify%2Dfull") }],
  ["an uppercase query key", { PG_BACKUP_DATABASE_URL: withQuery("SSLMODE=verify-full") }],
  ["port 6432", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", `backup_ro@${DB_HOST}:6432`) }],
  ["port 06432", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", `backup_ro@${DB_HOST}:06432`) }],
  ["port 6432 on a second host", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", `backup_ro@a.invalid:5432,${DB_HOST}:6432`) }],
  ["port 6432 on an IPv6 host", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", "backup_ro@[2001:db8::1]:6432") }],
  ["port 6432 in the query", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full&port=6432") }],
  ["a non-numeric port", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", `backup_ro@${DB_HOST}:pgb`) }],
  ["a '-pooler' host", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", "backup_ro@db-url-sentinel-pooler.invalid:5432") }],
  ["a '-POOLER' host", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", "backup_ro@db-url-sentinel-POOLER.invalid:5432") }],
  ["a '-pooler' second host", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", `backup_ro@${DB_HOST}:5432,x-pooler.invalid:5432`) }],
  ["a host in the query", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full&host=x-pooler.invalid") }],
  ["a hostaddr in the query", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full&hostaddr=192.0.2.1") }],
  ["a service in the query", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full&service=prod") }],
  ["a percent-encoded host", { PG_BACKUP_DATABASE_URL: withQuery("sslmode=verify-full", "backup_ro@db%2Dpooler.invalid:5432") }],
  ["a password in userinfo", { PG_BACKUP_DATABASE_URL: passwordUrl }],
  ["an empty password in userinfo", { PG_BACKUP_DATABASE_URL: emptyPasswordUrl }],
  ["a password in the query", { PG_BACKUP_DATABASE_URL: withQuery(`sslmode=verify-full&password=${PASSWORD_SENTINEL}`) }],
  ["no host", { PG_BACKUP_DATABASE_URL: "postgresql:///gogocash?sslmode=verify-full" }],
  ["a fragment", { PG_BACKUP_DATABASE_URL: `${DATABASE_URL}#x` }],
  ["a mysql:// scheme", { PG_BACKUP_DATABASE_URL: `mysql://backup_ro@${DB_HOST}:5432/gogocash?sslmode=verify-full` }],
  ["a bare host:port", { PG_BACKUP_DATABASE_URL: `${DB_HOST}:5432` }],
  ["equal primary and offsite accounts", { PG_BACKUP_OFFSITE_R2_ACCOUNT_ID: PRIMARY.account }],
  ["a primary account id that is not a hostname label", { PG_BACKUP_R2_ACCOUNT_ID: "evil.example#" }],
  ["an uppercase offsite account id", { PG_BACKUP_OFFSITE_R2_ACCOUNT_ID: "OFFSITE-ACCT" }],
  ["a primary bucket with a path", { PG_BACKUP_R2_BUCKET: "pg-primary-bucket/../x" }],
  ["an offsite bucket with uppercase", { PG_BACKUP_OFFSITE_R2_BUCKET: "PG-Offsite" }],
  ...["Gogocash", "-lead", "a_b", "gogo cash", "x".repeat(64), "gogocash/prod"].map((value) => [
    `PG_BACKUP_LABEL=${JSON.stringify(value)}`,
    { PG_BACKUP_LABEL: value },
  ]),
  ...["0", "6", "01", "abc", "1.5", "-1", " 3"].map((value) => [
    `PG_BACKUP_UPLOAD_ATTEMPTS=${JSON.stringify(value)}`,
    { PG_BACKUP_UPLOAD_ATTEMPTS: value },
  ]),
  ...["-1", "601", "1.5", "abc", "015", "1e3"].map((value) => [
    `PG_BACKUP_RETRY_BASE_SECONDS=${JSON.stringify(value)}`,
    { PG_BACKUP_RETRY_BASE_SECONDS: value },
  ]),
  ...["Pg_Strict", "pg-strict", "1abc", "pg_strict;drop", "*", "pg_strict,Bad", `x${"a".repeat(63)}`].map((value) => [
    `PG_BACKUP_EXCLUDE_EXTENSIONS=${JSON.stringify(value)}`,
    { PG_BACKUP_EXCLUDE_EXTENSIONS: value },
  ]),
  ...["PG_BACKUP_DUMP_TIMEOUT_SECONDS", "PG_BACKUP_MANIFEST_TIMEOUT_SECONDS"].flatMap((name) =>
    ["0", "59", "86401", "0600", "-1", "1.5", "abc", "1e3", " 600"].map((value) => [
      `${name}=${JSON.stringify(value)}`,
      { [name]: value },
    ]),
  ),
  ["PG_BACKUP_MANIFEST_SQL names no file", { PG_BACKUP_MANIFEST_SQL: "/nonexistent/pg-backup/manifest.sql" }],
];

for (const [name, env, missingName] of GUARD_CASES) {
  test(`pg-r2-backup.sh > guard refuses ${name} before any connection or upload`, (t) => {
    const run = runBackup(t, { env });
    assert.notEqual(run.status, 0, `accepted: ${name}\n${run.stdout}`);
    assert.equal(run.status, 1, run.stderr);
    assert.deepEqual(run.calls, [], "a refused configuration must call nothing");
    assert.match(run.stderr, /^\[pg-backup\] ERROR: /m);
    if (missingName) {
      assert.match(
        run.stderr,
        new RegExp(`^\\[pg-backup\\] ERROR: missing required env: ${missingName}$`, "m"),
      );
    }
    assertNoSecrets(run);
    assert.deepEqual(run.tmpLeft, [], "nothing may be spooled before the guard passes");
  });
}

test("pg-r2-backup.sh > accepts postgres:// and hosts without an explicit port", (t) => {
  for (const url of [
    `postgres://backup_ro@${DB_HOST}/gogocash?sslmode=verify-full`,
    `postgresql://backup_ro@${DB_HOST}:5432,b.invalid:5433/gogocash?sslrootcert=system&sslmode=verify-full`,
    "postgresql://backup_ro@[2001:db8::1]:5432/gogocash?sslmode=verify-full",
  ]) {
    const run = runBackup(t, { env: { PG_BACKUP_DATABASE_URL: url } });
    assert.equal(run.status, 0, `${url}\n${run.stderr}`);
  }
});

// --- 2. Secrets stay where they belong --------------------------------------
test("pg-r2-backup.sh > the URL and password never reach output or the call log, and each child gets only its own secrets", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);
  assertNoSecrets(run);

  const pgLines = run.linesOf(PG_SESSION);
  assert.equal(pgLines.length, 3, "exporter, pg_dump and manifest sessions");
  for (const line of pgLines) {
    const info = parseInfo(line);
    assert.equal(info.pgpassword, "set", `libpq must get PGPASSWORD: ${line}`);
    assert.equal(info.appname, "pg-r2-backup", line);
    assert.equal(info.umask, "0077", line);
    assert.deepEqual(info.env, ["PGAPPNAME", "PGPASSWORD"], `pg env: ${line}`);
  }

  const awsLines = run.linesOf(ANY_AWS);
  assert.ok(awsLines.length > 0);
  for (const line of awsLines) {
    const info = parseInfo(line);
    assert.equal(info.pgpassword, "unset", `aws must never get PGPASSWORD: ${line}`);
    assert.deepEqual(
      info.env,
      [
        "AWS_ACCESS_KEY_ID",
        "AWS_DEFAULT_REGION",
        "AWS_REQUEST_CHECKSUM_CALCULATION",
        "AWS_RESPONSE_CHECKSUM_VALIDATION",
        "AWS_SECRET_ACCESS_KEY",
      ],
      `aws env: ${line}`,
    );
    assert.equal(info.region, "auto");
    assert.equal(info.req, "when_required");
    assert.equal(info.resp, "when_required");
    assert.equal(info.umask, "0077");
  }

  const curlLines = run.linesOf(ANY_CURL);
  assert.equal(curlLines.length, 1);
  const curlInfo = parseInfo(curlLines[0]);
  assert.equal(curlInfo.pgpassword, "unset");
  assert.deepEqual(curlInfo.env, [], "curl gets no PG* or AWS_* variable");
});

test("pg-r2-backup.sh > inherited libpq and aws routing variables are cleared", (t) => {
  const run = runBackup(t, {
    env: {
      PGHOST: "evil.invalid",
      PGHOSTADDR: "192.0.2.1",
      PGPORT: "6432",
      PGSSLMODE: "disable",
      PGSERVICE: "evil",
      PGPASSWORD: "inherited-password",
      AWS_ACCESS_KEY_ID: "inherited-key-id",
      AWS_SECRET_ACCESS_KEY: "inherited-secret",
      AWS_SESSION_TOKEN: "inherited-token",
      AWS_PROFILE: "inherited",
      AWS_ENDPOINT_URL: "https://evil.invalid",
    },
  });
  assert.equal(run.status, 0, run.stderr);
  for (const line of run.linesOf(PG_SESSION)) {
    const info = parseInfo(line);
    assert.equal(info.pgpassword, "set", "PG_BACKUP_DATABASE_PASSWORD wins over an inherited PGPASSWORD");
    assert.deepEqual(info.env, ["PGAPPNAME", "PGPASSWORD"], line);
  }
  for (const line of run.linesOf(ANY_AWS)) {
    const info = parseInfo(line);
    assert.ok(!info.env.includes("AWS_SESSION_TOKEN"), line);
    assert.ok(!info.env.includes("AWS_PROFILE"), line);
    assert.ok(!info.env.includes("AWS_ENDPOINT_URL"), line);
    assert.ok([PRIMARY.keyId, OFFSITE.keyId].includes(info.akid), line);
  }
  assert.deepEqual(parseInfo(run.linesOf(ANY_CURL)[0]).env, []);
});

test("pg-r2-backup.sh > a failing run does not replay tool output that names the server", (t) => {
  for (const env of [
    { FAKE_PG_DUMP_EXIT: "1" },
    { FAKE_EXPORTER: "die-early" },
    { FAKE_MANIFEST_EXIT: "3" },
    { FAKE_FAIL_PUT: "primary-acct/*=99" },
  ]) {
    const run = runBackup(t, { env });
    assert.equal(run.status, 1, `${JSON.stringify(env)}\n${run.stderr}`);
    assert.match(run.stderr, /^\[pg-backup\] ERROR: /m);
    assertNoSecrets(run);
    assert.equal(run.count(ANY_CURL), 0);
    assert.deepEqual(run.tmpLeft, [], `spool left behind for ${JSON.stringify(env)}`);
  }
});

// --- 3. Snapshot: exporter → pg_dump → manifest → close → upload -------------
const EXPORTER_FLAGS = "-X -q -A -t -v ON_ERROR_STOP=1 --no-password --dbname=<redacted>";

test("pg-r2-backup.sh > pg_dump and the manifest share the exporter's snapshot, and the exporter closes before any upload", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);

  const open = run.first(/^psql exporter open /);
  const dump = run.first(/^pg_dump /);
  const manifest = run.first(/^psql manifest /);
  const closed = run.first(/^psql exporter closed$/);
  const firstAws = run.first(ANY_AWS);
  assert.ok(open >= 0 && dump >= 0 && manifest >= 0 && closed >= 0 && firstAws >= 0);
  assert.ok(
    open < dump && dump < manifest && manifest < closed && closed < firstAws,
    `order must be exporter → pg_dump → manifest → close → aws:\n${run.cmds.join("\n")}`,
  );
  assert.equal(run.count(/^pg_dump /), 1, "pg_dump runs once");
  assert.equal(run.cmds[open], `psql exporter open flags=[${EXPORTER_FLAGS}]`);
  // pg_dump zeroes its own session timeouts; the exporter does the same so a
  // role or database default cannot end the transaction that holds the
  // snapshot. The lock list is read before BEGIN, and LOCK TABLE runs before
  // pg_export_snapshot(), so in REPEATABLE READ every manifest table is locked
  // before the snapshot exists and stays locked until COMMIT.
  const statements = run.cmds
    .filter((cmd) => cmd.startsWith("psql exporter statement "))
    .map((cmd) => cmd.slice("psql exporter statement ".length));
  assert.equal(statements.length, 10, statements.join("\n"));
  assert.deepEqual(statements.slice(0, 5), [
    "SET statement_timeout = 0;",
    "SET lock_timeout = '300s';",
    "SET idle_in_transaction_session_timeout = 0;",
    "SET transaction_timeout = 0;",
    "SET search_path = pg_catalog;",
  ]);
  assert.match(
    statements[5],
    /^SELECT coalesce\('LOCK TABLE ' \|\| string_agg\(format\('%I\.%I', n\.nspname, c\.relname\), ', ' ORDER BY n\.nspname, c\.relname\) \|\| ' IN ACCESS SHARE MODE', ''\) AS pg_backup_lock_sql FROM pg_class AS c .* \\gset$/,
  );
  assert.deepEqual(statements.slice(6), [
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
    ":pg_backup_lock_sql;",
    "SELECT pg_export_snapshot();",
    "COMMIT;",
  ]);
  const commit = run.first(/^psql exporter statement COMMIT;$/);
  assert.ok(manifest < commit && commit < closed, "COMMIT only after the manifest");

  assert.match(
    run.cmds[dump],
    new RegExp(
      `^pg_dump --format=custom --snapshot=${SNAPSHOT_ID} --no-password --lock-wait-timeout=300s --file=\\S+/dump --dbname=<redacted>$`,
    ),
  );
  const file = run.cmds[dump].match(/--file=(\S+)/)[1];
  assert.ok(file.startsWith(`${run.tmp}/pg-r2-backup.`), `dump must spool under $TMPDIR: ${file}`);
  assert.equal(run.tmpSeen.length, 1, "exactly one spool directory during the run");
  assert.match(run.tmpSeen[0], /^pg-r2-backup\.\w+$/);

  assert.equal(
    run.cmds[manifest],
    `psql manifest c=[BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY] c=[SET TRANSACTION SNAPSHOT '${SNAPSHOT_ID}'] f=[${run.manifestSql}] c=[COMMIT] flags=[${EXPORTER_FLAGS}]`,
  );
});

test("pg-r2-backup.sh > uses the snapshot id the exporter returned", (t) => {
  const run = runBackup(t, { env: { FAKE_SNAPSHOT_ID: "0000000A-000000FF-42" } });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.cmds[run.first(/^pg_dump /)], /--snapshot=0000000A-000000FF-42 /);
  assert.match(run.cmds[run.first(/^psql manifest /)], /SET TRANSACTION SNAPSHOT '0000000A-000000FF-42'/);
});

// --- 4. Exporter failures ----------------------------------------------------
for (const id of ["not-a-snapshot", "0000000a-0000001b-1", "00000003-0000001B-", "00000003-0000001B-1' OR '1", ""]) {
  test(`pg-r2-backup.sh > a malformed snapshot id (${JSON.stringify(id)}) dies before pg_dump`, (t) => {
    const run = runBackup(t, { env: { FAKE_SNAPSHOT_ID: id } });
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.count(/^pg_dump /), 0);
    assert.equal(run.count(/^psql manifest /), 0);
    assert.equal(run.count(ANY_AWS), 0);
    assert.equal(run.count(ANY_CURL), 0);
    assert.match(run.stderr, /^\[pg-backup\] ERROR: .*snapshot/m);
    if (id) assert.ok(!run.stderr.includes(id), "the received text is never echoed");
    assert.deepEqual(run.tmpLeft, []);
  });
}

test("pg-r2-backup.sh > an exporter that dies before exporting fails fast, before pg_dump", (t) => {
  const run = runBackup(t, { env: { FAKE_EXPORTER: "die-early" } });
  assert.equal(run.status, 1, run.stderr);
  assert.ok(run.elapsed < 30_000, `must not wait out the poll budget: ${run.elapsed} ms`);
  assert.equal(run.count(/^pg_dump /), 0);
  assert.equal(run.count(ANY_AWS), 0);
  assert.match(run.stderr, /^\[pg-backup\] ERROR: .*exporter/m);
  assert.deepEqual(run.tmpLeft, []);
});

test("pg-r2-backup.sh > an exporter that exits non-zero on close dies before any upload", (t) => {
  const run = runBackup(t, { env: { FAKE_EXPORTER_EXIT: "3" } });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.count(/^psql exporter closed$/), 1);
  assert.equal(run.count(ANY_AWS), 0);
  assert.equal(run.count(ANY_CURL), 0);
  assert.match(run.stderr, /^\[pg-backup\] ERROR: .*exporter/m);
  assert.deepEqual(run.tmpLeft, []);
});

// --- 5. Manifest allowlist ---------------------------------------------------
const replaceLine = (index, line) =>
  `${MANIFEST_LINES.map((value, i) => (i === index ? line : value)).join("\n")}\n`;
const LEAK = "leak-fixture@example.invalid";

const BAD_MANIFESTS = [
  [
    "an extra email key on a table line",
    replaceLine(2, `{"kind":"table","schema":"public","table":"orders","rows":5,"sum":"1","xor":"2","email":"${LEAK}"},`),
    3,
  ],
  ["a quoted row count", replaceLine(2, '{"kind":"table","schema":"public","table":"orders","rows":"5","sum":"1","xor":"2"},'), 3],
  ["an unescaped quote in a name", replaceLine(2, `{"kind":"table","schema":"public","table":"a"${LEAK}","rows":5,"sum":"1","xor":"2"},`), 3],
  ["an unknown kind", replaceLine(4, `{"kind":"row","schema":"public","value":"${LEAK}"}`), 5],
  ["a second meta line", replaceLine(3, `${MANIFEST_LINES[1]}`), 4],
  ["a table where the meta line belongs", replaceLine(1, MANIFEST_LINES[2]), 2],
  ["a meta line with a bad encoding", replaceLine(1, MANIFEST_LINES[1].replace('"UTF8"', '"utf-8"')), 2],
  ["a missing opening bracket", replaceLine(0, "{"), 1],
  ["a missing closing bracket", `${MANIFEST_LINES.slice(0, -1).join("\n")}\n`, 5],
  ["a trailing comma on the last element", replaceLine(4, `${MANIFEST_LINES[4]},`), 5],
  ["a missing comma between elements", replaceLine(2, MANIFEST_LINES[2].slice(0, -1)), 3],
  ["a CRLF line", MANIFEST.replace(/\n/g, "\r\n"), 1],
  ["leading whitespace", replaceLine(2, ` ${MANIFEST_LINES[2]}`), 3],
];

for (const [name, manifest, line] of BAD_MANIFESTS) {
  test(`pg-r2-backup.sh > a manifest with ${name} dies naming only line ${line}, before any upload`, (t) => {
    const run = runBackup(t, { manifest });
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.count(ANY_AWS), 0);
    assert.equal(run.count(ANY_CURL), 0);
    assert.match(run.stderr, new RegExp(`^\\[pg-backup\\] ERROR: manifest line ${line} is not on the allowlist$`, "m"));
    for (const text of [LEAK, "orders", "public", "email"]) {
      assert.ok(!run.stderr.includes(text), `the offending content (${text}) is never echoed`);
      assert.ok(!run.stdout.includes(text), `the offending content (${text}) is never echoed`);
    }
    assert.deepEqual(run.tmpLeft, []);
  });
}

for (const [name, manifest] of [
  ["an empty manifest", ""],
  ["a manifest with only brackets", "[\n]\n"],
]) {
  test(`pg-r2-backup.sh > ${name} dies before any upload`, (t) => {
    const run = runBackup(t, { manifest });
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.count(ANY_AWS), 0);
    assert.match(run.stderr, /^\[pg-backup\] ERROR: manifest /m);
  });
}

test("pg-r2-backup.sh > a failed manifest session dies before any upload", (t) => {
  const run = runBackup(t, { env: { FAKE_MANIFEST_EXIT: "3" } });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.count(ANY_AWS), 0);
  assert.match(run.stderr, /^\[pg-backup\] ERROR: .*manifest/m);
  assert.deepEqual(run.tmpLeft, []);
});

test("pg-r2-backup.sh > a manifest of only meta and a sequence is accepted, and a value-free count is logged", (t) => {
  const run = runBackup(t, {
    manifest: `[\n${MANIFEST_LINES[1]}\n${MANIFEST_LINES[4]}\n]\n`,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^\[pg-backup\] manifest: tables=0 rows=0$/m);
});

// --- 6. Primary: stage → verify → promote → clean ----------------------------
test("pg-r2-backup.sh > primary stages under pg/.incoming/, verifies, promotes sha256, manifest then dump, and deletes the staging keys", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);
  const dump = baseKey(run);
  const incoming = dump.replace("pg/", "pg/.incoming/");
  const b = PRIMARY.bucket;
  assert.deepEqual(
    run.cmds.filter((cmd) => /^aws /.test(cmd) && cmd.includes(` ${b}/`)),
    [
      `aws s3 cp ${b}/${incoming}`,
      `aws s3 cp ${b}/${incoming}.sha256`,
      `aws s3 cp ${b}/${incoming}.manifest.json`,
      `aws s3api head-object ${b}/${incoming}`,
      `aws s3api head-object ${b}/${incoming}.sha256`,
      `aws s3api head-object ${b}/${incoming}.manifest.json`,
      `aws s3api copy-object ${b}/${incoming}.sha256 ${b}/${dump}.sha256`,
      `aws s3api copy-object ${b}/${incoming}.manifest.json ${b}/${dump}.manifest.json`,
      `aws s3api copy-object ${b}/${incoming} ${b}/${dump}`,
      `aws s3api head-object ${b}/${dump}`,
      `aws s3api delete-object ${b}/${incoming}`,
      `aws s3api delete-object ${b}/${incoming}.sha256`,
      `aws s3api delete-object ${b}/${incoming}.manifest.json`,
    ],
  );
  assert.deepEqual(run.objects(PRIMARY.account), [
    `${b}/${dump}`,
    `${b}/${dump}.manifest.json`,
    `${b}/${dump}.sha256`,
  ]);
  const body = run.read(PRIMARY.account, `${b}/${dump}`);
  assert.equal(body.subarray(0, 5).toString(), "PGDMP");
  assert.equal(
    run.read(PRIMARY.account, `${b}/${dump}.sha256`).toString("utf8"),
    `${createHash("sha256").update(body).digest("hex")}\n`,
    "the sidecar is 64 hex characters and a newline",
  );
  assert.equal(
    run.read(PRIMARY.account, `${b}/${dump}.manifest.json`).toString("utf8"),
    MANIFEST,
    "the manifest is stored verbatim",
  );
  assert.match(run.stdout, /^\[pg-backup\] manifest: tables=2 rows=8$/m);
});

test("pg-r2-backup.sh > aws calls are bounded: 3600 s for the dump body, 120 s for everything else", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);
  const dump = baseKey(run);
  run.cmds.forEach((cmd, i) => {
    if (!ANY_AWS.test(cmd)) return;
    const large =
      cmd === `aws s3 cp ${PRIMARY.bucket}/${dump.replace("pg/", "pg/.incoming/")}` ||
      cmd === `aws s3 cp ${OFFSITE.bucket}/${dump}` ||
      cmd.startsWith(`aws s3api copy-object ${PRIMARY.bucket}/${dump.replace("pg/", "pg/.incoming/")} `);
    assert.equal(run.cmds[i - 1], `timeout ${large ? 3600 : 120} aws`, `bound for: ${cmd}`);
    assert.equal(parseInfo(run.calls[i]).rt, large ? "0" : "60", `read timeout for: ${cmd}`);
  });
});

// The exporter holds the snapshot, and with it the primary's xmin horizon, for
// as long as pg_dump and the manifest run, so both are bounded too. The
// manifest psql gets SIGINT, which makes psql cancel its query on the server
// instead of leaving the backend scanning with the snapshot after the client
// is gone. pg_dump cancels its own queries on SIGTERM.
test("pg-r2-backup.sh > pg_dump and the manifest session are bounded: 14400 s and 7200 s by default, then a kill after 60 s", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);
  const dump = run.first(/^pg_dump /);
  const manifest = run.first(/^psql manifest /);
  assert.equal(run.cmds[dump - 1], "timeout -k 60 14400 pg_dump");
  assert.equal(run.cmds[manifest - 1], "timeout -s INT -k 60 7200 psql");
  assert.match(run.cmds[0], /^psql exporter open /, "the exporter is bounded by its poll budget and the cleanup instead");
  assert.equal(run.count(/^timeout .* psql$/), 1, "only the manifest psql runs under timeout(1)");
});

test("pg-r2-backup.sh > PG_BACKUP_DUMP_TIMEOUT_SECONDS and PG_BACKUP_MANIFEST_TIMEOUT_SECONDS set the bounds", (t) => {
  const run = runBackup(t, {
    env: { PG_BACKUP_DUMP_TIMEOUT_SECONDS: "60", PG_BACKUP_MANIFEST_TIMEOUT_SECONDS: "86400" },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.cmds[run.first(/^pg_dump /) - 1], "timeout -k 60 60 pg_dump");
  assert.equal(run.cmds[run.first(/^psql manifest /) - 1], "timeout -s INT -k 60 86400 psql");
});

for (const [name, expire, message] of [
  ["pg_dump", "pg_dump", /^\[pg-backup\] ERROR: pg_dump timed out after 14400 s; nothing was uploaded$/m],
  ["the manifest session", "psql", /^\[pg-backup\] ERROR: the manifest session timed out after 7200 s; nothing was uploaded$/m],
]) {
  test(`pg-r2-backup.sh > ${name} past its bound dies with a timeout message, before any upload and with no ping`, (t) => {
    const run = runBackup(t, { env: { FAKE_TIMEOUT_EXPIRE: expire } });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, message);
    assert.equal(run.count(ANY_AWS), 0);
    assert.equal(run.count(ANY_CURL), 0);
    if (expire === "pg_dump") assert.equal(run.count(/^psql manifest /), 0, "no manifest without a dump");
    assert.equal(run.count(/^psql exporter statement COMMIT;$/), 0, "the snapshot is never committed after a timeout");
    assertNoSecrets(run);
    assert.deepEqual(run.tmpLeft, []);
  });
}

// The exporter locks exactly the tables manifest.sql reads, so its filters
// must stay the same as the manifest's rel CTE.
test("pg-r2-backup.sh > the exporter's lock list uses the manifest's table filters", () => {
  const script = readScript();
  const manifestSql = readFileSync(resolve(dir, "manifest.sql"), "utf8");
  const lockList = [...script.matchAll(/^lock_list_sql\+?="(.*)"$/gm)].map((m) => m[1]).join("");
  assert.ok(lockList.length > 0, "lock_list_sql is assembled from double-quoted lines");
  for (const fragment of [
    "c.relpersistence IN ('p', 'u')",
    "n.nspname NOT IN ('pg_catalog', 'information_schema')",
    "left(n.nspname::text, 8) NOT IN ('pg_toast', 'pg_temp_')",
    "e.classid = 'pg_class'::regclass",
    "e.objid = c.oid",
    "e.deptype = 'e'",
  ]) {
    assert.ok(lockList.includes(fragment), `the lock list filters on ${fragment}`);
    assert.ok(manifestSql.includes(fragment), `manifest.sql filters on ${fragment}`);
  }
  assert.ok(lockList.includes("c.relkind = 'r'"), "the lock list covers ordinary tables (the manifest's table lines)");
  assert.match(manifestSql, /WHERE rel\.relkind = 'r'/);
});

// --- 7. Offsite: final keys, put directly, never copy/delete/list ------------
test("pg-r2-backup.sh > offsite gets exactly three puts to the final keys, in order, and each call uses its own account", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);
  const dump = baseKey(run);
  const o = OFFSITE.bucket;
  const offsite = run.cmds.filter((cmd) => /^aws /.test(cmd) && cmd.includes(` ${o}/`));
  assert.deepEqual(
    offsite.filter((cmd) => cmd.startsWith("aws s3 cp ")),
    [`aws s3 cp ${o}/${dump}`, `aws s3 cp ${o}/${dump}.sha256`, `aws s3 cp ${o}/${dump}.manifest.json`],
  );
  assert.deepEqual(
    offsite.filter((cmd) => !/^aws (s3 cp|s3api head-object) /.test(cmd)),
    [],
    "never copy, delete or list offsite",
  );
  assert.ok(!offsite.some((cmd) => cmd.includes(".incoming")), "offsite has no staging prefix");
  assert.ok(
    run.first(new RegExp(`^aws s3 cp ${o}/`)) > run.last(new RegExp(`^aws s3api delete-object ${PRIMARY.bucket}/`)),
    "offsite starts after the primary promote",
  );
  assert.deepEqual(run.objects(OFFSITE.account), [`${o}/${dump}`, `${o}/${dump}.manifest.json`, `${o}/${dump}.sha256`]);
  assert.deepEqual(
    run.read(OFFSITE.account, `${o}/${dump}`),
    run.read(PRIMARY.account, `${PRIMARY.bucket}/${dump}`),
  );
  assert.equal(run.read(OFFSITE.account, `${o}/${dump}.manifest.json`).toString("utf8"), MANIFEST);

  for (const line of run.linesOf(ANY_AWS)) {
    const info = parseInfo(line);
    const account = line.includes(` ${o}/`) ? OFFSITE : PRIMARY;
    assert.ok(line.includes(` ${account.bucket}/`), line);
    assert.equal(info.akid, account.keyId, `access key id for: ${line}`);
    assert.equal(info.secret, account.secret, `secret for: ${line}`);
    assert.equal(info.host, `${account.account}.r2.cloudflarestorage.com`, `endpoint for: ${line}`);
  }
});

// --- 8. Upload failures ------------------------------------------------------
test("pg-r2-backup.sh > one failed primary dump put is retried after a single sleep 0, and the run passes", (t) => {
  const run = runBackup(t, { env: { FAKE_FAIL_PUT: "primary-acct/*/pg/.incoming/*.dump=1" } });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.cmds.filter((cmd) => cmd.startsWith("sleep ")), ["sleep 0"]);
  const dump = baseKey(run);
  const stagedDump = `aws s3 cp ${PRIMARY.bucket}/${dump.replace("pg/", "pg/.incoming/")}`;
  assert.equal(run.cmds.filter((cmd) => cmd === stagedDump).length, 2);
  assert.match(run.stderr, /^\[pg-backup\] WARN: primary attempt 1\/3 failed \(.*InternalError.*\); retrying in 0s$/m);
  assert.doesNotMatch(run.stderr, /ERROR/);
  assert.equal(run.count(DEADMAN), 1);
  assertNoSecrets(run);
});

test("pg-r2-backup.sh > backs off base*n*n between primary attempts", (t) => {
  const run = runBackup(t, {
    env: { PG_BACKUP_RETRY_BASE_SECONDS: "2", FAKE_FAIL_PUT: "primary-acct/*/pg/.incoming/*.dump=2" },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.cmds.filter((cmd) => cmd.startsWith("sleep ")), ["sleep 2", "sleep 8"]);
});

test("pg-r2-backup.sh > when every primary attempt fails: exit 1, nothing promoted, no offsite, no ping", (t) => {
  const run = runBackup(t, { env: { FAKE_FAIL_PUT: "primary-acct/*=99" } });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.count(/^aws s3 cp pg-primary-bucket\/pg\/\.incoming\/\S+\.dump$/), 3, "bounded: exactly 3 attempts");
  assert.deepEqual(run.cmds.filter((cmd) => cmd.startsWith("sleep ")), ["sleep 0", "sleep 0"]);
  assert.equal(run.count(/^aws s3api copy-object /), 0);
  assert.equal(run.count(new RegExp(`^aws \\S+ \\S+ ${OFFSITE.bucket}/`)), 0);
  assert.equal(run.count(ANY_CURL), 0, "a failed night never resets the dead-man");
  assert.ok(run.objects(PRIMARY.account).every((key) => key.includes("/pg/.incoming/")));
  assert.match(run.stderr, /^\[pg-backup\] ERROR: primary upload failed after 3 attempts; nothing was promoted$/m);
  assert.deepEqual(run.tmpLeft, []);
});

test("pg-r2-backup.sh > PG_BACKUP_UPLOAD_ATTEMPTS=1 never sleeps", (t) => {
  const run = runBackup(t, {
    env: { PG_BACKUP_UPLOAD_ATTEMPTS: "1", FAKE_FAIL_PUT: "primary-acct/*/pg/.incoming/*.dump=1" },
  });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.count(/^sleep /), 0);
  assert.equal(run.count(ANY_CURL), 0);
});

test("pg-r2-backup.sh > a staged size mismatch on head-object retries the whole attempt", (t) => {
  const run = runBackup(t, { env: { FAKE_HEAD_SHORT: "primary-acct/*/pg/.incoming/*.dump.manifest.json=1" } });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.cmds.filter((cmd) => cmd.startsWith("sleep ")), ["sleep 0"]);
  assert.equal(run.count(/^aws s3 cp pg-primary-bucket\/pg\/\.incoming\/\S+\.dump$/), 2, "the dump is re-sent too");
  assert.match(run.stderr, /^\[pg-backup\] WARN: primary attempt 1\/3 failed \(.*expected \d+\); retrying in 0s$/m);
  assert.equal(run.count(DEADMAN), 1);
});

test("pg-r2-backup.sh > a failed promote or final size mismatch dies with the staging keys kept and no ping", (t) => {
  for (const env of [
    { FAKE_FAIL_COPY: "primary-acct/*.dump=1" },
    { FAKE_HEAD_SHORT: "primary-acct/pg-primary-bucket/pg/gogocash-prod-*.dump=1" },
  ]) {
    const run = runBackup(t, { env });
    assert.equal(run.status, 1, JSON.stringify(env));
    assert.equal(run.count(/^aws s3api delete-object /), 0, "staging copies are kept for diagnosis");
    assert.equal(run.count(new RegExp(`^aws \\S+ \\S+ ${OFFSITE.bucket}/`)), 0);
    assert.equal(run.count(ANY_CURL), 0);
    assertNoSecrets(run);
  }
});

test("pg-r2-backup.sh > an offsite failure after the primary promote exits 1 with no ping", (t) => {
  const run = runBackup(t, { env: { FAKE_FAIL_PUT: "offsite-acct/*.dump=99" } });
  assert.equal(run.status, 1, run.stderr);
  const dump = baseKey(run);
  assert.equal(run.count(new RegExp(`^aws s3 cp ${OFFSITE.bucket}/\\S+\\.dump$`)), 3);
  assert.equal(run.count(new RegExp(`^aws s3 cp ${OFFSITE.bucket}/\\S+\\.(sha256|manifest\\.json)$`)), 0);
  assert.ok(run.objects(PRIMARY.account).includes(`${PRIMARY.bucket}/${dump}`), "the primary copy stays promoted");
  assert.deepEqual(run.objects(OFFSITE.account), []);
  assert.equal(run.count(ANY_CURL), 0);
  assert.match(run.stderr, /^\[pg-backup\] ERROR: offsite upload failed after 3 attempts/m);
  assertNoSecrets(run);
  assert.deepEqual(run.tmpLeft, []);
});

test("pg-r2-backup.sh > an offsite size mismatch is re-checked before any re-put, so a bucket lock never blocks the retry", (t) => {
  const run = runBackup(t, { env: { FAKE_HEAD_SHORT: "offsite-acct/*.sha256=1" } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.count(new RegExp(`^aws s3 cp ${OFFSITE.bucket}/`)), 3, "no re-put when the object did land");
  assert.deepEqual(run.cmds.filter((cmd) => cmd.startsWith("sleep ")), ["sleep 0"]);
  assert.equal(run.count(DEADMAN), 1);
});

test("pg-r2-backup.sh > a failed offsite put is retried and the run passes", (t) => {
  const run = runBackup(t, { env: { FAKE_FAIL_PUT: "offsite-acct/*.manifest.json=1" } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.count(new RegExp(`^aws s3 cp ${OFFSITE.bucket}/\\S+\\.manifest\\.json$`)), 2);
  assert.equal(run.count(DEADMAN), 1);
});

test("pg-r2-backup.sh > a failed staging delete still stores offsite but withholds the ping", (t) => {
  const run = runBackup(t, { env: { FAKE_FAIL_DELETE: "primary-acct/*.sha256=1" } });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.count(new RegExp(`^aws s3 cp ${OFFSITE.bucket}/`)), 3);
  assert.equal(run.count(ANY_CURL), 0);
  assert.match(run.stderr, /^\[pg-backup\] ERROR: .*pg\/\.incoming\//m);
});

// --- 9. pg_dump failures -----------------------------------------------------
test("pg-r2-backup.sh > a pg_dump failure makes no aws or curl call and is not retried", (t) => {
  const run = runBackup(t, { env: { FAKE_PG_DUMP_EXIT: "1" } });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.count(/^pg_dump /), 1);
  assert.equal(run.count(/^psql manifest /), 0);
  assert.equal(run.count(ANY_AWS), 0);
  assert.equal(run.count(ANY_CURL), 0);
  assert.match(run.stderr, /^\[pg-backup\] ERROR: pg_dump failed \(exit 1\)/m);
  assert.deepEqual(run.tmpLeft, []);
});

test("pg-r2-backup.sh > output that is not a custom-format archive dies before any upload", (t) => {
  const run = runBackup(t, { env: { FAKE_DUMP_MAGIC: "NOTPG" } });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.count(ANY_AWS), 0);
  assert.equal(run.count(ANY_CURL), 0);
});

// --- 10. Success and the dead-man --------------------------------------------
test("pg-r2-backup.sh > success: exit 0, empty stderr, spool removed, exactly one ping as the last call", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "", "stderr is reserved for warnings and errors");
  assert.deepEqual(run.tmpLeft, [], "the spool must be removed");
  assert.equal(run.tmpSeen.length, 1, "the spool lived under $TMPDIR during the run");
  assert.equal(run.count(ANY_CURL), 1);
  assert.match(run.cmds.at(-1), DEADMAN, "the dead-man is the last call");
  for (const line of [
    /^\[pg-backup\] manifest: tables=2 rows=8$/m,
    /^\[pg-backup\] dead-man pinged$/m,
    /^\[pg-backup\] done$/m,
  ]) {
    assert.match(run.stdout, line);
  }
  assertNoSecrets(run);
});

test("pg-r2-backup.sh > with PG_BACKUP_DEADMAN_URL unset there is no curl and one stdout line says so", (t) => {
  const run = runBackup(t, { env: { PG_BACKUP_DEADMAN_URL: undefined } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  assert.equal(run.count(ANY_CURL), 0);
  assert.equal(run.stdout.split("\n").filter((line) => line.includes("PG_BACKUP_DEADMAN_URL")).length, 1);
});

test("pg-r2-backup.sh > a failed dead-man ping fails the run without echoing the URL", (t) => {
  const run = runBackup(t, { env: { FAKE_CURL_EXIT: "22" } });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.count(ANY_CURL), 1);
  assert.match(run.stderr, /^\[pg-backup\] ERROR: .*dead-man ping failed \(curl exit 22\)$/m);
  assert.ok(!`${run.stdout}${run.stderr}`.includes("deadman.invalid"));
  assert.deepEqual(run.tmpLeft, []);
});

// --- 11. Extension exclusions ------------------------------------------------
test("pg-r2-backup.sh > PG_BACKUP_EXCLUDE_EXTENSIONS adds one --exclude-extension per name", (t) => {
  const single = runBackup(t, { env: { PG_BACKUP_EXCLUDE_EXTENSIONS: "pg_strict" } });
  assert.equal(single.status, 0, single.stderr);
  assert.match(single.cmds[single.first(/^pg_dump /)], / --exclude-extension=pg_strict --dbname=<redacted>$/);

  const several = runBackup(t, { env: { PG_BACKUP_EXCLUDE_EXTENSIONS: " pg_strict, pg_stat_statements\tpgaudit," } });
  assert.equal(several.status, 0, several.stderr);
  assert.match(
    several.cmds[several.first(/^pg_dump /)],
    / --exclude-extension=pg_strict --exclude-extension=pg_stat_statements --exclude-extension=pgaudit --dbname=<redacted>$/,
  );

  const none = runBackup(t);
  assert.doesNotMatch(none.cmds[none.first(/^pg_dump /)], /--exclude-extension/);
});

test("pg-r2-backup.sh > PG_BACKUP_LABEL names the keys", (t) => {
  const run = runBackup(t, { env: { PG_BACKUP_LABEL: "rehearsal-1" } });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(
    run.objects(OFFSITE.account).some((key) => new RegExp(`^${OFFSITE.bucket}/pg/rehearsal-1-${STAMP}\\.dump$`).test(key)),
    `${run.objects(OFFSITE.account)}`,
  );
});

// --- 12. Static checks -------------------------------------------------------
test("pg-r2-backup.sh > uses only namespaced PG_BACKUP_*R2_* names and never exports AWS credentials", () => {
  const script = readScript();
  assert.doesNotMatch(
    script,
    /(^|[^A-Za-z0-9_])R2_[A-Z0-9_]+/m,
    "bare R2_* names belong to the public media bucket",
  );
  assert.doesNotMatch(script, /export\s+AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY)/);
  assert.doesNotMatch(script, /export\s+PGPASSWORD/);
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /^umask 077$/m);
  for (const name of [
    "PG_BACKUP_R2_ACCOUNT_ID",
    "PG_BACKUP_R2_ACCESS_KEY_ID",
    "PG_BACKUP_R2_SECRET_ACCESS_KEY",
    "PG_BACKUP_R2_BUCKET",
    "PG_BACKUP_OFFSITE_R2_ACCOUNT_ID",
    "PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID",
    "PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY",
    "PG_BACKUP_OFFSITE_R2_BUCKET",
  ]) {
    assert.match(script, new RegExp(`\\b${name}\\b`));
  }
});

test("pg-r2-backup.sh > stays bash 3.2-safe (macOS /bin/bash runs it in pre-push)", () => {
  const code = readScript()
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  for (const [pattern, why] of [
    [/\bmapfile\b|\breadarray\b/, "mapfile/readarray are bash 4"],
    [/\bcoproc\b/, "coproc is bash 4"],
    [/\$\{[^}]*(,,|\^\^)\}/, "case-modifying expansions are bash 4"],
    [/\b(declare|local|typeset)\s+-A\b/, "associative arrays are bash 4"],
    [/\bdate\b[^\n]*\s-d\b/, "GNU date -d is missing on macOS"],
    [/\bwait\s+-n\b/, "wait -n is bash 4.3"],
    [/&>>|;;&|\|&/, "bash 4 operators"],
  ]) {
    assert.doesNotMatch(code, pattern, why);
  }
  const syntax = spawnSync("bash", ["-n", SCRIPT], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin" },
  });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test("pg-r2-backup.sh > pings the dead-man with the exact bounded curl", () => {
  assert.match(readScript(), /curl -fsS --max-time 20 "\$PG_BACKUP_DEADMAN_URL"/);
});
