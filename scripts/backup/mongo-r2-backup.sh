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
#   BACKUP_RETENTION_DAYS Prune final archives, with their .sha256 sidecars,
#                         whose key stamp is older than N days (1-9999), after
#                         a good upload. Unset: nothing is listed or deleted.
#                         Keep it UNSET until G0-a (#3038) has fingerprinted the
#                         historical archives and decision 5 has settled the
#                         2026-07-28 archive. Section 7 lists every guard.
#   BACKUP_RETENTION_MIN_KEEP  The newest N final archives (1-9999) are never
#                         pruned, whatever their age. Default 7.
#   BACKUP_RETENTION_KEEP_KEYS  Exact final archive keys
#                         (mongo/<label>-<stamp>.archive.gz), separated by
#                         commas or whitespace. Neither a listed archive nor its
#                         sidecar is ever pruned. An invalid entry, or one not
#                         in the bucket, disables the prune.
#   BACKUP_LABEL          Prefix for the object key. Default: railway.
#   BACKUP_RETRY_BASE_SECONDS  Backoff unit between the 4 dump attempts: waits
#                         are 1x, 4x and 9x this. Default 15 (15/60/135 s).
#   BACKUP_SIDECAR        1 writes <key>.meta.json with oplog optimes around the
#                         dump (best effort; section 5). Off otherwise.
set +x
set -euo pipefail
umask 077

# Routine progress goes to stdout and problems to stderr, so the log viewer can
# tell a normal night from a failing one (stderr reads as error-level). Never
# pass the URI or any other secret value to these.
log() { printf '[backup] %s\n' "$1"; }
warn() { printf '[backup] WARN: %s\n' "$1" >&2; }
err() { printf '[backup] ERROR: %s\n' "$1" >&2; }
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
# Keep retry material in this shell only, including when an inherited variable
# of the same name was exported. Non-Mongo children never need the URI.
mongo_config_uri="$MONGO_BACKUP_URI"
export -n mongo_config_uri
unset MONGO_BACKUP_URI uri_before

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
  local cmd=(aws --cli-read-timeout 0 --cli-connect-timeout 60)
  # The background stream must be the actual child, so cleanup can stop it.
  if [ "${1:-}" = --exec-stream ]; then
    shift
    exec "${cmd[@]}" "$@" 2>/dev/null
  fi
  "${cmd[@]}" "$@" 2>/dev/null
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
checksum_dir="$(mktemp -d "${TMPDIR:-/tmp}/mongo-r2-backup.XXXXXX" 2>/dev/null)" \
  || die 'could not create private temporary directory'
checksum_fifo="${checksum_dir}/archive.fifo"
dump_fifo="${checksum_dir}/dump.fifo"
upload_fifo="${checksum_dir}/upload.fifo"
checksum_file="${checksum_dir}/archive.sha256"
mongo_config="${checksum_dir}/mongo-tools.json"
optime_file="${checksum_dir}/optime.json"
meta_file="${checksum_dir}/archive.meta.json"
prune_err="${checksum_dir}/prune.err"
checksum_pid=''
dump_pid=''
tee_pid=''
upload_pid=''
optime_pid=''

cleanup_checksum() {
  cleanup_exit=$?
  trap - EXIT HUP INT TERM
  # GNU timeout may own a process group containing mongoexport. Without it,
  # the directly tracked tool is stopped by the PID loop below.
  if [ -n "$optime_pid" ]; then
    kill -KILL -- "-$optime_pid" >/dev/null 2>&1 || true
  fi
  for pid in "$optime_pid" "$dump_pid" "$tee_pid" "$upload_pid" "$checksum_pid"; do
    [ -n "$pid" ] || continue
    kill -KILL "$pid" >/dev/null 2>&1 || true
    wait "$pid" >/dev/null 2>&1 || true
  done
  rm -f "$mongo_config" "$optime_file" "$checksum_fifo" "$dump_fifo" "$upload_fifo" "$checksum_file" "$meta_file" "$prune_err"
  rmdir "$checksum_dir" 2>/dev/null || true
  exit "$cleanup_exit"
}
trap cleanup_checksum EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# MongoDB Tools 100.17 accepts JSON through its YAML --config parser. Escape
# the scalar without an external serializer or any credential-bearing argv.
# Register cleanup first; noclobber and umask create the file exclusively 0600.
write_mongo_config() {
  local value="$mongo_config_uri" byte escaped code
  value=${value//\\/\\\\}
  value=${value//\"/\\\"}
  for ((code=1; code<32; code++)); do
    printf -v byte '%b' "\\$(printf '%03o' "$code")"
    printf -v escaped '\\u%04x' "$code"
    value=${value//"$byte"/"$escaped"}
  done
  value=${value//$'\177'/\\u007f}
  # YAML rejects literal C1 controls; these code points are UTF-8 C2 80..9F.
  for ((code=128; code<160; code++)); do
    printf -v byte '%b' "\\302\\$(printf '%03o' "$code")"
    printf -v escaped '\\u%04x' "$code"
    value=${value//"$byte"/"$escaped"}
  done
  # YAML also treats these Unicode characters as line separators.
  value=${value//$'\342\200\250'/\\u2028}
  value=${value//$'\342\200\251'/\\u2029}
  printf '{"uri":"%s"}\n' "$value"
}
prepare_mongo_config() {
  (set -o noclobber; write_mongo_config > "$mongo_config") 2>/dev/null \
    || die 'could not prepare private Mongo configuration'
}
remove_mongo_config() {
  rm -f "$mongo_config" 2>/dev/null || die 'could not remove private Mongo configuration'
}
mkfifo "$checksum_fifo" "$dump_fifo" "$upload_fifo" 2>/dev/null \
  || die 'could not prepare private streaming files'

# --- 2. Dump -> gzip -> R2 quarantine prefix ----------------------------------
# Stream to mongo/.incoming/ first. If mongodump dies mid-stream, aws still
# finalizes a PARTIAL object on EOF — but under .incoming/, which restore
# selection (aws s3 ls mongo/*.archive.gz) never picks. Only a size-verified
# dump is promoted to final_key below.
# Archive bytes never hit local disk. That also means a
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
#
# JSON --fields always includes _id, so a live line is
# { "_id": ..., "ts": { "$timestamp": ... }, "t": ... }. Matching the whole
# document as {ts,t} only would warn-and-null every production sidecar.
# The prefix requires a root-level "ts": after '{' or ',', so a nested
# _id.{ts,t} cannot steal bash's leftmost =~ match (ERE has no (?:)).
# BASH_REMATCH: 1=prefix, 2=ts.t, 3=ts.i, 4=t-or-numberLong, 6=numberLong.
optime_re='(^[{]|,)"ts":[{]"[$]timestamp":[{]"t":(0|[1-9][0-9]*),"i":(0|[1-9][0-9]*)[}][}],"t":(-?(0|[1-9][0-9]*)|[{]"[$]numberLong":"(-?(0|[1-9][0-9]*))"[}])'
read_optime() {
  local out='' status=0 term
  local -a cmd=(mongoexport --config="$mongo_config" --db=local --collection=oplog.rs
    --fields=ts,t --sort='{"$natural":-1}' --limit=1 --quiet)
  optime_json=null
  optime_ts=null
  if command -v timeout >/dev/null 2>&1; then
    cmd=(timeout 60 "${cmd[@]}")
  fi
  prepare_mongo_config
  "${cmd[@]}" >"$optime_file" 2>/dev/null &
  optime_pid=$!
  wait "$optime_pid" || status=$?
  optime_pid=''
  remove_mongo_config
  if [ "$status" -ne 0 ]; then
    warn "sidecar: $1 optime unavailable (mongoexport exit ${status})"
    return 0
  fi
  out="$(< "$optime_file")"
  if ! [[ "$out" =~ $optime_re ]]; then
    warn "sidecar: $1 optime unavailable (unexpected mongoexport output)"
    return 0
  fi
  term="${BASH_REMATCH[6]:-${BASH_REMATCH[4]}}"
  optime_ts="{\"t\":${BASH_REMATCH[2]},\"i\":${BASH_REMATCH[3]}}"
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
  # FIFO streaming retains the same bytes and backpressure as the pipeline.
  # Waiting on tracked background children lets signal traps run immediately.
  # Tool diagnostics are untrusted even on success; never replay them.
  prepare_mongo_config
  mongodump --config="$mongo_config" --gzip --archive --oplog >"$dump_fifo" 2>/dev/null &
  dump_pid=$!
  tee "$checksum_fifo" <"$dump_fifo" >"$upload_fifo" 2>/dev/null &
  tee_pid=$!
  aws_r2 --exec-stream s3 cp - "s3://${bucket}/${tmp_key}" --endpoint-url "$endpoint" --no-progress \
    <"$upload_fifo" >/dev/null &
  upload_pid=$!
  wait "$dump_pid" || dump_status=$?
  dump_pid=''
  # AWS may subsequently block in a foreground PUT/head/copy. Once the Mongo
  # child is reaped, leave no credential file for those phases to retain.
  remove_mongo_config
  wait "$tee_pid" || tee_status=$?
  tee_pid=''
  wait "$upload_pid" || upload_status=$?
  upload_pid=''
  if [ "$dump_status" -ne 0 ] || [ "$tee_status" -ne 0 ] || [ "$upload_status" -ne 0 ]; then
    kill "$checksum_pid" >/dev/null 2>&1 || true
    wait "$checksum_pid" >/dev/null 2>&1 || true
    checksum_pid=''
    stage_error="mongodump exit ${dump_status}, upload exit ${upload_status}"
    return 1
  fi
  log 'mongodump completed'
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
      --endpoint-url "$endpoint" --no-progress >/dev/null; then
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
  if ! [[ $size =~ ^[0-9]{1,18}$ ]] || [ "$size" -lt 1024 ]; then
    stage_error='staged backup missing or suspiciously small'
    return 1
  fi
  log "uploaded ${size} bytes"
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

promote_object "$tmp_checksum_key" "$final_checksum_key" || die 'checksum promotion failed'
promote_object "$tmp_key" "$final_key" || die 'archive promotion failed'

final_size="$(aws_r2 s3api head-object \
  --bucket "$bucket" --key "$final_key" \
  --endpoint-url "$endpoint" \
  --query 'ContentLength' --output text)" || die 'promoted archive size check failed'
if [ "$final_size" != "$size" ]; then
  die 'promoted archive size mismatch'
fi

aws_r2 s3api delete-object \
  --bucket "$bucket" --key "$tmp_checksum_key" \
  --endpoint-url "$endpoint" >/dev/null || die 'staged checksum cleanup failed'
aws_r2 s3api delete-object \
  --bucket "$bucket" --key "$tmp_key" \
  --endpoint-url "$endpoint" >/dev/null || die 'staged archive cleanup failed'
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
  "${cmd[@]}" >/dev/null 2>/dev/null || return 1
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
        aws_r2 s3 rm "s3://${bucket}/${key_path}" --endpoint-url "$endpoint" >/dev/null
      fi
    done || true

# --- 7. Prune old final archives (opt-in, fail-safe) --------------------------
# Inert while BACKUP_RETENTION_DAYS is unset: one log line, no listing, no
# deletion. Once it is set, the prune deletes only final archives that section 4
# promotes (top-level mongo/<label>-<stamp>.archive.gz, this run's label), each
# with its .sha256 sidecar, and never:
#   - an archive whose key stamp is not older than the cutoff;
#   - one of the newest BACKUP_RETENTION_MIN_KEEP final archives (default 7),
#     so a stalled schedule or a short window can never prune everything;
#   - an archive named in BACKUP_RETENTION_KEEP_KEYS, or its sidecar;
#   - any other key under mongo/ (other labels, .meta.json, orphan sidecars).
# Invalid configuration, or a kept key absent from the listing, deletes nothing.
# No prune problem fails the run or skips the dead-man below: each is logged at
# error level without echoing configured values or the CLI's own messages, and
# a completed pass ends with one summary line.

# Explicit digit lists rather than [0-9], so no locale can widen what reaches
# the shell arithmetic below.
retention_count_re='^[123456789][0123456789]{0,3}$'
stamp_re='^([0123456789]{4})-([0123456789]{2})-([0123456789]{2})T([0123456789]{2})([0123456789]{2})([0123456789]{2})Z$'
aws_code_re='^[A-Za-z0-9]{1,64}$'
nl='
'

# Seconds since the epoch for a key stamp (YYYY-MM-DDTHHMMSSZ, UTC), computed
# with shell arithmetic (days from civil) so the prune needs neither GNU date -d
# nor the listing's local-time LastModified. Fails on an out-of-range field.
stamp_epoch() {
  [[ $1 =~ $stamp_re ]] || return 1
  local y=$((10#${BASH_REMATCH[1]})) m=$((10#${BASH_REMATCH[2]}))
  local d=$((10#${BASH_REMATCH[3]})) hh=$((10#${BASH_REMATCH[4]}))
  local mi=$((10#${BASH_REMATCH[5]})) ss=$((10#${BASH_REMATCH[6]}))
  if [ "$m" -lt 1 ] || [ "$m" -gt 12 ] || [ "$d" -lt 1 ] || [ "$d" -gt 31 ] \
    || [ "$hh" -gt 23 ] || [ "$mi" -gt 59 ] || [ "$ss" -gt 59 ]; then
    return 1
  fi
  local yy=$(( m <= 2 ? y - 1 : y ))
  local era=$(( (yy >= 0 ? yy : yy - 399) / 400 ))
  local yoe=$(( yy - era * 400 ))
  local doy=$(( (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1 ))
  local doe=$(( yoe * 365 + yoe / 4 - yoe / 100 + doy ))
  printf '%s\n' "$(( (era * 146097 + doe - 719468) * 86400 + hh * 3600 + mi * 60 + ss ))"
}

# Succeeds when $1, a key relative to mongo/, is exactly <label>-<stamp>
# .archive.gz, and sets archive_epoch to its stamp. The label is compared as a
# literal string, never as a pattern.
final_archive_epoch() {
  local prefix="${label}-" rest
  [ "${1:0:${#prefix}}" = "$prefix" ] || return 1
  rest="${1:${#prefix}}"
  [ "${rest%.archive.gz}" != "$rest" ] || return 1
  archive_epoch="$(stamp_epoch "${rest%.archive.gz}")"
}

# Succeeds when $1 is a whole line of the newline-separated list $2.
in_list() {
  case "${nl}$2${nl}" in
    *"${nl}$1${nl}"*) return 0 ;;
  esac
  return 1
}

# The prune runs after promotion and before the dead-man, so unlike aws_r2
# (read timeout 0, for the streamed upload) its calls must never wait forever.
aws_bounded() {
  local cmd=(aws --cli-read-timeout 60 --cli-connect-timeout 30 "$@")
  if command -v timeout >/dev/null 2>&1; then
    cmd=(timeout 120 "${cmd[@]}")
  fi
  "${cmd[@]}" </dev/null
}

# The AWS error code (for example AccessDenied) of the last failed prune call,
# or 'unknown'. Only the code is logged: the CLI's full message can carry the
# endpoint and other values.
aws_error_code() {
  local code=''
  code="$(awk 'match($0, /An error occurred \([A-Za-z0-9]+\)/) { print substr($0, RSTART + 19, RLENGTH - 20); exit }' "$prune_err" 2>/dev/null)" || code=''
  if ! [[ $code =~ $aws_code_re ]]; then
    code=unknown
  fi
  printf '%s' "$code"
}

prune_archives() {
  local days="$BACKUP_RETENTION_DAYS" min_keep="${BACKUP_RETENTION_MIN_KEEP:-7}"
  local keep_raw="${BACKUP_RETENTION_KEEP_KEYS:-}" keep_names='' entry index=0
  local valid=1 listing='' status=0 d _t _size name all_names='' archives=''
  local now='' cutoff rank=0 candidates=0 kept_list=0 kept_floor=0 deleted=0
  local failed=0 summary

  if ! [[ $days =~ $retention_count_re ]]; then
    err 'BACKUP_RETENTION_DAYS must be a whole number of days from 1 to 9999'
    valid=0
  fi
  if ! [[ $min_keep =~ $retention_count_re ]]; then
    err 'BACKUP_RETENTION_MIN_KEEP must be a whole number from 1 to 9999'
    valid=0
  fi
  # Commas and any whitespace separate entries. Globbing is off so an entry
  # such as mongo/* stays a literal string, which then fails validation.
  set -f
  for entry in ${keep_raw//,/ }; do
    index=$((index + 1))
    if [ "${entry:0:6}" = 'mongo/' ] && final_archive_epoch "${entry:6}"; then
      keep_names="${keep_names}${entry:6}${nl}"
    else
      err "BACKUP_RETENTION_KEEP_KEYS entry ${index} is not an exact final archive key"
      valid=0
    fi
  done
  set +f
  if [ "$valid" -ne 1 ]; then
    err 'retention prune skipped; nothing was deleted'
    return 0
  fi

  log "pruning archives older than ${days} days; keeping the newest ${min_keep} and ${index} listed key(s)"
  listing="$(aws_bounded s3 ls "s3://${bucket}/mongo/" --endpoint-url "$endpoint" 2>"$prune_err")" \
    || status=$?
  if [ "$status" -ne 0 ]; then
    err "retention prune: listing mongo/ failed (aws exit ${status}, $(aws_error_code)); nothing was deleted"
    return 0
  fi
  # Non-recursive listing: PRE lines are sub-prefixes such as .incoming/, and
  # every other line is date, time, size and the key relative to mongo/.
  while read -r d _t _size name; do
    [ "$d" != PRE ] || continue
    [ -n "$name" ] || continue
    all_names="${all_names}${name}${nl}"
    if final_archive_epoch "$name"; then
      archives="${archives}${name}${nl}"
    fi
  done <<< "$listing"

  # A well-formed but mistyped kept key would otherwise protect nothing.
  index=0
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    index=$((index + 1))
    if ! in_list "$entry" "$archives"; then
      err "BACKUP_RETENTION_KEEP_KEYS entry ${index} is not in mongo/"
      valid=0
    fi
  done <<< "$keep_names"
  now="$(date -u +%s)" || now=''
  if ! [[ $now =~ ^[0123456789]+$ ]]; then
    err 'retention prune: the clock could not be read'
    valid=0
  fi
  if [ "$valid" -ne 1 ]; then
    err 'retention prune skipped; nothing was deleted'
    return 0
  fi
  cutoff=$(( now - days * 86400 ))

  # Newest first: fixed-width UTC stamps under one label sort by time.
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    rank=$((rank + 1))
    final_archive_epoch "$name" || continue
    [ "$archive_epoch" -lt "$cutoff" ] || continue
    candidates=$((candidates + 1))
    if in_list "$name" "$keep_names"; then
      kept_list=$((kept_list + 1))
      log "keeping mongo/${name} (BACKUP_RETENTION_KEEP_KEYS)"
      continue
    fi
    if [ "$rank" -le "$min_keep" ]; then
      kept_floor=$((kept_floor + 1))
      log "keeping mongo/${name} (newest ${min_keep})"
      continue
    fi
    # The archive goes first, so a failure never leaves a restore-selectable
    # archive without the sidecar that the restore drill requires.
    log "pruning mongo/${name}"
    status=0
    aws_bounded s3 rm "s3://${bucket}/mongo/${name}" --endpoint-url "$endpoint" \
      >/dev/null 2>"$prune_err" || status=$?
    if [ "$status" -ne 0 ]; then
      failed=$((failed + 1))
      err "retention prune: could not delete mongo/${name} (aws exit ${status}, $(aws_error_code)); its sidecar was kept"
      continue
    fi
    if in_list "${name}.sha256" "$all_names"; then
      aws_bounded s3 rm "s3://${bucket}/mongo/${name}.sha256" --endpoint-url "$endpoint" \
        >/dev/null 2>"$prune_err" || status=$?
      if [ "$status" -ne 0 ]; then
        failed=$((failed + 1))
        err "retention prune: deleted mongo/${name} but not its .sha256 sidecar (aws exit ${status}, $(aws_error_code))"
        continue
      fi
    fi
    deleted=$((deleted + 1))
  done <<< "$(printf '%s' "$archives" | LC_ALL=C sort -r)"

  summary="retention prune summary: candidates=${candidates} kept_by_list=${kept_list} kept_by_floor=${kept_floor} deleted=${deleted} failed=${failed}"
  if [ "$failed" -eq 0 ]; then
    log "$summary"
  else
    err "$summary"
  fi
}

if [ -n "${BACKUP_RETENTION_DAYS:-}" ]; then
  prune_archives
else
  log 'BACKUP_RETENTION_DAYS unset — keeping all archives'
fi

# --- 8. Dead-man's switch, success only ---------------------------------------
# Pinged ONLY on success. If this job dies, stops being scheduled, or silently
# stops running, the ping stops and the monitor alerts. A backup nobody is
# watching is a backup nobody knows is broken.
if [ -n "${BACKUP_DEADMAN_URL:-}" ]; then
  curl -fsS --max-time 20 "$BACKUP_DEADMAN_URL" >/dev/null 2>/dev/null && log 'deadman pinged'
else
  log 'BACKUP_DEADMAN_URL unset — no dead-man switch. Strongly recommended.'
fi

log 'done'
