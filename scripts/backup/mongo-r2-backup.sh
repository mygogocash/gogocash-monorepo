#!/usr/bin/env bash
# Offsite disaster-recovery backup: MongoDB -> Cloudflare R2.
#
# Railway is the only dump producer. Keep the retired workflow's safety
# invariants here without reviving a hosted-CI Mongo connection.
#
# Volume snapshots protect against volume loss. THIS protects against losing the
# whole project or region — a different failure, and the only one with no other
# cover.
#
# Required env (set in the Railway dashboard, never in this repo):
#   MONGO_BACKUP_URI                 URI for a DEDICATED backup user
#                                    (built-in role: backup). NEVER the root
#                                    user when you can avoid it. For Railway
#                                    Mongo rs0, the script appends
#                                    authSource=admin&replicaSet=rs0 when absent.
#   MONGO_BACKUP_R2_ACCOUNT_ID       Cloudflare account id (R2 endpoint subdomain).
#   MONGO_BACKUP_R2_ACCESS_KEY_ID    R2 access key scoped to the PRIVATE backup bucket.
#   MONGO_BACKUP_R2_SECRET_ACCESS_KEY  R2 secret for that key.
#   MONGO_BACKUP_R2_BUCKET           Private bucket, e.g. gogocash-mongo-backups.
#                                    NEVER the public media R2_* names.
# Optional:
#   BACKUP_DEADMAN_URL    Dead-man monitor ping URL. Hit on SUCCESS ONLY, so a
#                         silent failure trips the alarm.
#   BACKUP_RETENTION_DAYS Prune archives older than N days after a good upload.
#   BACKUP_LABEL          Prefix for the object key. Default: railway.
#   BACKUP_RETRY_BASE_SECONDS  Backoff unit between the 4 dump attempts: waits
#                         are 1x, 4x and 9x this. Default 15 (15/60/135 s).
#   BACKUP_SIDECAR        1 writes <key>.meta.json with oplog optimes around the
#                         dump (best effort; section 5). Off otherwise.
set -euo pipefail

# Routine progress goes to stdout and problems to stderr, so the log viewer can
# tell a normal night from a failing one (stderr reads as error-level). Never
# pass the URI or any other secret value to these.
log() { printf '[backup] %s\n' "$1"; }
warn() { printf '[backup] WARN: %s\n' "$1" >&2; }
die() { printf '[backup] ERROR: %s\n' "$1" >&2; exit 1; }
# Railway template MONGO_URL has no replicaSet query. keyFile rs0 needs it.
# Append only when absent so an explicit URI (Atlas, custom user) is untouched.
#
# The '/' matters. A connection string with a query but NO path is invalid, and
# mongodump rejects it outright:
#   error parsing uri: must have a / before the query ?
# Railway's MONGO_URL is `mongodb://user:pass@host:27017` with no trailing slash,
# so appending `?authSource=...` straight onto it produced an unusable URI and
# every cron run crashed (production, 2026-07-28).
normalize_mongo_uri() {
  local uri="$1"
  if [[ "$uri" == *replicaSet=* ]]; then
    printf '%s' "$uri"
    return 0
  fi
  local params='authSource=admin&replicaSet=rs0'
  if [[ "$uri" == *\?* ]]; then
    printf '%s&%s' "$uri" "$params"
    return 0
  fi
  # Does anything follow the host section? `${uri#*://}` strips the scheme, so a
  # remaining '/' means a path (possibly empty, e.g. `host:27017/`) is present.
  local after_scheme="${uri#*://}"
  if [[ "$after_scheme" == */* ]]; then
    printf '%s?%s' "$uri" "$params"
  else
    printf '%s/?%s' "$uri" "$params"
  fi
}

# Fixture-driven self-check. Runs before the env guard and touches no secret —
# the cases below are literals — so CI can exercise the real function instead of
# grepping the source for a substring, which is how the bug above shipped green.
if [ "${1:-}" = '--selftest' ]; then
  selftest_fail=0
  check() {
    local got; got="$(normalize_mongo_uri "$2")"
    if [ "$got" = "$3" ]; then
      printf 'ok   %s\n' "$1"
    else
      printf 'FAIL %s\n  in:  %s\n  got: %s\n  want:%s\n' "$1" "$2" "$got" "$3"
      selftest_fail=1
    fi
  }
  # Fixtures carry NO userinfo on purpose: the credential-shaped `user:pass@`
  # form trips the gitleaks pre-commit hook, and userinfo is irrelevant to the
  # path/query logic under test (`${uri#*://}` skips it either way).
  check 'no path (Railway MONGO_URL)' \
    'mongodb://mongo.railway.internal:27017' \
    'mongodb://mongo.railway.internal:27017/?authSource=admin&replicaSet=rs0'
  check 'bare host, trailing slash' \
    'mongodb://mongo.railway.internal:27017/' \
    'mongodb://mongo.railway.internal:27017/?authSource=admin&replicaSet=rs0'
  check 'explicit database path' \
    'mongodb://mongo.railway.internal:27017/gogocash' \
    'mongodb://mongo.railway.internal:27017/gogocash?authSource=admin&replicaSet=rs0'
  check 'existing query string' \
    'mongodb://mongo.railway.internal:27017/db?tls=true' \
    'mongodb://mongo.railway.internal:27017/db?tls=true&authSource=admin&replicaSet=rs0'
  check 'srv host, no path' \
    'mongodb+srv://cluster.example.net' \
    'mongodb+srv://cluster.example.net/?authSource=admin&replicaSet=rs0'
  check 'already has replicaSet — untouched' \
    'mongodb://mongo.railway.internal:27017/?replicaSet=other' \
    'mongodb://mongo.railway.internal:27017/?replicaSet=other'
  exit "$selftest_fail"
fi

# --- 1. Guard -----------------------------------------------------------------
missing=0
for v in \
  MONGO_BACKUP_URI \
  MONGO_BACKUP_R2_ACCOUNT_ID \
  MONGO_BACKUP_R2_ACCESS_KEY_ID \
  MONGO_BACKUP_R2_SECRET_ACCESS_KEY \
  MONGO_BACKUP_R2_BUCKET
do
  if [ -z "${!v:-}" ]; then
    printf '[backup] ERROR: missing required env: %s\n' "$v" >&2
    missing=1
  fi
done
[ "$missing" -eq 0 ] || die 'refusing to run with missing configuration'

# Whole-attempt retry budget. The CLI already retries single requests
# (AWS_MAX_ATTEMPTS below); this covers a failure that sinks the whole upload,
# such as R2 answering InvalidPart on CompleteMultipartUpload after a finished
# dump (production, 2026-09-27).
dump_attempts=4
retry_base="${BACKUP_RETRY_BASE_SECONDS:-15}"
case "$retry_base" in
  ''|*[!0-9]*|0?*) die 'BACKUP_RETRY_BASE_SECONDS must be a whole number of seconds' ;;
esac
[ "$retry_base" -le 600 ] || die 'BACKUP_RETRY_BASE_SECONDS must be at most 600'
sidecar_on=0
if [ "${BACKUP_SIDECAR:-}" = 1 ]; then
  sidecar_on=1
fi

# Never log the URI itself — it carries the backup credential.
uri_before="$MONGO_BACKUP_URI"
MONGO_BACKUP_URI="$(normalize_mongo_uri "$MONGO_BACKUP_URI")"
if [ "$MONGO_BACKUP_URI" != "$uri_before" ]; then
  log 'appended authSource=admin&replicaSet=rs0 (absent on MONGO_BACKUP_URI)'
fi

export AWS_ACCESS_KEY_ID="$MONGO_BACKUP_R2_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$MONGO_BACKUP_R2_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION=auto   # R2 ignores region; the aws cli demands one
# aws-cli v2.23.0+ sends CRC integrity checksums on every upload by default;
# Cloudflare R2 rejects them (501 Not Implemented). The Dockerfile pins the CLI
# below that version, which is what actually fixes the high-level `aws s3 cp`
# streaming upload. These only relax the low-level s3api calls (head/copy/delete/
# list), and cost nothing on the pinned CLI — defense-in-depth if the pin ever
# moves. See aws/aws-cli#9214.
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required
export AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
# R2 UploadPart can stall past aws-cli's 60s default read timeout.
# Production 2026-08-27: mongodump finished, then
#   upload failed: Read timeout on endpoint URL ... partNumber=3
export AWS_MAX_ATTEMPTS="${AWS_MAX_ATTEMPTS:-8}"
export AWS_RETRY_MODE="${AWS_RETRY_MODE:-standard}"
aws_r2() {
  aws --cli-read-timeout 0 --cli-connect-timeout 60 "$@"
}

label="${BACKUP_LABEL:-railway}"
stamp="$(date -u +%Y-%m-%dT%H%M%SZ)"
tmp_key="mongo/.incoming/${label}-${stamp}.archive.gz"
final_key="mongo/${label}-${stamp}.archive.gz"
tmp_checksum_key="${tmp_key}.sha256"
final_checksum_key="${final_key}.sha256"
endpoint="https://${MONGO_BACKUP_R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
bucket="$MONGO_BACKUP_R2_BUCKET"
# An explicit template: macOS mktemp -d ignores TMPDIR without one.
checksum_dir="$(mktemp -d "${TMPDIR:-/tmp}/mongo-r2-backup.XXXXXX")"
checksum_fifo="${checksum_dir}/archive.fifo"
checksum_file="${checksum_dir}/archive.sha256"
dump_log="${checksum_dir}/mongodump.log"
meta_file="${checksum_dir}/archive.meta.json"
checksum_pid=''

cleanup_checksum() {
  cleanup_exit=$?
  trap - EXIT INT TERM
  if [ -n "$checksum_pid" ]; then
    kill "$checksum_pid" >/dev/null 2>&1 || true
    wait "$checksum_pid" >/dev/null 2>&1 || true
  fi
  rm -f "$checksum_fifo" "$checksum_file" "$dump_log" "$meta_file"
  rmdir "$checksum_dir" 2>/dev/null || true
  exit "$cleanup_exit"
}
trap cleanup_checksum EXIT INT TERM
mkfifo "$checksum_fifo"

# --- 2. Dump -> gzip -> R2 quarantine prefix ----------------------------------
# Stream to mongo/.incoming/ first. If mongodump dies mid-stream, aws still
# finalizes a PARTIAL object on EOF — but under .incoming/, which restore
# selection (aws s3 ls mongo/*.archive.gz) never picks. Only a size-verified
# dump is promoted to final_key below.
# Nothing hits local disk, so no PII sits in a container layer. That also means a
# failed upload cannot be re-sent: the retry below re-runs this whole stream into
# the same .incoming/ key, overwriting any partial. The key keeps the first
# attempt's stamp, so it never postdates the data inside it.
stage_error=''
pre_optime=null
post_optime=null
post_ts=null

# Newest oplog entry, read with mongoexport from the same pinned tools tarball as
# mongodump. Sets optime_json to {"ts":{"t":..,"i":..},"t":..} and optime_ts to
# {"t":..,"i":..}, or both to null. Best effort: a failure, a hang (60 s cap
# where timeout exists) or any unexpected output becomes null plus a warning,
# and mongoexport's own output is never echoed.
optime_re='^[{]"ts":[{]"[$]timestamp":[{]"t":(0|[1-9][0-9]*),"i":(0|[1-9][0-9]*)[}][}],"t":(-?(0|[1-9][0-9]*)|[{]"[$]numberLong":"(-?(0|[1-9][0-9]*))"[}])[}]$'
read_optime() {
  local out='' status=0 term
  local -a cmd=(mongoexport --uri="$MONGO_BACKUP_URI" --db=local --collection=oplog.rs
    --fields=ts,t --sort='{"$natural":-1}' --limit=1 --quiet)
  optime_json=null
  optime_ts=null
  if command -v timeout >/dev/null 2>&1; then
    cmd=(timeout 60 "${cmd[@]}")
  fi
  out="$("${cmd[@]}" 2>/dev/null)" || status=$?
  if [ "$status" -ne 0 ]; then
    warn "sidecar: $1 optime unavailable (mongoexport exit ${status})"
    return 0
  fi
  if ! [[ $out =~ $optime_re ]]; then
    warn "sidecar: $1 optime unavailable (unexpected mongoexport output)"
    return 0
  fi
  term="${BASH_REMATCH[5]:-${BASH_REMATCH[3]}}"
  optime_ts="{\"t\":${BASH_REMATCH[1]},\"i\":${BASH_REMATCH[2]}}"
  optime_json="{\"ts\":${optime_ts},\"t\":${term}}"
}

stream_archive() {
  local dump_status=0 tee_status=0 upload_status=0
  if [ "$sidecar_on" = 1 ]; then
    read_optime pre-dump
    pre_optime="$optime_json"
  fi
  log "dumping to s3://${bucket}/${tmp_key}"
  sha256sum < "$checksum_fifo" > "$checksum_file" &
  checksum_pid=$!
  # mongodump reports progress on stderr (namespaces and counts, no values).
  # Hold it in the private temp dir and replay it at the level its outcome
  # deserves.
  mongodump --uri="$MONGO_BACKUP_URI" --gzip --archive --oplog 2>"$dump_log" \
    | tee "$checksum_fifo" \
    | aws_r2 s3 cp - "s3://${bucket}/${tmp_key}" --endpoint-url "$endpoint" --no-progress \
    || read -r dump_status tee_status upload_status <<< "${PIPESTATUS[*]}"
  if [ "$dump_status" -eq 0 ]; then
    sed 's/^/[mongodump] /' "$dump_log"
  else
    tail -n 40 "$dump_log" | sed 's/^/[mongodump] /' >&2
  fi
  if [ "$dump_status" -ne 0 ] || [ "$tee_status" -ne 0 ] || [ "$upload_status" -ne 0 ]; then
    kill "$checksum_pid" >/dev/null 2>&1 || true
    wait "$checksum_pid" >/dev/null 2>&1 || true
    checksum_pid=''
    stage_error="mongodump exit ${dump_status}, upload exit ${upload_status}"
    return 1
  fi
  if [ "$sidecar_on" = 1 ]; then
    read_optime post-dump
    post_optime="$optime_json"
    post_ts="$optime_ts"
  fi
  if ! wait "$checksum_pid"; then
    checksum_pid=''
    stage_error='streamed archive checksum failed'
    return 1
  fi
  checksum_pid=''
  archive_sha="$(awk '{print $1}' "$checksum_file")"
  if ! printf '%s' "$archive_sha" | grep -Eq '^[0-9a-f]{64}$'; then
    stage_error='streamed archive checksum is malformed'
    return 1
  fi
  if ! printf '%s\n' "$archive_sha" > "$checksum_file" \
    || ! aws_r2 s3 cp "$checksum_file" "s3://${bucket}/${tmp_checksum_key}" \
      --endpoint-url "$endpoint" --no-progress; then
    stage_error='checksum upload failed'
    return 1
  fi
}

# --- 3. Verify staged object --------------------------------------------------
# An upload that "succeeded" with a truncated body is the failure mode that
# matters — it looks green and restores nothing.
verify_staged() {
  if ! size="$(aws_r2 s3api head-object \
    --bucket "$bucket" --key "$tmp_key" \
    --endpoint-url "$endpoint" \
    --query 'ContentLength' --output text)"; then
    stage_error='staged archive head-object failed'
    return 1
  fi
  log "uploaded ${size} bytes"
  if [ -z "$size" ] || [ "$size" = "None" ] || [ "$size" -lt 1024 ]; then
    stage_error="staged backup missing or suspiciously small (${size} bytes)"
    return 1
  fi
}

# Bounded retry: at most dump_attempts full dumps, with quadratic backoff. Only a
# verified attempt reaches promotion, and nothing below this loop runs, the
# dead-man included, unless one did.
attempt=1
until stream_archive && verify_staged; do
  if [ "$attempt" -ge "$dump_attempts" ]; then
    warn "attempt ${attempt}/${dump_attempts} failed (${stage_error})"
    die "dump and upload failed after ${dump_attempts} attempts; nothing was promoted"
  fi
  delay=$(( retry_base * attempt * attempt ))
  warn "attempt ${attempt}/${dump_attempts} failed (${stage_error}); re-dumping in ${delay}s"
  sleep "$delay"
  attempt=$(( attempt + 1 ))
done

# --- 4. Promote checksum first, then archive ----------------------------------
# Do not use high-level `aws s3 mv` here. Even with `--copy-props none`, aws-cli
# v2 emits `x-amz-tagging-directive: REPLACE`; R2 rejects that CopyObject header
# as NotImplemented. Low-level copy-object sends only the source/key contract
# needed by R2. Delete quarantine sources only after both final objects exist.
promote_object() {
  local source_key="$1"
  local destination_key="$2"
  aws_r2 s3api copy-object \
    --bucket "$bucket" \
    --copy-source "${bucket}/${source_key}" \
    --key "$destination_key" \
    --endpoint-url "$endpoint" \
    --output json >/dev/null
}

promote_object "$tmp_checksum_key" "$final_checksum_key"
promote_object "$tmp_key" "$final_key"

final_size="$(aws_r2 s3api head-object \
  --bucket "$bucket" --key "$final_key" \
  --endpoint-url "$endpoint" \
  --query 'ContentLength' --output text)"
if [ "$final_size" != "$size" ]; then
  die "promoted archive size mismatch (staged=${size}, final=${final_size})"
fi

aws_r2 s3api delete-object \
  --bucket "$bucket" --key "$tmp_checksum_key" \
  --endpoint-url "$endpoint" >/dev/null
aws_r2 s3api delete-object \
  --bucket "$bucket" --key "$tmp_key" \
  --endpoint-url "$endpoint" >/dev/null
log "promoted ${final_key} with SHA-256 sidecar"

# --- 5. Oplog sidecar (BACKUP_SIDECAR=1, best effort) -------------------------
# Value-free metadata for the migration's snapshot point (plan §6.1).
# pre_dump_optime is read just before the promoted attempt's mongodump starts and
# post_dump_optime just after it ends, so the archive's own oplog window lies
# between them. oplog_last_ts is post_dump_optime.ts: an upper bound on the
# archive's last oplog ts, for which reading the archive itself is authoritative.
# Restore selection never picks *.meta.json, and nothing here fails the backup.
write_sidecar() {
  case "$final_key" in
    *[!A-Za-z0-9._/-]*)
      warn 'sidecar: archive key is not JSON-safe; skipped'
      return 0
      ;;
  esac
  printf '{"v":1,"archive_key":"%s","pre_dump_optime":%s,"post_dump_optime":%s,"oplog_last_ts":%s,"generated_at":"%s"}\n' \
    "$final_key" "$pre_optime" "$post_optime" "$post_ts" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$meta_file" || return 1
  # Unlike the archive upload (aws_r2: read timeout 0), this small PUT runs
  # after promotion and before the dead-man, so it must never wait forever.
  local cmd=(aws --cli-read-timeout 60 --cli-connect-timeout 30 \
    s3 cp "$meta_file" "s3://${bucket}/${final_key}.meta.json" \
    --endpoint-url "$endpoint" --no-progress)
  if command -v timeout >/dev/null 2>&1; then
    cmd=(timeout 120 "${cmd[@]}")
  fi
  "${cmd[@]}" || return 1
  log "sidecar written ${final_key}.meta.json"
}
if [ "$sidecar_on" = 1 ] && ! write_sidecar; then
  warn 'sidecar upload failed; the archive is unaffected'
fi

# --- 6. Sweep abandoned partials ----------------------------------------------
# Partials from FAILED past runs linger under .incoming/. Single cron, so
# clearing them after a successful promote is safe. Age filter keeps a concurrent
# sibling run's in-flight object if schedules ever overlap.
cutoff_incoming="$(date -u -d '-1 day' +%s)"
aws_r2 s3api list-objects-v2 \
  --bucket "$bucket" \
  --prefix 'mongo/.incoming/' \
  --endpoint-url "$endpoint" \
  --query 'Contents[].[Key,LastModified]' \
  --output text 2>/dev/null \
  | while read -r key_path last_mod; do
      [ -n "${key_path:-}" ] || continue
      [ "$key_path" = "None" ] && continue
      ts="$(date -u -d "$last_mod" +%s 2>/dev/null || echo 0)"
      if [ "$ts" -gt 0 ] && [ "$ts" -lt "$cutoff_incoming" ]; then
        log "sweeping stale incoming ${key_path}"
        aws_r2 s3 rm "s3://${bucket}/${key_path}" --endpoint-url "$endpoint"
      fi
    done || true

# --- 7. Prune old final archives (opt-in) -------------------------------------
if [ -n "${BACKUP_RETENTION_DAYS:-}" ]; then
  cutoff="$(date -u -d "-${BACKUP_RETENTION_DAYS} days" +%s)"
  log "pruning archives older than ${BACKUP_RETENTION_DAYS} days"
  aws_r2 s3 ls "s3://${bucket}/mongo/" --endpoint-url "$endpoint" \
    | while read -r d t _ name; do
        # Skip PRE directory markers (e.g. .incoming/) and empty names.
        case "${name:-}" in
          ''|*/|.*) continue ;;
        esac
        case "$d" in
          PRE) continue ;;
        esac
        ts="$(date -u -d "$d $t" +%s 2>/dev/null || echo 0)"
        if [ "$ts" -gt 0 ] && [ "$ts" -lt "$cutoff" ]; then
          log "pruning $name"
          aws_r2 s3 rm "s3://${bucket}/mongo/${name}" --endpoint-url "$endpoint"
        fi
      done
else
  log 'BACKUP_RETENTION_DAYS unset — keeping all archives'
fi

# --- 8. Dead-man's switch, success only ---------------------------------------
# Pinged ONLY on success. If this job dies, stops being scheduled, or silently
# stops running, the ping stops and the monitor alerts. A backup nobody is
# watching is a backup nobody knows is broken.
if [ -n "${BACKUP_DEADMAN_URL:-}" ]; then
  curl -fsS --max-time 20 "$BACKUP_DEADMAN_URL" >/dev/null && log 'deadman pinged'
else
  log 'BACKUP_DEADMAN_URL unset — no dead-man switch. Strongly recommended.'
fi

log 'done'
