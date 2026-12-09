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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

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
    script.indexOf("mongodump --config="),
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
  assert.match(script, /aws_r2 --exec-stream s3 cp -/);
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
  "inspect-aws": `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const configPresent = fs.readdirSync(process.env.TMPDIR).some(name => fs.existsSync(path.join(process.env.TMPDIR, name, "mongo-tools.json")));
fs.appendFileSync(path.join(process.env.FAKE_STATE, "aws-inputs.jsonl"), JSON.stringify({
  phase: process.argv[2], configPresent,
  exportedUri: Object.hasOwn(process.env, "MONGO_BACKUP_URI") || Object.hasOwn(process.env, "mongo_config_uri"),
}) + "\\n");
`,
  "inspect-mongo": `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const [tool, ...args] = process.argv.slice(2);
const index = args.indexOf("--config");
const configPath = index < 0 ? args.find(a => a.startsWith("--config="))?.slice(9) : args[index + 1];
const observation = { tool, args, configPath: configPath ?? null };
if (configPath) {
  observation.mode = fs.statSync(configPath).mode & 0o777;
  observation.directoryMode = fs.statSync(path.dirname(configPath)).mode & 0o777;
  observation.configText = fs.readFileSync(configPath, "utf8").trimEnd();
  observation.uri = JSON.parse(observation.configText).uri;
}
fs.appendFileSync(path.join(process.env.FAKE_STATE, "mongo-inputs.jsonl"), JSON.stringify(observation) + "\\n");
`,
  aws: `#!/usr/bin/env bash
set -euo pipefail
if [ -n "\${FAKE_RAW_TOOL_ERROR:-}" ]; then printf '%s\\n' "$FAKE_RAW_TOOL_ERROR" >&2; fi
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
observe_aws() {
  if [ "\${FAKE_OBSERVE_AWS:-0}" = 1 ]; then inspect-aws "$1"; fi
  if [ "\${FAKE_AWS_HOLD_PHASE:-}" = "$1" ]; then
    # Record credential lifetime before a deliberately blocked foreground call.
    # The finite hold releases the pending signal so this fixture leaves no child.
    if [ -n "\${FAKE_AWS_HOLD_SIGNAL:-}" ]; then kill -s "$FAKE_AWS_HOLD_SIGNAL" "$PPID"; fi
    /bin/sleep 0.2
    exit 1
  fi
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
      *.sha256) observe_aws checksum-upload ;;
      *.archive.gz)
        ls -A "$TMPDIR" >> "$FAKE_STATE/tmp-seen" 2>/dev/null || true
        if [ -n "\${FAKE_UPLOAD_HOLD_SIGNAL:-}" ]; then
          printf '%s' "$$" > "$FAKE_STATE/held-upload"
          kill -s "$FAKE_UPLOAD_HOLD_SIGNAL" "$PPID"
          exec /bin/sleep 30
        fi
        # R2 InvalidPart surfaces only after every part was read.
        if [ "$(bump archive-uploads)" -le "\${FAKE_AWS_FAIL_ARCHIVE_UPLOADS:-0}" ]; then
          rm -f "$body"
          if [ -n "\${FAKE_RAW_TOOL_ERROR:-}" ]; then printf '%s\\n' "$FAKE_RAW_TOOL_ERROR"; fi
          printf 'upload failed: - to s3://%s An error occurred (InvalidPart) when calling the CompleteMultipartUpload operation\\n' "$key" >&2
          exit 1
        fi
        ;;
      *.meta.json)
        observe_aws meta-upload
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
  # Non-recursive listing in the CLI's own layout: PRE lines for sub-prefixes,
  # then date, time, size and the key relative to the listed prefix.
  # FAKE_AWS_FAIL_LS=1 fails after the page is printed, as a later page can.
  's3 ls')
    prefix="\${1#s3://*/}"
    printf 'aws s3 ls %s\\n' "$prefix" >> "$FAKE_LOG"
    # The prune runs before the dead-man: an unbounded read could hold both.
    if [ "$read_timeout" = 0 ] || [ -z "$read_timeout" ]; then
      printf 'fake aws: unbounded read timeout for a prune listing\\n' >&2
      exit 3
    fi
    ls -A "$FAKE_R2/$prefix" | while IFS= read -r entry; do
      if [ -d "$FAKE_R2/$prefix$entry" ]; then
        printf '                           PRE %s/\\n' "$entry"
      else
        printf '2026-10-01 17:00:00 %10s %s\\n' "$(wc -c < "$FAKE_R2/$prefix$entry" | tr -d ' ')" "$entry"
      fi
    done
    if [ "\${FAKE_AWS_FAIL_LS:-0}" = 1 ]; then
      printf 'An error occurred (AccessDenied) when calling the ListObjectsV2 operation: leak-fixture@example.invalid via https://fixture-account.r2.cloudflarestorage.com\\n' >&2
      exit 1
    fi
    ;;
  # FAKE_AWS_FAIL_RM: space-separated keys whose delete is refused.
  's3 rm')
    key="\${1#s3://*/}"
    printf 'aws s3 rm %s\\n' "$key" >> "$FAKE_LOG"
    if [ "$read_timeout" = 0 ] || [ -z "$read_timeout" ]; then
      printf 'fake aws: unbounded read timeout for a prune delete\\n' >&2
      exit 3
    fi
    case " \${FAKE_AWS_FAIL_RM:-} " in
      *" $key "*)
        printf 'delete failed: %s An error occurred (AccessDenied) when calling the DeleteObject operation: leak-fixture@example.invalid via https://fixture-account.r2.cloudflarestorage.com\\n' "$1" >&2
        exit 1
        ;;
    esac
    rm -f "$FAKE_R2/$key"
    printf 'delete: %s\\n' "$1"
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
        observe_aws head-object
        printf 'aws s3api head-object %s\\n' "$key" >> "$FAKE_LOG"
        if [ "\${FAKE_AWS_BAD_SIZE:-0}" = 1 ]; then printf '%s\\n' "$FAKE_RAW_TOOL_ERROR"; exit 0; fi
        if [ ! -f "$FAKE_R2/$key" ]; then
          printf 'An error occurred (404) when calling the HeadObject operation\\n' >&2
          exit 254
        fi
        wc -c < "$FAKE_R2/$key" | tr -d ' '
        ;;
      copy-object)
        observe_aws copy-object
        printf 'aws s3api copy-object %s %s\\n' "$source_key" "$key" >> "$FAKE_LOG"
        mkdir -p "$(dirname "$FAKE_R2/$key")"
        cp "$FAKE_R2/$source_key" "$FAKE_R2/$key"
        printf '{"CopyObjectResult":{}}\\n'
        ;;
      delete-object)
        observe_aws delete-object
        printf 'aws s3api delete-object %s\\n' "$key" >> "$FAKE_LOG"
        rm -f "$FAKE_R2/$key"
        ;;
      list-objects-v2)
        observe_aws list-objects-v2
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
inspect-mongo mongodump "$@"
if [ -n "\${FAKE_RAW_TOOL_ERROR:-}" ]; then printf '%s\\n' "$FAKE_RAW_TOOL_ERROR" >&2; fi
if [ -n "\${FAKE_DUMP_HOLD_SIGNAL:-}" ]; then
  printf '%s' "$$" > "$FAKE_STATE/held-dump"
  kill -s "$FAKE_DUMP_HOLD_SIGNAL" "$PPID"
  exec /bin/sleep 30
fi
if [ -n "\${FAKE_DUMP_SIGNAL:-}" ]; then kill -s "$FAKE_DUMP_SIGNAL" "$PPID"; exit 1; fi
n=$(( $(cat "$FAKE_STATE/mongodump" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_STATE/mongodump"
args=''
for a in "$@"; do
  case "$a" in --uri=*) args="$args --uri=<redacted>" ;; *) args="$args $a" ;; esac
done
printf 'mongodump%s\\n' "$args" >> "$FAKE_LOG"
printf '2026-10-01T17:00:01.000+0000\\twriting fixture.users to archive on stdout\\n' >&2
if [ "$n" -le "\${FAKE_MONGODUMP_FAIL_RUNS:-0}" ]; then
  if [ -n "\${FAKE_RAW_TOOL_ERROR:-}" ]; then printf '%s\\n' "$FAKE_RAW_TOOL_ERROR"; fi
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
inspect-mongo mongoexport "$@"
if [ -n "\${FAKE_RAW_TOOL_ERROR:-}" ]; then printf '%s\\n' "$FAKE_RAW_TOOL_ERROR" >&2; fi
if [ -n "\${FAKE_EXPORT_HOLD_SIGNAL:-}" ]; then
  printf '%s' "$$" > "$FAKE_STATE/held-export"
  kill -s "$FAKE_EXPORT_HOLD_SIGNAL" "$FAKE_BACKUP_PID"
  exec /bin/sleep 30
fi
n=$(( $(cat "$FAKE_STATE/mongoexport" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_STATE/mongoexport"
args=''
for a in "$@"; do
  case "$a" in --uri=*) args="$args --uri=<redacted>" ;; *) args="$args $a" ;; esac
done
printf 'mongoexport%s\\n' "$args" >> "$FAKE_LOG"
# JSON --fields always includes _id (mongoexport docs). The sidecar regex must
# not require a whole-line {ts,t} document: that shape never reaches production.
t=$((1790000000 + n))
case "\${FAKE_MONGOEXPORT:-ok}" in
  ok)
    printf '{"_id":{"$oid":"68e00000000000000000000%d"},"ts":{"$timestamp":{"t":%d,"i":7}},"t":5}\\n' "$n" "$t"
    ;;
  numberlong)
    printf '{"_id":{"$oid":"68e00000000000000000000%d"},"ts":{"$timestamp":{"t":%d,"i":7}},"t":{"$numberLong":"5"}}\\n' "$n" "$t"
    ;;
  id-nested)
    # Nested _id.{ts,t} must not win over document-level ts/t.
    printf '{"_id":{"ts":{"$timestamp":{"t":111,"i":1}},"t":{"$numberLong":"1"}},"ts":{"$timestamp":{"t":%d,"i":7}},"t":{"$numberLong":"5"}}\\n' "$t"
    ;;
  bare)
    printf '{"ts":{"$timestamp":{"t":%d,"i":7}},"t":5}\\n' "$t"
    ;;
  fail)
    if [ -n "\${FAKE_RAW_TOOL_ERROR:-}" ]; then printf '%s\\n' "$FAKE_RAW_TOOL_ERROR"; fi
    printf 'Failed: fixture auth failure for leak-fixture@example.invalid\\n' >&2; exit 1 ;;
  garbage)
    printf '{"_id":{"$oid":"deadbeefdeadbeefdeadbeef"},"ts":"leak-fixture@example.invalid"}\\n'
    printf 'leak-fixture@example.invalid\\n' >&2
    ;;
esac
`,
  curl: `#!/usr/bin/env bash
if [ -n "\${FAKE_RAW_TOOL_ERROR:-}" ]; then printf '%s\\n' "$FAKE_RAW_TOOL_ERROR"; printf '%s\\n' "$FAKE_RAW_TOOL_ERROR" >&2; fi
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
if [ -n "\${FAKE_RETRY_SIGNAL:-}" ]; then kill -s "$FAKE_RETRY_SIGNAL" "$PPID"; fi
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
// `undefined` in `env` to unset a default; list `omit` to drop a fake; list
// `seed` keys to place objects in the fake bucket before the run.
function runBackup(t, { env = {}, omit = [], seed = [], timeout = 60_000, systemTimeout = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "mongo-r2-backup-"));
  const [bin, r2, state, tmp] = ["bin", "r2", "state", "tmp"].map((name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  });
  t.after(() => {
    for (const name of ["held-dump", "held-upload", "held-export"]) {
      const file = join(state, name);
      if (existsSync(file)) {
        try { process.kill(Number(readFileSync(file, "utf8")), "SIGKILL"); } catch { /* already stopped */ }
      }
    }
    rmSync(root, { recursive: true, force: true });
  });
  for (const key of seed) {
    mkdirSync(dirname(join(r2, key)), { recursive: true });
    writeFileSync(join(r2, key), `fixture ${key}\n`);
  }
  const callLog = join(root, "calls.log");
  writeFileSync(callLog, "");
  for (const [name, body] of Object.entries(FAKES)) {
    if (!omit.includes(name) && !(systemTimeout && name === "timeout")) {
      writeFileSync(join(bin, name), body, { mode: 0o755 });
    }
  }
  // Omitting a fake must also hide the host's timeout. Linux has /usr/bin/timeout
  // while macOS does not; allowing it to leak into PATH changes the process
  // receiving a fixture's signal. Keep the other required host tools available.
  let systemPath = "/usr/bin:/bin:/usr/sbin:/sbin";
  if (omit.includes("timeout")) {
    const tools = join(root, "system-tools");
    mkdirSync(tools);
    for (const name of ["awk", "bash", "cat", "cp", "dirname", "grep", "head", "ls", "mkdir", "mkfifo", "mktemp", "mv", "rm", "rmdir", "sha256sum", "sort", "tee", "tr", "wc"]) {
      const path = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(parent => join(parent, name)).find(existsSync);
      assert.ok(path, `required fixture tool unavailable: ${name}`);
      symlinkSync(path, join(tools, name));
    }
    systemPath = tools;
  }
  const merged = {
    PATH: `${bin}:${systemPath}`,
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
  const runnerPath = join(root, "run-backup-fixture.sh");
  writeFileSync(
    runnerPath,
    '#!/usr/bin/env bash\nexport FAKE_BACKUP_PID=$$\ncommand -v timeout > "$FAKE_STATE/timeout-path" || :\nexec bash "$1"\n',
  );
  const result = spawnSync("bash", [runnerPath, resolve(dir, "mongo-r2-backup.sh")], {
    encoding: "utf8",
    env: childEnv,
    timeout,
    killSignal: "SIGKILL",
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
    mongoInputs: existsSync(join(state, "mongo-inputs.jsonl"))
      ? readFileSync(join(state, "mongo-inputs.jsonl"), "utf8").trim().split("\n").map(JSON.parse)
      : [],
    awsInputs: existsSync(join(state, "aws-inputs.jsonl"))
      ? readFileSync(join(state, "aws-inputs.jsonl"), "utf8").trim().split("\n").map(JSON.parse)
      : [],
    heldPids: ["held-dump", "held-upload", "held-export"].filter(name => existsSync(join(state, name))).map(name => Number(readFileSync(join(state, name), "utf8"))),
    timeoutPath: readFileSync(join(state, "timeout-path"), "utf8").trim(),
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
// A signal test proves that clean-up does not wait for the 30-second fake
// child, so any limit well under 30 s proves it. 3 s did not always cover a
// loaded runner's start-up, and failed the CI gate once (#6535).
const SIGNAL_RUN_LIMIT_MS = 15_000;

async function assertProcessStopped(pid) {
  const deadline = performance.now() + 1000;
  let state = "present";
  do {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") return "ESRCH";
      throw error;
    }
    if (process.platform === "linux") {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        state = stat.slice(stat.lastIndexOf(") ") + 2, stat.lastIndexOf(") ") + 3);
        // Group cleanup kills timeout and its child together. The child can
        // remain an unreaped zombie under init, but it cannot execute again.
        if (state === "Z") return "Linux state Z";
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        // A missing proc mount is not proof of exit. The next iteration must
        // observe ESRCH, or a readable proc entry must prove state Z.
        state = "proc entry absent";
      }
    }
    await delay(10);
  } while (performance.now() < deadline);
  assert.fail(`held sidecar process ${pid} is still executable after cleanup (state ${state})`);
}

test("mongo-r2-backup.sh > dump and sidecar receive only a private config path, preserving the normalized URI", (t) => {
  // Quotes, backslashes, Unicode and JSON controls must survive the config
  // boundary as data; none may be parsed as config syntax or shell expansion.
  const password = ["sentinel", "'\"\\$`#&", "密碼"].join("-");
  const uri = `mongodb://fixture:${password}@mongo.railway.internal:27017/db?appName=fixture\t\r\n\b\f\x01\x1b\x7f\u0080\u0085\u009f\u2028\u2029`;
  const run = runBackup(t, { env: { MONGO_BACKUP_URI: uri, BACKUP_SIDECAR: "1" } });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.mongoInputs.map(input => input.tool).sort(), ["mongodump", "mongoexport", "mongoexport"]);
  assert.deepEqual(run.mongoInputs.filter(input => input.args.some(arg => arg.includes("mongodb:") || arg.includes(password))).map(input => input.tool), [], "dump and export argv must contain no credentials");
  for (const input of run.mongoInputs) {
    assert.ok(input.args.every(arg => !arg.includes("mongodb:") && !arg.includes(password)), `${input.tool} leaked credentials into argv`);
    assert.equal(input.mode, 0o600);
    assert.equal(input.directoryMode, 0o700);
    assert.equal(input.uri, `${uri}&authSource=admin&replicaSet=rs0`);
    assert.doesNotMatch(input.configText, /[\x00-\x1f\x7f-\x9f]/, "YAML config must escape its non-printable characters");
    assert.ok(input.configPath.startsWith("/"));
    assert.equal(existsSync(input.configPath), false, "config must be removed after success");
  }
  assert.deepEqual(run.tmpLeft, []);
});

test("mongo-r2-backup.sh > retries reuse and then remove private config without exposing any raw tool output", (t) => {
  for (const env of [
    {},
    { FAKE_MONGODUMP_FAIL_RUNS: "2" },
    { FAKE_MONGODUMP_FAIL_RUNS: "99" },
    { FAKE_AWS_FAIL_ARCHIVE_UPLOADS: "2" },
    { FAKE_MONGOEXPORT: "fail" },
    { FAKE_AWS_BAD_SIZE: "1" },
  ]) {
    const secret = ["raw", "sentinel", "URI", "password"].join("-");
    const run = runBackup(t, { env: { BACKUP_SIDECAR: "1", FAKE_RAW_TOOL_ERROR: secret, ...env } });
    assert.ok(!`${run.stdout}${run.stderr}`.includes(secret), "raw tool stdout/stderr reached the operator");
    assert.equal(run.status, env.FAKE_MONGODUMP_FAIL_RUNS === "99" || env.FAKE_AWS_BAD_SIZE ? 1 : 0, run.stderr);
    assert.equal(new Set(run.mongoInputs.map(input => input.configPath)).size, 1);
    for (const input of run.mongoInputs) {
      assert.equal(input.mode, 0o600);
      assert.equal(existsSync(input.configPath), false, "config must be removed on every exit");
    }
    assert.deepEqual(run.tmpLeft, []);
  }
});

for (const [signal, code] of [["HUP", 129], ["INT", 130], ["TERM", 143]]) {
  test(`mongo-r2-backup.sh > ${signal} removes the private config during dump and retry backoff`, (t) => {
    for (const env of [{ FAKE_DUMP_SIGNAL: signal }, { FAKE_AWS_FAIL_ARCHIVE_UPLOADS: "1", FAKE_RETRY_SIGNAL: signal }]) {
      const run = runBackup(t, { env });
      assert.equal(run.status, code, run.stderr);
      assert.ok(run.mongoInputs.length > 0);
      for (const input of run.mongoInputs) assert.equal(existsSync(input.configPath), false);
      assert.equal(run.count(DEADMAN), 0);
      assert.equal(run.count(/^aws s3api copy-object /), 0);
      assert.deepEqual(run.tmpLeft, []);
    }
  });
}

test("mongo-r2-backup.sh > signals stop a held dump or upload without waiting for the child", (t) => {
  for (const signal of ["HUP", "INT", "TERM"]) {
    for (const key of ["FAKE_DUMP_HOLD_SIGNAL", "FAKE_UPLOAD_HOLD_SIGNAL"]) {
      const started = Date.now();
      const run = runBackup(t, { env: { [key]: signal }, timeout: SIGNAL_RUN_LIMIT_MS });
      t.diagnostic(`held ${key} ${signal}: ${Date.now() - started} ms`);
      assert.equal(run.status, { HUP: 129, INT: 130, TERM: 143 }[signal], "cleanup must finish before the 30-second fake child");
      assert.equal(run.heldPids.length, 1);
      for (const pid of run.heldPids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      assert.deepEqual(run.tmpLeft, []);
      assert.equal(run.count(DEADMAN), 0);
      assert.equal(run.count(/^aws s3api copy-object /), 0);
    }
  }
});

test("mongo-r2-backup.sh > signals stop a held sidecar read with or without timeout installed", async (t) => {
  const modes = [{ name: "fixture timeout", omit: [] }, { name: "no timeout", omit: ["timeout"] }];
  // Exercise GNU timeout's real supervisor/process group on Linux CI too.
  if (["/usr/bin/timeout", "/bin/timeout"].some(existsSync)) modes.push({ name: "system timeout", omit: [], systemTimeout: true });
  for (const signal of ["HUP", "INT", "TERM"]) {
    for (const mode of modes) {
      const started = Date.now();
      const run = runBackup(t, { env: { BACKUP_SIDECAR: "1", FAKE_EXPORT_HOLD_SIGNAL: signal }, ...mode, timeout: SIGNAL_RUN_LIMIT_MS });
      t.diagnostic(`held sidecar read ${signal} (${mode.name}): ${Date.now() - started} ms`);
      assert.equal(Boolean(run.timeoutPath), !mode.omit.includes("timeout"), "fixture must explicitly control timeout availability");
      assert.equal(run.status, { HUP: 129, INT: 130, TERM: 143 }[signal]);
      assert.equal(run.heldPids.length, 1);
      for (const pid of run.heldPids) {
        const state = await assertProcessStopped(pid);
        t.diagnostic(`sidecar cleanup ${signal} (${mode.name}): ${state}`);
      }
      assert.deepEqual(run.tmpLeft, []);
      assert.equal(run.count(DEADMAN), 0);
      assert.equal(run.count(/^aws s3api copy-object /), 0);
    }
  }
});

test("mongo-r2-backup.sh > a held checksum upload has no Mongo credential file before signal cleanup", (t) => {
  for (const [signal, code] of [["HUP", 129], ["INT", 130], ["TERM", 143]]) {
    const run = runBackup(t, { env: {
      BACKUP_SIDECAR: "1", FAKE_OBSERVE_AWS: "1",
      FAKE_AWS_HOLD_PHASE: "checksum-upload", FAKE_AWS_HOLD_SIGNAL: signal,
    } });
    const held = run.awsInputs.filter(input => input.phase === "checksum-upload");
    assert.equal(held.length, 1);
    assert.equal(held[0].configPresent, false, "the credential file survived into a blocked AWS-only phase");
    assert.equal(held[0].exportedUri, false);
    assert.equal(run.status, code);
    assert.deepEqual(run.tmpLeft, []);
    assert.equal(run.count(DEADMAN), 0);
  }
});

test("mongo-r2-backup.sh > Mongo config is absent during every later AWS phase and remains unexported across retries", (t) => {
  const run = runBackup(t, { env: {
    BACKUP_SIDECAR: "1", FAKE_OBSERVE_AWS: "1", FAKE_AWS_FAIL_ARCHIVE_UPLOADS: "1",
    mongo_config_uri: "inherited-fixture-must-not-stay-exported",
  } });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual([...new Set(run.awsInputs.map(input => input.phase))].sort(), [
    "checksum-upload", "copy-object", "delete-object", "head-object", "list-objects-v2", "meta-upload",
  ]);
  for (const input of run.awsInputs) {
    assert.equal(input.configPresent, false, input.phase);
    assert.equal(input.exportedUri, false, input.phase);
  }
  assert.ok(run.mongoInputs.filter(input => input.tool === "mongodump").length === 2);
  assert.equal(run.count(DEADMAN), 1);
  assert.deepEqual(run.tmpLeft, []);
});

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
    /^\[backup\] mongodump completed$/m,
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
  assert.doesNotMatch(run.stderr, /InvalidPart/, "raw AWS errors must not be replayed");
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
  assert.doesNotMatch(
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
  /^mongoexport --config=\S+ --db=local --collection=oplog\.rs --fields=ts,t --sort=\{"\$natural":-1\} --limit=1 --quiet$/;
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
  const body = JSON.stringify(meta);
  assert.ok(
    !body.includes("$oid") && !body.includes("$timestamp"),
    "the sidecar must store extracted optimes, never the mongoexport document",
  );
  return meta;
}

for (const mode of ["ok", "numberlong", "id-nested", "bare"]) {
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

// --- Retention prune (section 7) ---------------------------------------------
// Issue #3028: the prune must stay inert while BACKUP_RETENTION_DAYS is unset,
// and once set it may delete only old final archives with their sidecars. Ages
// come from the stamp in each key, so fixtures are stamped against the real
// clock and kept days away from any cutoff.
const JULY_ARCHIVE = "mongo/railway-2026-07-28T044029Z.archive.gz";
const PRUNE_CALL = /^aws s3 (ls|rm) /;
const NOTHING_PRUNED =
  /^\[backup\] ERROR: retention prune skipped; nothing was deleted$/m;
const UNSET_LINE =
  "[backup] BACKUP_RETENTION_DAYS unset — keeping all archives";

function stampDaysAgo(days) {
  const iso = new Date(Date.now() - days * 86_400_000).toISOString();
  return `${iso.slice(0, 10)}T${iso.slice(11, 19).replaceAll(":", "")}Z`;
}

function archiveDaysAgo(days, label = "railway") {
  return `mongo/${label}-${stampDaysAgo(days)}.archive.gz`;
}

const withSidecars = (keys) => keys.flatMap((key) => [key, `${key}.sha256`]);
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Keys the run asked the fake to delete, in call order.
function removed(run) {
  return run.calls.flatMap((line) => {
    const match = /^aws s3 rm (\S+)$/.exec(line);
    return match ? [match[1]] : [];
  });
}

function promotedKey(run) {
  const match = /^\[backup\] promoted (\S+) with SHA-256 sidecar$/m.exec(
    run.stdout,
  );
  assert.ok(match, run.stdout);
  return match[1];
}

function assertKept(run, keys) {
  for (const key of keys) {
    assert.ok(run.objects.includes(key), `${key} must survive the prune`);
  }
}

function assertNoLeak(run) {
  for (const text of [LEAK, "fixture-account"]) {
    assert.ok(
      !`${run.stdout}${run.stderr}`.includes(text),
      `the prune must never echo aws output or values (${text})`,
    );
  }
}

test("retention prune > unset or empty BACKUP_RETENTION_DAYS lists and deletes nothing, as before", (t) => {
  const seed = withSidecars([JULY_ARCHIVE, archiveDaysAgo(400)]);
  for (const value of [undefined, ""]) {
    const run = runBackup(t, {
      seed,
      // Never evaluated while the prune is off, so even invalid values are inert.
      env: {
        BACKUP_RETENTION_DAYS: value,
        BACKUP_RETENTION_KEEP_KEYS: "mongo/*",
        BACKUP_RETENTION_MIN_KEEP: "0",
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, "");
    assert.equal(run.count(PRUNE_CALL), 0, "no listing and no deletion");
    const lines = run.stdout.trimEnd().split("\n");
    assert.match(lines.at(-4), /^\[backup\] promoted /);
    assert.deepEqual(
      lines.slice(-3),
      [UNSET_LINE, "[backup] deadman pinged", "[backup] done"],
      "exactly today's single log line between promotion and the dead-man",
    );
    assertKept(run, seed);
  }
});

test("retention prune > a malformed BACKUP_RETENTION_DAYS deletes nothing and the dead-man still pings", (t) => {
  const seed = withSidecars([archiveDaysAgo(400), archiveDaysAgo(401)]);
  for (const value of [
    "abc",
    "0",
    "-1",
    "1.5",
    "030",
    "10000",
    "30 days",
    " 30",
    "3e1",
    "*",
    "٣٠",
    LEAK,
  ]) {
    const name = JSON.stringify(value);
    const run = runBackup(t, {
      seed,
      env: { BACKUP_RETENTION_DAYS: value, BACKUP_RETENTION_MIN_KEEP: "1" },
    });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.match(
      run.stderr,
      /^\[backup\] ERROR: BACKUP_RETENTION_DAYS must be a whole number of days from 1 to 9999$/m,
      name,
    );
    assert.match(run.stderr, NOTHING_PRUNED, name);
    assert.equal(run.count(PRUNE_CALL), 0, `${name}: no listing, no deletion`);
    assert.equal(run.count(DEADMAN), 1, name);
    assertKept(run, seed);
    for (const echoed of [LEAK, "٣٠"]) {
      assert.ok(
        !`${run.stdout}${run.stderr}`.includes(echoed),
        `${name}: the value must never be echoed`,
      );
    }
  }
});

test("retention prune > a malformed BACKUP_RETENTION_MIN_KEEP deletes nothing", (t) => {
  const seed = withSidecars([archiveDaysAgo(400)]);
  for (const value of ["0", "-1", "abc", "07", "10000", "1 2"]) {
    const name = JSON.stringify(value);
    const run = runBackup(t, {
      seed,
      env: { BACKUP_RETENTION_DAYS: "30", BACKUP_RETENTION_MIN_KEEP: value },
    });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.match(
      run.stderr,
      /^\[backup\] ERROR: BACKUP_RETENTION_MIN_KEEP must be a whole number from 1 to 9999$/m,
      name,
    );
    assert.match(run.stderr, NOTHING_PRUNED, name);
    assert.equal(run.count(PRUNE_CALL), 0, name);
    assert.equal(run.count(DEADMAN), 1, name);
    assertKept(run, seed);
  }
});

test("retention prune > an invalid BACKUP_RETENTION_KEEP_KEYS entry disables the prune, never widens it", (t) => {
  const seed = withSidecars([JULY_ARCHIVE, archiveDaysAgo(400)]);
  for (const bad of [
    `${JULY_ARCHIVE}.sha256`,
    `${JULY_ARCHIVE}.meta.json`,
    JULY_ARCHIVE.slice("mongo/".length),
    `s3://${BUCKET}/${JULY_ARCHIVE}`,
    `${JULY_ARCHIVE}/`,
    "mongo/*",
    "mongo/railway-*.archive.gz",
    "mongo/atlas-2026-07-28T044029Z.archive.gz",
    "mongo/railway-2026-13-28T044029Z.archive.gz",
    "mongo/railway-2026-07-28T04402Z.archive.gz",
    LEAK,
  ]) {
    const name = JSON.stringify(bad);
    const run = runBackup(t, {
      seed,
      env: {
        BACKUP_RETENTION_DAYS: "30",
        BACKUP_RETENTION_MIN_KEEP: "1",
        BACKUP_RETENTION_KEEP_KEYS: `${JULY_ARCHIVE},${bad}`,
      },
    });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.match(
      run.stderr,
      /^\[backup\] ERROR: BACKUP_RETENTION_KEEP_KEYS entry 2 is not an exact final archive key$/m,
      name,
    );
    assert.match(run.stderr, NOTHING_PRUNED, name);
    assert.equal(run.count(PRUNE_CALL), 0, name);
    assert.equal(run.count(DEADMAN), 1, name);
    assertKept(run, seed);
    assertNoLeak(run);
  }
});

// A mistyped stamp is still a well-formed key, so only the listing can catch it
// before the archive the operator meant to keep is deleted.
test("retention prune > a kept key that is not in the bucket disables the prune", (t) => {
  const seed = withSidecars([JULY_ARCHIVE, archiveDaysAgo(400)]);
  const run = runBackup(t, {
    seed,
    env: {
      BACKUP_RETENTION_DAYS: "30",
      BACKUP_RETENTION_MIN_KEEP: "1",
      BACKUP_RETENTION_KEEP_KEYS: `${JULY_ARCHIVE} mongo/railway-2026-07-28T044030Z.archive.gz`,
    },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stderr,
    /^\[backup\] ERROR: BACKUP_RETENTION_KEEP_KEYS entry 2 is not in mongo\/$/m,
  );
  assert.match(run.stderr, NOTHING_PRUNED);
  assert.equal(run.count(/^aws s3 ls mongo\/$/), 1);
  assert.equal(run.count(/^aws s3 rm /), 0);
  assert.equal(run.count(DEADMAN), 1);
  assertKept(run, seed);
});

test("retention prune > the newest BACKUP_RETENTION_MIN_KEEP archives survive when every archive is old", (t) => {
  // Newest first: 40 days old down to 49.
  const old = Array.from({ length: 10 }, (_, i) => archiveDaysAgo(40 + i));
  for (const [minKeep, floor] of [
    [undefined, 7],
    ["2", 2],
  ]) {
    const run = runBackup(t, {
      seed: withSidecars(old),
      env: {
        BACKUP_RETENTION_DAYS: "30",
        BACKUP_RETENTION_MIN_KEEP: minKeep,
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, "");
    assert.match(
      run.stdout,
      new RegExp(
        `^\\[backup\\] pruning archives older than 30 days; keeping the newest ${floor} and 0 listed key\\(s\\)$`,
        "m",
      ),
    );
    // Tonight's archive is the newest, so the floor spares floor - 1 old ones.
    const spared = old.slice(0, floor - 1);
    const gone = old.slice(floor - 1);
    const current = promotedKey(run);
    assertKept(run, withSidecars([current, ...spared]));
    assert.deepEqual(removed(run).sort(), withSidecars(gone).sort());
    for (const key of gone) {
      assert.ok(
        !run.objects.includes(key) && !run.objects.includes(`${key}.sha256`),
      );
      assert.ok(
        removed(run).indexOf(key) < removed(run).indexOf(`${key}.sha256`),
        "an archive goes before its sidecar, never the reverse",
      );
    }
    assert.match(
      run.stdout,
      new RegExp(
        `^\\[backup\\] retention prune summary: candidates=10 kept_by_list=0 kept_by_floor=${floor - 1} deleted=${gone.length} failed=0$`,
        "m",
      ),
    );
    run.calls.forEach((line, i) => {
      if (PRUNE_CALL.test(line)) {
        assert.equal(run.calls[i - 1], "timeout 120", `unbounded: ${line}`);
      }
    });
    assert.equal(run.count(DEADMAN), 1);
    assert.ok(run.first(DEADMAN) > run.last(PRUNE_CALL));
  }
});

test("retention prune > BACKUP_RETENTION_KEEP_KEYS archives and their sidecars are never deleted", (t) => {
  const young = [archiveDaysAgo(2), archiveDaysAgo(5)];
  const old = [35, 36, 37, 38, 39].map((days) => archiveDaysAgo(days));
  const keep = [JULY_ARCHIVE, old[2]];
  const run = runBackup(t, {
    seed: withSidecars([...young, ...old, JULY_ARCHIVE]),
    env: {
      BACKUP_RETENTION_DAYS: "30",
      BACKUP_RETENTION_MIN_KEEP: "1",
      // Commas, spaces, a tab, a newline and an empty trailing entry.
      BACKUP_RETENTION_KEEP_KEYS: ` ${keep[0]},\n\t${keep[1]} ,`,
    },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  assertKept(run, withSidecars([...keep, ...young, promotedKey(run)]));
  const gone = old.filter((key) => !keep.includes(key));
  assert.deepEqual(removed(run).sort(), withSidecars(gone).sort());
  assert.match(
    run.stdout,
    /^\[backup\] keeping mongo\/railway-2026-07-28T044029Z\.archive\.gz \(BACKUP_RETENTION_KEEP_KEYS\)$/m,
  );
  assert.match(
    run.stdout,
    /^\[backup\] retention prune summary: candidates=6 kept_by_list=2 kept_by_floor=0 deleted=4 failed=0$/m,
  );
  assert.equal(run.count(DEADMAN), 1);
});

test("retention prune > only <label>-<stamp>.archive.gz pairs are deleted; every other key is untouched", (t) => {
  const stamp = stampDaysAgo(60);
  // Its own stamp: on a case-insensitive disk, RAILWAY-<stamp>.archive.gz and
  // railway-<stamp>.ARCHIVE.GZ below would be one fixture file.
  const foreign = stampDaysAgo(61);
  const paired = archiveDaysAgo(40);
  const bare = archiveDaysAgo(41);
  const untouched = [
    `${paired}.meta.json`,
    `${archiveDaysAgo(42)}.sha256`, // an orphan sidecar
    `mongo/atlas-${stamp}.archive.gz`,
    `mongo/atlas-${stamp}.archive.gz.sha256`,
    // As long as "railway-", so only the literal label compare rejects them.
    ...withSidecars([
      `mongo/railwax-${foreign}.archive.gz`,
      `mongo/RAILWAY-${foreign}.archive.gz`,
    ]),
    `mongo/railway-x-${stamp}.archive.gz`,
    `mongo/xrailway-${stamp}.archive.gz`,
    `mongo/railway-${stamp}.archive`,
    `mongo/railway-${stamp}.archive.gz.bak`,
    `mongo/railway-${stamp}.ARCHIVE.GZ`,
    "mongo/railway-2026-07-28T04402Z.archive.gz",
    "mongo/railway-2026-13-01T000000Z.archive.gz",
    "mongo/notes.txt",
    `mongo/nested/railway-${stamp}.archive.gz`,
    `mongo/.incoming/railway-${stamp}.archive.gz`,
    `railway-${stamp}.archive.gz`,
  ];
  const run = runBackup(t, {
    seed: [...withSidecars([paired]), bare, ...untouched],
    env: { BACKUP_RETENTION_DAYS: "1", BACKUP_RETENTION_MIN_KEEP: "1" },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  assert.deepEqual(
    removed(run).sort(),
    [paired, `${paired}.sha256`, bare].sort(),
    "an archive without a sidecar is deleted alone",
  );
  assertKept(run, untouched);
  assert.match(
    run.stdout,
    /^\[backup\] retention prune summary: candidates=2 kept_by_list=0 kept_by_floor=0 deleted=2 failed=0$/m,
  );
});

test("retention prune > a failed delete is an error with a count, keeps the sidecar, and the dead-man still pings", (t) => {
  const old = [40, 41, 42, 43, 44].map((days) => archiveDaysAgo(days));
  const run = runBackup(t, {
    seed: withSidecars(old),
    env: {
      BACKUP_RETENTION_DAYS: "30",
      BACKUP_RETENTION_MIN_KEEP: "1",
      FAKE_AWS_FAIL_RM: `${old[1]} ${old[3]}.sha256`,
    },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stderr,
    new RegExp(
      `^\\[backup\\] ERROR: retention prune: could not delete ${escapeRe(old[1])} \\(aws exit 1, AccessDenied\\); its sidecar was kept$`,
      "m",
    ),
  );
  assert.match(
    run.stderr,
    new RegExp(
      `^\\[backup\\] ERROR: retention prune: deleted ${escapeRe(old[3])} but not its \\.sha256 sidecar \\(aws exit 1, AccessDenied\\)$`,
      "m",
    ),
  );
  assert.match(
    run.stderr,
    /^\[backup\] ERROR: retention prune summary: candidates=5 kept_by_list=0 kept_by_floor=0 deleted=3 failed=2$/m,
  );
  assert.ok(!removed(run).includes(`${old[1]}.sha256`));
  assertKept(run, [old[1], `${old[1]}.sha256`, `${old[3]}.sha256`]);
  for (const key of [old[0], old[2], old[3], old[4]]) {
    assert.ok(!run.objects.includes(key), `${key} should be pruned`);
  }
  assertNoLeak(run);
  assert.equal(run.count(DEADMAN), 1);
  assert.ok(run.first(DEADMAN) > run.last(PRUNE_CALL));
  assert.match(run.stdout, /^\[backup\] done$/m);
});

test("retention prune > a failed listing deletes nothing and the dead-man still pings", (t) => {
  // The fake prints a full page before it fails, so acting on a partial
  // listing would prune the 400-day archive under a floor of 1.
  const seed = withSidecars([archiveDaysAgo(400)]);
  const run = runBackup(t, {
    seed,
    env: {
      BACKUP_RETENTION_DAYS: "30",
      BACKUP_RETENTION_MIN_KEEP: "1",
      FAKE_AWS_FAIL_LS: "1",
    },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stderr,
    /^\[backup\] ERROR: retention prune: listing mongo\/ failed \(aws exit 1, AccessDenied\); nothing was deleted$/m,
  );
  assert.equal(run.count(/^aws s3 ls /), 1);
  assert.equal(run.count(/^aws s3 rm /), 0);
  const output = `${run.stdout}${run.stderr}`;
  assert.doesNotMatch(
    output,
    /retention prune summary:/,
    "a failed listing ends the prune without a summary",
  );
  assert.doesNotMatch(output, /pruning mongo\//);
  assertKept(run, seed);
  assertNoLeak(run);
  assert.equal(run.count(DEADMAN), 1);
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
