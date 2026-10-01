// Contract for the Railway mongo → R2 backup script.
//
// The static checks mirror the secret-isolation / promote guards that lived in
// scripts/ci-workflows.test.mjs when the Actions lane was briefly restored.
// The harness below runs the real script against fake mongodump, mongoexport,
// aws and curl on PATH: no network, no Mongo, no R2. It proves the log levels,
// the retry and the dead-man ordering; the live run + restore drill remain the
// receipt for the real S3 path.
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
const script = readFileSync(resolve(dir, "mongo-r2-backup.sh"), "utf8");
const dockerfile = readFileSync(resolve(dir, "Dockerfile"), "utf8");
const localRestoreProof = readFileSync(
  resolve(dir, "local-restore-proof.sh"),
  "utf8",
);
const railwayJson = JSON.parse(
  readFileSync(resolve(dir, "railway.json"), "utf8"),
);

test("mongo-r2-backup.sh > uploads to .incoming/ then promotes to final mongo/ key", () => {
  assert.match(
    script,
    /mongo\/\.incoming\//,
    "must stage under mongo/.incoming/ so a truncated stream is never restore-selected",
  );
  assert.match(
    script,
    /aws_r2 s3api copy-object/,
    "must promote with low-level copy-object only after the size check",
  );

  const incomingIdx = script.indexOf("mongo/.incoming/");
  const headIdx = script.search(/aws_r2 s3api head-object/);
  const copyIdx = script.search(/aws_r2 s3api copy-object/);
  assert.ok(incomingIdx >= 0 && headIdx >= 0 && copyIdx >= 0);
  assert.ok(
    incomingIdx < headIdx && headIdx < copyIdx,
    "order must be: stage to .incoming/ → head-object → copy-object promote",
  );

  // No direct stream to the final mongo/<label>-*.archive.gz key.
  assert.doesNotMatch(
    script,
    /aws s3 cp - "s3:\$\{[^}]+\}\/mongo\/\$\{/,
    "must not aws s3 cp - straight to the final mongo/ key",
  );
});

test("mongo-r2-backup.sh > uses namespaced MONGO_BACKUP_R2_* vars only", () => {
  for (const name of [
    "MONGO_BACKUP_R2_ACCOUNT_ID",
    "MONGO_BACKUP_R2_ACCESS_KEY_ID",
    "MONGO_BACKUP_R2_SECRET_ACCESS_KEY",
    "MONGO_BACKUP_R2_BUCKET",
  ]) {
    assert.match(script, new RegExp(name), `must reference ${name}`);
  }

  for (const publicName of [
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET",
    "R2_ACCOUNT_ID",
  ]) {
    assert.doesNotMatch(
      script,
      new RegExp(`\\b${publicName}\\b`),
      `must not reference bare ${publicName} (public media bucket collision risk)`,
    );
  }
});

test("mongo-r2-backup.sh > appends replicaSet=rs0 when missing from URI", () => {
  assert.match(
    script,
    /replicaSet=\*/,
    "must detect an existing replicaSet query param",
  );
  assert.match(
    script,
    /authSource=admin&replicaSet=rs0/,
    "must append authSource=admin&replicaSet=rs0 for Railway rs0",
  );
});

test("mongo-r2-backup.sh > captures the replica-set oplog for point-in-time consistency", () => {
  const dumpCommand = script.slice(
    script.indexOf("mongodump --uri="),
    script.indexOf("s3 cp -"),
  );
  assert.match(
    dumpCommand,
    /--oplog/,
    "full replica-set backups must include the oplog",
  );
});

test("mongo-r2-backup.sh > streams SHA-256 and promotes its sidecar before the archive", () => {
  assert.match(script, /sha256sum < "\$checksum_fifo"/);
  assert.match(script, /tmp_checksum_key="\$\{tmp_key\}\.sha256"/);
  assert.match(script, /final_checksum_key="\$\{final_key\}\.sha256"/);
  const checksumPromote = script.indexOf(
    'promote_object "$tmp_checksum_key" "$final_checksum_key"',
  );
  const archivePromote = script.indexOf(
    'promote_object "$tmp_key" "$final_key"',
  );
  assert.ok(
    checksumPromote >= 0 &&
      archivePromote >= 0 &&
      checksumPromote < archivePromote,
    "checksum must become visible before the matching archive is restore-selectable",
  );
});

// The grep above passed while the script emitted an unusable URI: appending
// `?authSource=...` to a Railway MONGO_URL (no path component) yields
// `mongodb://host:27017?...`, which mongodump rejects outright —
//   error parsing uri: must have a / before the query ?
// — so every production cron run crashed on 2026-07-28 with the "fix" in place.
// Matching source text is not evidence; run the real function.
test("mongo-r2-backup.sh > --selftest exercises normalize_mongo_uri for real", () => {
  const result = spawnSync(
    "bash",
    [resolve(dir, "mongo-r2-backup.sh"), "--selftest"],
    {
      encoding: "utf8",
      // No env is passed: the self-test must run before the secret guard.
      env: { PATH: process.env.PATH ?? "" },
    },
  );
  assert.equal(
    result.status,
    0,
    `normalize_mongo_uri self-test failed:\n${result.stdout}${result.stderr}`,
  );
  assert.match(result.stdout, /ok\s+no path \(Railway MONGO_URL\)/);
  assert.match(result.stdout, /ok\s+srv host, no path/);
  assert.doesNotMatch(result.stdout, /FAIL/);
});

// High-level `aws s3 mv` emits tagging headers even with --copy-props none.
// R2 rejects x-amz-tagging-directive, stranding a valid dump under .incoming/.
test("mongo-r2-backup.sh > promotes through R2-compatible low-level copies", () => {
  const promoteStart = script.indexOf("promote_object()");
  const promote = script.slice(promoteStart, script.indexOf("\nlog ", promoteStart));
  assert.match(
    promote,
    /aws_r2 s3api copy-object/,
    "promotion must use low-level copy-object without tagging directives",
  );
  assert.doesNotMatch(promote, /aws s3 mv/);
  assert.doesNotMatch(promote, /tagging-directive|copy-props/);
  assert.match(promote, /promoted archive size mismatch/);

  const checksumCopy = promote.indexOf(
    'promote_object "$tmp_checksum_key" "$final_checksum_key"',
  );
  const archiveCopy = promote.indexOf(
    'promote_object "$tmp_key" "$final_key"',
  );
  const firstDelete = promote.indexOf("aws_r2 s3api delete-object");
  assert.ok(
    checksumCopy >= 0 &&
      archiveCopy > checksumCopy &&
      firstDelete > archiveCopy,
    "copy checksum then archive before deleting either quarantine source",
  );
});

test("mongo-r2-backup.sh > disables aws-cli socket timeout for R2 UploadPart", () => {
  assert.match(
    script,
    /aws --cli-read-timeout 0 --cli-connect-timeout 60/,
    "R2 UploadPart stalled past the 60s default on 2026-08-27",
  );
  assert.match(script, /AWS_MAX_ATTEMPTS=/);
  assert.match(script, /aws_r2 s3 cp -/);
  assert.doesNotMatch(
    script.replace(/#.*/g, ""),
    /^\s*aws s3 /m,
    "live S3 calls must go through aws_r2 so the timeout flags apply",
  );
});

test("mongo-r2-backup.sh > never logs the connection string", () => {
  // The URI carries the backup credential; the old log line was safe only by
  // accident. Keep it that way.
  assert.doesNotMatch(
    script,
    /\b(?:log|warn|die)\s+["'][^"']*\$\{?MONGO_BACKUP_URI/,
    "must not interpolate MONGO_BACKUP_URI into a log line",
  );
});

test("mongo-r2-backup.sh > pings the dead-man only after a verified promotion", () => {
  const promoteIdx = script.indexOf('log "promoted ${final_key} with SHA-256 sidecar"');
  const deadmanIdx = script.indexOf('if [ -n "${BACKUP_DEADMAN_URL:-}" ]');
  assert.ok(promoteIdx >= 0 && deadmanIdx > promoteIdx);
  assert.match(
    script.slice(deadmanIdx),
    /curl -fsS --max-time 20 "\$BACKUP_DEADMAN_URL"/,
  );
  assert.doesNotMatch(
    script.slice(script.indexOf("# --- 1. Guard"), promoteIdx),
    /BACKUP_DEADMAN_URL/,
    "a partial/failed upload must never reset the success dead-man",
  );
});

// --- Behavioural harness -----------------------------------------------------
// Each fake appends one line per call to $FAKE_LOG so a test can assert order.
// Objects "uploaded" to R2 land under $FAKE_R2/<key>.
const FAKES = {
  aws: `#!/usr/bin/env bash
set -euo pipefail
read_timeout=''
while [ $# -gt 0 ]; do
  case "$1" in
    --cli-read-timeout) read_timeout="$2"; shift 2 ;;
    --cli-*) shift 2 ;;
    *) break ;;
  esac
done
service="$1" op="$2"
shift 2
bump() {
  local n
  n=$(( $(cat "$FAKE_STATE/$1" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$FAKE_STATE/$1"
  echo "$n"
}
key='' source_key=''
case "$service $op" in
  's3 cp')
    src="$1" key="\${2#s3://*/}"
    if [ "$src" = - ]; then kind=-; else kind=file; fi
    printf 'aws s3 cp %s %s\\n' "$kind" "$key" >> "$FAKE_LOG"
    body="$FAKE_STATE/body.$$"
    if [ "$src" = - ]; then cat > "$body"; else cat "$src" > "$body"; fi
    case "$key" in
      *.archive.gz)
        ls -A "$TMPDIR" >> "$FAKE_STATE/tmp-seen" 2>/dev/null || true
        # R2 InvalidPart surfaces only after every part was read.
        if [ "$(bump archive-uploads)" -le "\${FAKE_AWS_FAIL_ARCHIVE_UPLOADS:-0}" ]; then
          rm -f "$body"
          printf 'upload failed: - to s3://%s An error occurred (InvalidPart) when calling the CompleteMultipartUpload operation\\n' "$key" >&2
          exit 1
        fi
        ;;
      *.meta.json)
        # The best-effort sidecar runs after promotion: an unbounded read
        # (0 = never time out) could hold the job and the dead-man forever.
        if [ "$read_timeout" = 0 ] || [ -z "$read_timeout" ]; then
          rm -f "$body"
          printf 'fake aws: unbounded read timeout for a sidecar upload\\n' >&2
          exit 3
        fi
        if [ "\${FAKE_AWS_FAIL_META:-0}" = 1 ]; then
          rm -f "$body"
          printf 'upload failed: fixture\\n' >&2
          exit 1
        fi
        ;;
    esac
    mkdir -p "$(dirname "$FAKE_R2/$key")"
    mv "$body" "$FAKE_R2/$key"
    ;;
  's3api '*)
    while [ $# -gt 0 ]; do
      case "$1" in
        --key) key="$2"; shift 2 ;;
        --copy-source) source_key="\${2#*/}"; shift 2 ;;
        *) shift ;;
      esac
    done
    case "$op" in
      head-object)
        printf 'aws s3api head-object %s\\n' "$key" >> "$FAKE_LOG"
        if [ ! -f "$FAKE_R2/$key" ]; then
          printf 'An error occurred (404) when calling the HeadObject operation\\n' >&2
          exit 254
        fi
        wc -c < "$FAKE_R2/$key" | tr -d ' '
        ;;
      copy-object)
        printf 'aws s3api copy-object %s %s\\n' "$source_key" "$key" >> "$FAKE_LOG"
        mkdir -p "$(dirname "$FAKE_R2/$key")"
        cp "$FAKE_R2/$source_key" "$FAKE_R2/$key"
        printf '{"CopyObjectResult":{}}\\n'
        ;;
      delete-object)
        printf 'aws s3api delete-object %s\\n' "$key" >> "$FAKE_LOG"
        rm -f "$FAKE_R2/$key"
        ;;
      list-objects-v2)
        printf 'aws s3api list-objects-v2\\n' >> "$FAKE_LOG"
        printf 'None\\n'
        ;;
      *) printf 'fake aws: unexpected s3api %s\\n' "$op" >&2; exit 2 ;;
    esac
    ;;
  *) printf 'fake aws: unexpected %s %s\\n' "$service" "$op" >&2; exit 2 ;;
esac
`,
  mongodump: `#!/usr/bin/env bash
set -euo pipefail
n=$(( $(cat "$FAKE_STATE/mongodump" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_STATE/mongodump"
args=''
for a in "$@"; do
  case "$a" in --uri=*) args="$args --uri=<redacted>" ;; *) args="$args $a" ;; esac
done
printf 'mongodump%s\\n' "$args" >> "$FAKE_LOG"
printf '2026-10-01T17:00:01.000+0000\\twriting fixture.users to archive on stdout\\n' >&2
if [ "$n" -le "\${FAKE_MONGODUMP_FAIL_RUNS:-0}" ]; then
  printf '2026-10-01T17:00:01.000+0000\\tFailed: fixture connection reset\\n' >&2
  exit 1
fi
# Attempt-specific bytes, so a hash or archive left over from a failed
# attempt can never pass for the promoted one.
printf 'attempt %s\\n' "$n"
head -c "\${FAKE_MONGODUMP_BYTES:-4096}" /dev/zero
printf '2026-10-01T17:00:02.000+0000\\tdone dumping fixture.users (3 documents)\\n' >&2
`,
  mongoexport: `#!/usr/bin/env bash
set -euo pipefail
n=$(( $(cat "$FAKE_STATE/mongoexport" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_STATE/mongoexport"
args=''
for a in "$@"; do
  case "$a" in --uri=*) args="$args --uri=<redacted>" ;; *) args="$args $a" ;; esac
done
printf 'mongoexport%s\\n' "$args" >> "$FAKE_LOG"
case "\${FAKE_MONGOEXPORT:-ok}" in
  ok) printf '{"ts":{"$timestamp":{"t":%d,"i":7}},"t":5}\\n' "$((1790000000 + n))" ;;
  numberlong) printf '{"ts":{"$timestamp":{"t":%d,"i":7}},"t":{"$numberLong":"5"}}\\n' "$((1790000000 + n))" ;;
  fail) printf 'Failed: fixture auth failure for leak-fixture@example.invalid\\n' >&2; exit 1 ;;
  garbage)
    printf '{"ts":"leak-fixture@example.invalid"}\\n'
    printf 'leak-fixture@example.invalid\\n' >&2
    ;;
esac
`,
  curl: `#!/usr/bin/env bash
printf 'curl %s\\n' "\${@: -1}" >> "$FAKE_LOG"
`,
  // GNU date -d is missing on macOS (pre-push); the sweep only needs a number.
  date: `#!/usr/bin/env bash
if /bin/date "$@" 2>/dev/null; then exit 0; fi
for a in "$@"; do
  if [ "$a" = -d ]; then printf '0\\n'; exit 0; fi
done
exit 1
`,
  // macOS has no timeout(1); Debian does. Record the bound, then run the command.
  timeout: `#!/usr/bin/env bash
printf 'timeout %s\\n' "$1" >> "$FAKE_LOG"
shift
exec "$@"
`,
  // Never really sleep: record the backoff so the schedule itself is asserted.
  sleep: `#!/usr/bin/env bash
printf 'sleep %s\\n' "$1" >> "$FAKE_LOG"
`,
};

const URI_SENTINEL = "mongodb://uri-sentinel.invalid:27017";
const BUCKET = "fixture-bucket";

function listObjects(root, prefix = "") {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(
    (entry) => {
      const key = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.isDirectory() ? listObjects(root, key) : [key];
    },
  );
}

// Runs the real script with only the fakes, /usr/bin, /bin, /usr/sbin and
// /sbin on PATH. macOS keeps sha256sum in /sbin; Debian in /usr/bin. Pass
// `undefined` in `env` to unset a default; list `omit` to drop a fake.
function runBackup(t, { env = {}, omit = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "mongo-r2-backup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [bin, r2, state, tmp] = ["bin", "r2", "state", "tmp"].map((name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  });
  const callLog = join(root, "calls.log");
  writeFileSync(callLog, "");
  for (const [name, body] of Object.entries(FAKES)) {
    if (!omit.includes(name)) {
      writeFileSync(join(bin, name), body, { mode: 0o755 });
    }
  }
  const merged = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: root,
    TMPDIR: tmp,
    FAKE_LOG: callLog,
    FAKE_R2: r2,
    FAKE_STATE: state,
    MONGO_BACKUP_URI: URI_SENTINEL,
    MONGO_BACKUP_R2_ACCOUNT_ID: "fixture-account",
    MONGO_BACKUP_R2_ACCESS_KEY_ID: "fixture-access-key",
    MONGO_BACKUP_R2_SECRET_ACCESS_KEY: "fixture-secret-key",
    MONGO_BACKUP_R2_BUCKET: BUCKET,
    BACKUP_DEADMAN_URL: "https://deadman.invalid/fixture",
    BACKUP_RETRY_BASE_SECONDS: "0",
    ...env,
  };
  const childEnv = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  );
  const result = spawnSync("bash", [resolve(dir, "mongo-r2-backup.sh")], {
    encoding: "utf8",
    env: childEnv,
    timeout: 60_000,
  });
  const calls = readFileSync(callLog, "utf8").split("\n").filter(Boolean);
  const objects = listObjects(r2).sort();
  const read = (key) => readFileSync(join(r2, key));
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls,
    objects,
    read,
    tmpLeft: readdirSync(tmp),
    // What $TMPDIR held while the archive streamed: proves tmpLeft looked in
    // the directory the script really used.
    tmpSeen: existsSync(join(state, "tmp-seen"))
      ? readFileSync(join(state, "tmp-seen"), "utf8")
          .split("\n")
          .filter(Boolean)
      : [],
    count: (pattern) => calls.filter((line) => pattern.test(line)).length,
    last: (pattern) => calls.findLastIndex((line) => pattern.test(line)),
    first: (pattern) => calls.findIndex((line) => pattern.test(line)),
  };
}

const DEADMAN = /^curl https:\/\/deadman\.invalid\/fixture$/;

function finalArchive(run) {
  const keys = run.objects.filter((key) =>
    /^mongo\/railway-[0-9TZ-]+\.archive\.gz$/.test(key),
  );
  assert.equal(
    keys.length,
    1,
    `expected one promoted archive, got ${run.objects}`,
  );
  return keys[0];
}

test("mongo-r2-backup.sh > a clean run logs info on stdout and nothing on stderr", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);
  for (const line of [
    /^\[backup\] dumping to s3:\/\/fixture-bucket\/mongo\/\.incoming\/railway-\S+\.archive\.gz/m,
    /^\[mongodump\] .*done dumping fixture\.users \(3 documents\)$/m,
    // The fake writes "attempt 1\n" (10 bytes), then 4096 zero bytes.
    /^\[backup\] uploaded 4106 bytes$/m,
    /^\[backup\] promoted mongo\/railway-\S+\.archive\.gz with SHA-256 sidecar$/m,
    /^\[backup\] deadman pinged$/m,
    /^\[backup\] done$/m,
  ]) {
    assert.match(
      run.stdout,
      line,
      "routine progress must be info-level (stdout)",
    );
  }
  assert.equal(run.stderr, "", "stderr is reserved for warnings and errors");
  assert.ok(
    !`${run.stdout}${run.stderr}`.includes("uri-sentinel"),
    "the Mongo URI must never be logged",
  );

  const archive = finalArchive(run);
  assert.deepEqual(run.objects, [archive, `${archive}.sha256`]);
  assert.equal(
    run.read(`${archive}.sha256`).toString("utf8").trim(),
    createHash("sha256").update(run.read(archive)).digest("hex"),
  );
  assert.equal(run.count(DEADMAN), 1);
  assert.deepEqual(run.tmpLeft, [], "the private temp dir must be removed");
});

test("mongo-r2-backup.sh > configuration errors go to stderr as ERROR before any dump", (t) => {
  const run = runBackup(t, { env: { MONGO_BACKUP_R2_BUCKET: "" } });
  assert.notEqual(run.status, 0);
  assert.match(
    run.stderr,
    /^\[backup\] ERROR: missing required env: MONGO_BACKUP_R2_BUCKET$/m,
  );
  assert.equal(run.count(/^mongodump/), 0);
  assert.equal(run.count(DEADMAN), 0);
});

const ARCHIVE_UPLOAD =
  /^aws s3 cp - mongo\/\.incoming\/railway-\S+\.archive\.gz$/;
const ARCHIVE_PROMOTE =
  /^aws s3api copy-object \S+\.archive\.gz mongo\/railway-\S+\.archive\.gz$/;
const CHECKSUM_PROMOTE =
  /^aws s3api copy-object \S+\.sha256 mongo\/railway-\S+\.sha256$/;

// Production 2026-09-27: R2 answered InvalidPart on CompleteMultipartUpload
// after a finished dump, and the night had no backup. A stream cannot be
// re-sent, so the retry re-runs the whole streamed dump.
test("mongo-r2-backup.sh > an induced upload failure is re-dumped and promoted once", (t) => {
  const run = runBackup(t, { env: { FAKE_AWS_FAIL_ARCHIVE_UPLOADS: "1" } });
  assert.equal(run.status, 0, run.stderr);

  const uploads = run.calls.filter((line) => ARCHIVE_UPLOAD.test(line));
  assert.equal(uploads.length, 2, "one failed and one good upload");
  assert.equal(
    uploads[0],
    uploads[1],
    "the retry reuses the same .incoming/ key",
  );
  assert.equal(run.count(/^mongodump /), 2, "a stream cannot be re-sent");
  assert.match(run.stderr, /InvalidPart/);
  assert.match(
    run.stderr,
    /^\[backup\] WARN: attempt 1\/4 failed \(mongodump exit 0, upload exit 1\); re-dumping in 0s$/m,
  );
  assert.doesNotMatch(run.stderr, /ERROR/);

  assert.ok(run.first(CHECKSUM_PROMOTE) < run.first(ARCHIVE_PROMOTE));
  assert.equal(run.count(ARCHIVE_PROMOTE), 1);
  assert.equal(run.count(DEADMAN), 1, "the dead-man pings once, on success");
  assert.ok(run.first(DEADMAN) > run.last(/^aws s3api (copy|delete)-object /));

  const archive = finalArchive(run);
  assert.deepEqual(run.objects, [archive, `${archive}.sha256`]);
  assert.equal(
    run.read(`${archive}.sha256`).toString("utf8").trim(),
    createHash("sha256").update(run.read(archive)).digest("hex"),
    "the promoted sidecar must hash the promoted archive, not a failed attempt",
  );
  assert.deepEqual(run.tmpLeft, []);
});

test("mongo-r2-backup.sh > a failed mongodump is retried too", (t) => {
  const run = runBackup(t, { env: { FAKE_MONGODUMP_FAIL_RUNS: "2" } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.count(/^mongodump /), 3);
  assert.match(
    run.stderr,
    /^\[mongodump\] .*Failed: fixture connection reset$/m,
  );
  assert.match(
    run.stderr,
    /^\[backup\] WARN: attempt 2\/4 failed \(mongodump exit 1,/m,
  );
  assert.equal(run.count(DEADMAN), 1);
  finalArchive(run);
});

test("mongo-r2-backup.sh > backs off 1x, 4x, 9x BACKUP_RETRY_BASE_SECONDS between attempts", (t) => {
  const run = runBackup(t, {
    env: { BACKUP_RETRY_BASE_SECONDS: "2", FAKE_AWS_FAIL_ARCHIVE_UPLOADS: "3" },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(
    run.calls.filter((line) => line.startsWith("sleep ")),
    ["sleep 2", "sleep 8", "sleep 18"],
  );
  assert.equal(run.count(ARCHIVE_UPLOAD), 4);
});

for (const [name, env] of [
  ["every upload fails", { FAKE_AWS_FAIL_ARCHIVE_UPLOADS: "99" }],
  [
    "every staged archive is suspiciously small",
    { FAKE_MONGODUMP_BYTES: "100" },
  ],
]) {
  test(`mongo-r2-backup.sh > gives up after 4 attempts when ${name}, with no ping`, (t) => {
    const run = runBackup(t, { env });
    assert.notEqual(run.status, 0);
    assert.match(
      run.stderr,
      /^\[backup\] ERROR: dump and upload failed after 4 attempts; nothing was promoted$/m,
    );
    assert.equal(run.count(/^mongodump /), 4, "bounded: exactly 4 attempts");
    assert.equal(run.count(/^aws s3api copy-object /), 0);
    assert.equal(
      run.count(DEADMAN),
      0,
      "a failed night must never reset the dead-man",
    );
    assert.ok(
      run.objects.every((key) => key.startsWith("mongo/.incoming/")),
      `nothing may be promoted: ${run.objects}`,
    );
    assert.deepEqual(run.tmpLeft, [], "the private temp dir must be removed");
  });
}

test("mongo-r2-backup.sh > rejects a malformed BACKUP_RETRY_BASE_SECONDS before dumping", (t) => {
  for (const value of ["abc", "-1", "1.5", "015", "601"]) {
    const run = runBackup(t, { env: { BACKUP_RETRY_BASE_SECONDS: value } });
    assert.notEqual(run.status, 0, `accepted ${JSON.stringify(value)}`);
    assert.match(run.stderr, /^\[backup\] ERROR: BACKUP_RETRY_BASE_SECONDS /m);
    assert.equal(run.count(/^mongodump /), 0);
  }
});

// Plan §6.1 producer sidecar: optional, best effort, off by default.
const META_UPLOAD =
  /^aws s3 cp file mongo\/railway-\S+\.archive\.gz\.meta\.json$/;
const OPLOG_READ =
  /^mongoexport --uri=<redacted> --db=local --collection=oplog\.rs --fields=ts,t --sort=\{"\$natural":-1\} --limit=1 --quiet$/;
const LEAK = "leak-fixture@example.invalid";

function readMeta(run) {
  const archive = finalArchive(run);
  assert.ok(run.objects.includes(`${archive}.meta.json`), `${run.objects}`);
  const meta = JSON.parse(run.read(`${archive}.meta.json`).toString("utf8"));
  assert.deepEqual(Object.keys(meta), [
    "v",
    "archive_key",
    "pre_dump_optime",
    "post_dump_optime",
    "oplog_last_ts",
    "generated_at",
  ]);
  assert.equal(meta.v, 1);
  assert.equal(meta.archive_key, archive);
  assert.match(meta.generated_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  return meta;
}

for (const mode of ["ok", "numberlong"]) {
  test(`mongo-r2-backup.sh > BACKUP_SIDECAR=1 writes the oplog sidecar after promotion (${mode})`, (t) => {
    const run = runBackup(t, {
      env: { BACKUP_SIDECAR: "1", FAKE_MONGOEXPORT: mode },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, "");
    assert.equal(run.count(OPLOG_READ), 2, "one read before and one after");
    const reads = run.calls.flatMap((line, i) =>
      OPLOG_READ.test(line) ? [i] : [],
    );
    for (const i of reads) {
      assert.equal(
        run.calls[i - 1],
        "timeout 60",
        "a hung read must be bounded",
      );
    }
    assert.ok(
      reads[0] < run.first(/^mongodump /) &&
        reads[1] > run.first(/^mongodump /),
    );

    const meta = readMeta(run);
    assert.deepEqual(meta.pre_dump_optime, {
      ts: { t: 1790000001, i: 7 },
      t: 5,
    });
    assert.deepEqual(meta.post_dump_optime, {
      ts: { t: 1790000002, i: 7 },
      t: 5,
    });
    assert.deepEqual(meta.oplog_last_ts, meta.post_dump_optime.ts);

    assert.ok(run.first(META_UPLOAD) > run.last(ARCHIVE_PROMOTE));
    assert.ok(run.first(META_UPLOAD) < run.first(DEADMAN));
    assert.match(
      run.stdout,
      /^\[backup\] sidecar written mongo\/railway-\S+\.archive\.gz\.meta\.json$/m,
    );
    assert.deepEqual(run.tmpLeft, []);
  });
}

test("mongo-r2-backup.sh > the sidecar brackets the attempt that was promoted", (t) => {
  const run = runBackup(t, {
    env: { BACKUP_SIDECAR: "1", FAKE_AWS_FAIL_ARCHIVE_UPLOADS: "1" },
  });
  assert.equal(run.status, 0, run.stderr);
  const meta = readMeta(run);
  // Read 1 preceded the failed attempt; reads 2 and 3 bracket the good one.
  assert.equal(run.count(OPLOG_READ), 3);
  assert.equal(meta.pre_dump_optime.ts.t, 1790000002);
  assert.equal(meta.post_dump_optime.ts.t, 1790000003);
});

test("mongo-r2-backup.sh > the sidecar is off unless BACKUP_SIDECAR is exactly 1", (t) => {
  for (const value of [undefined, "", "0", "true", "yes"]) {
    const run = runBackup(t, { env: { BACKUP_SIDECAR: value } });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.count(/^mongoexport/), 0, `BACKUP_SIDECAR=${value}`);
    assert.ok(!run.objects.some((key) => key.endsWith(".meta.json")));
  }
});

for (const [name, options] of [
  ["mongoexport fails", { env: { FAKE_MONGOEXPORT: "fail" } }],
  [
    "mongoexport prints something unexpected",
    { env: { FAKE_MONGOEXPORT: "garbage" } },
  ],
  // Also the no-timeout(1) path, as on a macOS shell.
  ["mongoexport is not installed", { omit: ["mongoexport", "timeout"] }],
]) {
  test(`mongo-r2-backup.sh > a sidecar read never fails the backup when ${name}`, (t) => {
    const run = runBackup(t, {
      ...options,
      env: { BACKUP_SIDECAR: "1", ...options.env },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.count(DEADMAN), 1);
    assert.match(
      run.stderr,
      /^\[backup\] WARN: sidecar: pre-dump optime unavailable/m,
    );
    assert.match(
      run.stderr,
      /^\[backup\] WARN: sidecar: post-dump optime unavailable/m,
    );
    assert.doesNotMatch(run.stderr, /ERROR/);

    const meta = readMeta(run);
    assert.equal(meta.pre_dump_optime, null);
    assert.equal(meta.post_dump_optime, null);
    assert.equal(meta.oplog_last_ts, null);
    for (const text of [
      run.stdout,
      run.stderr,
      ...run.objects.map((key) => run.read(key).toString("latin1")),
    ]) {
      assert.ok(
        !text.includes(LEAK),
        "mongoexport output must never be echoed",
      );
    }
  });
}

test("mongo-r2-backup.sh > skips a sidecar whose key would not be valid JSON", (t) => {
  const run = runBackup(t, {
    env: { BACKUP_SIDECAR: "1", BACKUP_LABEL: 'odd"label' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stderr,
    /^\[backup\] WARN: sidecar: archive key is not JSON-safe; skipped$/m,
  );
  assert.ok(!run.objects.some((key) => key.endsWith(".meta.json")));
  assert.equal(run.count(DEADMAN), 1);
});

test("mongo-r2-backup.sh > its private temp dir lives under TMPDIR and is removed", (t) => {
  const run = runBackup(t);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(
    run.tmpSeen.some((name) => name.startsWith("mongo-r2-backup.")),
    `the temp dir was not under TMPDIR while the archive streamed: ${run.tmpSeen}`,
  );
  assert.deepEqual(run.tmpLeft, [], "the private temp dir must be removed");
});

test("mongo-r2-backup.sh > the sidecar upload is bounded in time", (t) => {
  const run = runBackup(t, { env: { BACKUP_SIDECAR: "1" } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  const upload = run.calls.findIndex((line) => META_UPLOAD.test(line));
  assert.ok(upload > 0, run.calls.join("\n"));
  assert.equal(
    run.calls[upload - 1],
    "timeout 120",
    "a stalled sidecar PUT must be bounded",
  );
  assert.ok(
    upload < run.first(DEADMAN),
    "the dead-man waits for nothing unbounded",
  );
});

test("mongo-r2-backup.sh > a failed sidecar upload never fails the backup", (t) => {
  const run = runBackup(t, {
    env: { BACKUP_SIDECAR: "1", FAKE_AWS_FAIL_META: "1" },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stderr,
    /^\[backup\] WARN: sidecar upload failed; the archive is unaffected$/m,
  );
  assert.equal(run.count(DEADMAN), 1);
  assert.ok(!run.objects.some((key) => key.endsWith(".meta.json")));
  finalArchive(run);
});

test("scripts/backup/railway.json > cron schedule and NEVER restart", () => {
  assert.equal(railwayJson.deploy?.restartPolicyType, "NEVER");
  assert.equal(railwayJson.deploy?.cronSchedule, "0 17 * * *");
  assert.equal(railwayJson.deploy?.numReplicas, 1);
  assert.equal(
    railwayJson.deploy?.startCommand,
    "/usr/local/bin/mongo-r2-backup",
  );
});

test("backup image > pins MongoDB 8.3-compatible tools and ships exactly mongodump and mongoexport", () => {
  assert.match(dockerfile, /MONGO_TOOLS_VERSION=100\.17\.0/);
  assert.doesNotMatch(
    dockerfile,
    /bin\/\*/,
    "the producer image must not ship unused database tools",
  );
  // Positive allow-list: a wildcard ban alone would miss an extra named tool.
  const shipped = [
    // Any copy out of the tools tarball, by glob or by its explicit versioned path.
    ...dockerfile.matchAll(/mongodb-database-tools-[^/\s]*\/bin\/(\S+)/g),
  ].map((m) => m[1]);
  assert.deepEqual(
    shipped,
    ["mongodump", "mongoexport"],
    "mongoexport (sidecar) comes from the same pinned tarball; nothing else ships",
  );
  assert.equal(
    dockerfile.match(/https:\/\//g)?.length,
    2,
    "the sidecar must not add a download: only the tools tarball and aws-cli",
  );
  assert.match(dockerfile, /mongoexport --version/);
});

// aws-cli v2.23.0+ turns on default CRC checksums that Cloudflare R2 rejects
// with 501 Not Implemented, crashing every backup. The producer image MUST pin
// the CLI below 2.23.0; an unpinned `awscli-exe-linux-x86_64.zip` silently
// re-breaks R2 on the next rebuild. See aws/aws-cli#9214.
test("backup image > pins aws-cli below the 2.23.0 R2 checksum break", () => {
  const pin = dockerfile.match(/AWSCLI_VERSION=(\d+)\.(\d+)\.(\d+)/);
  assert.ok(pin, "Dockerfile must pin AWSCLI_VERSION (not the unversioned zip)");
  const [major, minor] = [Number(pin[1]), Number(pin[2])];
  assert.ok(
    major === 2 && minor < 23,
    `aws-cli must be pinned < 2.23.0 for R2; found ${pin[1]}.${pin[2]}.${pin[3]}`,
  );
  // The download URL must consume the pin, not fetch "latest".
  assert.match(
    dockerfile,
    /awscli-exe-linux-x86_64-\$\{AWSCLI_VERSION\}\.zip/,
    "the aws-cli download must use the pinned ${AWSCLI_VERSION}, never the unversioned latest zip",
  );
  assert.doesNotMatch(
    dockerfile,
    /awscli-exe-linux-x86_64\.zip/,
    "must not download the unversioned (latest) aws-cli zip",
  );
});

// The pin is the real fix, but keep the documented env workaround wired too so
// the low-level s3api calls stay R2-safe if the pin is ever bumped.
test("mongo-r2-backup.sh > disables default aws-cli upload checksums for R2", () => {
  assert.match(script, /AWS_REQUEST_CHECKSUM_CALCULATION=when_required/);
  assert.match(script, /AWS_RESPONSE_CHECKSUM_VALIDATION=when_required/);
});

test("local restore proof > is immutable, isolated, exact, and self-cleaning", () => {
  assert.match(
    localRestoreProof,
    /mongo\/railway-2026-07-28T044029Z\.archive\.gz/,
  );
  assert.match(localRestoreProof, /expected_size=194561472/);
  assert.match(
    localRestoreProof,
    /expected_sha=c64cf53b98d1e79b84eaa73970b494de999b2a64ea33b9cc623c6b3830c7693e/,
  );
  assert.match(localRestoreProof, /\[ "\$archive_sha" != "\$expected_sha" \]/);
  assert.match(localRestoreProof, /mongo:8\.3\.7/);
  assert.match(localRestoreProof, /--stopOnError/);
  assert.match(localRestoreProof, /users:\s*760/);
  assert.match(localRestoreProof, /usermycashbacks:\s*1410613/);
  assert.match(localRestoreProof, /offer_id/);
  assert.match(localRestoreProof, /offer_name/);
  assert.match(localRestoreProof, /trap cleanup EXIT INT TERM/);
  assert.match(localRestoreProof, /mktemp -d/);
  assert.doesNotMatch(
    localRestoreProof,
    /Developer\/gogocash-backups/,
    "proof must not touch the user's existing backup directory",
  );
  assert.doesNotMatch(
    localRestoreProof,
    /printf[^\n]*MONGO_BACKUP_R2_(ACCESS|SECRET)/,
    "credentials must never be printed",
  );
});
