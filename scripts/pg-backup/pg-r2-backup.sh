#!/usr/bin/env bash
# Nightly Postgres backup: pg_dump -Fc to Cloudflare R2 in two accounts (#3023).
#
# Vendor-neutral under Amendment A1 (PlanetScale Postgres 17): plain libpq,
# pg_dump 17 and aws-cli, nothing provider-specific. One run:
#   1. guards the configuration before any connection, spool or upload;
#   2. opens an exporter session that locks every manifest table in ACCESS
#      SHARE mode and then exports a REPEATABLE READ snapshot, holding both
#      until step 5;
#   3. runs pg_dump -Fc in that snapshot into a private spool directory;
#   4. builds the value-free manifest (manifest.sql) in the same snapshot and
#      checks every line against a shape allowlist;
#   5. closes the exporter and writes the dump's SHA-256 sidecar;
#   6. stages the three objects under pg/.incoming/ in the primary bucket,
#      verifies their sizes, promotes them with copy-object and deletes the
#      staged copies;
#   7. puts the three final keys straight into the offsite bucket. Offsite is
#      never copied, deleted or listed, so a bucket lock cannot block the run;
#   8. removes the spool and pings the dead-man, on success only.
#
# Object keys per run (stamp = UTC start time, YYYY-MM-DDTHHMMSSZ):
#   pg/<label>-<stamp>.dump                pg_dump custom-format archive
#   pg/<label>-<stamp>.dump.sha256         64 hex characters and a newline
#   pg/<label>-<stamp>.dump.manifest.json  names, row counts and checksums only
# Retention belongs to the R2 lifecycle rules (zero-loss-plan.md section 11.1);
# this script never lists or prunes.
#
# Required env (set on the producer service, never in this repository):
#   PG_BACKUP_DATABASE_URL       postgres:// or postgresql:// URL of the direct
#                                endpoint for the backup_ro role, with
#                                sslmode=verify-full in the query. It may not
#                                carry a password, port 6432 (PgBouncer) or a
#                                '-pooler' host, and its query may not set host,
#                                hostaddr, port, password or service.
#   PG_BACKUP_DATABASE_PASSWORD  The role's password. It reaches libpq only as
#                                PGPASSWORD in the environment of psql and
#                                pg_dump: never argv, never aws or curl.
#   PG_BACKUP_R2_ACCOUNT_ID, PG_BACKUP_R2_ACCESS_KEY_ID,
#   PG_BACKUP_R2_SECRET_ACCESS_KEY, PG_BACKUP_R2_BUCKET
#                                Primary bucket (production Cloudflare account).
#   PG_BACKUP_OFFSITE_R2_ACCOUNT_ID, PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID,
#   PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY, PG_BACKUP_OFFSITE_R2_BUCKET
#                                Offsite bucket, in a different Cloudflare
#                                account. An equal account id is refused.
# Optional:
#   PG_BACKUP_DEADMAN_URL        Pinged once, last, after both copies verify.
#   PG_BACKUP_LABEL              Key label, ^[a-z0-9][a-z0-9-]{0,62}$.
#                                Default gogocash-prod.
#   PG_BACKUP_UPLOAD_ATTEMPTS    Attempts per upload step, 1-5. Default 3.
#   PG_BACKUP_RETRY_BASE_SECONDS Backoff unit, 0-600. The wait after failed
#                                attempt n is base*n*n seconds. Default 15.
#   PG_BACKUP_EXCLUDE_EXTENSIONS Extension names separated by commas or spaces;
#                                each becomes --exclude-extension=<name>.
#   PG_BACKUP_MANIFEST_SQL       Manifest query file. Default manifest.sql
#                                beside this script. It must exist.
#   PG_BACKUP_DUMP_TIMEOUT_SECONDS
#                                Wall-clock bound on pg_dump, 60-86400.
#                                Default 14400 (4 h).
#   PG_BACKUP_MANIFEST_TIMEOUT_SECONDS
#                                Wall-clock bound on the manifest session,
#                                60-86400. Default 7200 (2 h).
#                                Both bounds need timeout(1), which the
#                                producer image has; without it they are not
#                                enforced.
#
# macOS /bin/bash 3.2 runs this script in pre-push, so it avoids bash 4
# builtins and expansions, GNU-only date options, and any hard dependency on
# timeout(1).
set -euo pipefail
umask 077

# Routine progress goes to stdout and problems to stderr. Never pass the URL,
# the password, a key or any tool output that may name the server to these.
log() { printf '[pg-backup] %s\n' "$1"; }
warn() { printf '[pg-backup] WARN: %s\n' "$1" >&2; }
die() { printf '[pg-backup] ERROR: %s\n' "$1" >&2; exit 1; }

# Explicit character lists rather than ranges, so no locale can widen a check.
digits='0123456789'
lower='abcdefghijklmnopqrstuvwxyz'
upper_hex='0123456789ABCDEF'

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- 1. Guard -----------------------------------------------------------------
missing=0
for v in \
  PG_BACKUP_DATABASE_URL \
  PG_BACKUP_DATABASE_PASSWORD \
  PG_BACKUP_R2_ACCOUNT_ID \
  PG_BACKUP_R2_ACCESS_KEY_ID \
  PG_BACKUP_R2_SECRET_ACCESS_KEY \
  PG_BACKUP_R2_BUCKET \
  PG_BACKUP_OFFSITE_R2_ACCOUNT_ID \
  PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID \
  PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY \
  PG_BACKUP_OFFSITE_R2_BUCKET
do
  if [ -z "${!v:-}" ]; then
    printf '[pg-backup] ERROR: missing required env: %s\n' "$v" >&2
    missing=1
  fi
done
[ "$missing" -eq 0 ] || die 'refusing to run with missing configuration'

# Keep the configuration in this shell. Each child receives only what it needs,
# per call: libpq gets PGPASSWORD, aws gets one account's key pair, and no child
# inherits a PG_BACKUP_* value.
for v in \
  PG_BACKUP_DATABASE_URL \
  PG_BACKUP_DATABASE_PASSWORD \
  PG_BACKUP_R2_ACCOUNT_ID \
  PG_BACKUP_R2_ACCESS_KEY_ID \
  PG_BACKUP_R2_SECRET_ACCESS_KEY \
  PG_BACKUP_R2_BUCKET \
  PG_BACKUP_OFFSITE_R2_ACCOUNT_ID \
  PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID \
  PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY \
  PG_BACKUP_OFFSITE_R2_BUCKET \
  PG_BACKUP_DEADMAN_URL \
  PG_BACKUP_LABEL \
  PG_BACKUP_UPLOAD_ATTEMPTS \
  PG_BACKUP_RETRY_BASE_SECONDS \
  PG_BACKUP_EXCLUDE_EXTENSIONS \
  PG_BACKUP_MANIFEST_SQL \
  PG_BACKUP_DUMP_TIMEOUT_SECONDS \
  PG_BACKUP_MANIFEST_TIMEOUT_SECONDS
do
  export -n "$v"
done

# libpq and aws also read these from the environment. An inherited value could
# redirect a connection (PGHOSTADDR, PGPORT, PGSERVICE), weaken TLS where the
# URL is silent, or attach another identity or endpoint to an aws call.
unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGPASSWORD PGSSLMODE \
  PGREQUIRESSL AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN \
  AWS_SECURITY_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE AWS_ENDPOINT_URL \
  AWS_ENDPOINT_URL_S3

# The database URL. Messages name the rule that failed, never the URL.
url_rest=''
case "$PG_BACKUP_DATABASE_URL" in
  postgres://*|postgresql://*) url_rest="${PG_BACKUP_DATABASE_URL#*://}" ;;
  *) die 'PG_BACKUP_DATABASE_URL must start with postgres:// or postgresql://' ;;
esac
case "$url_rest" in
  *'#'*) die 'PG_BACKUP_DATABASE_URL must not contain a fragment' ;;
esac
url_authority="${url_rest%%[/?]*}"
url_query=''
case "$url_rest" in
  *'?'*) url_query="${url_rest#*\?}" ;;
esac
case "$url_authority" in
  *@*)
    url_userinfo="${url_authority%@*}"
    url_hosts="${url_authority##*@}"
    ;;
  *)
    url_userinfo=''
    url_hosts="$url_authority"
    ;;
esac
case "$url_userinfo" in
  *:*) die 'PG_BACKUP_DATABASE_URL must not carry a password; set PG_BACKUP_DATABASE_PASSWORD' ;;
esac
[ -n "$url_hosts" ] || die 'PG_BACKUP_DATABASE_URL must name a host'
case "$url_hosts" in
  *%*) die 'PG_BACKUP_DATABASE_URL must not percent-encode the host' ;;
esac

port_re="^[${digits}]{1,5}\$"
set -f
old_ifs="$IFS"
IFS=,
for url_entry in $url_hosts; do
  case "$url_entry" in
    \[*)
      url_host="${url_entry%%]*}]"
      url_port="${url_entry#"$url_host"}"
      ;;
    *)
      url_host="${url_entry%%:*}"
      url_port="${url_entry#"$url_host"}"
      ;;
  esac
  url_port="${url_port#:}"
  [ -n "$url_host" ] || die 'PG_BACKUP_DATABASE_URL has an empty host'
  case "$url_host" in
    *-[Pp][Oo][Oo][Ll][Ee][Rr]*) die "PG_BACKUP_DATABASE_URL names a '-pooler' host; pg_dump needs the direct endpoint" ;;
  esac
  if [ -n "$url_port" ]; then
    [[ $url_port =~ $port_re ]] || die 'PG_BACKUP_DATABASE_URL has a malformed port'
    if [ "$((10#$url_port))" -eq 6432 ]; then
      die 'PG_BACKUP_DATABASE_URL uses port 6432 (PgBouncer); pg_dump needs the direct port'
    fi
  fi
done

query_key_re="^[${lower}_]+\$"
url_sslmode_ok=0
IFS='&'
for url_param in $url_query; do
  case "$url_param" in
    *=*)
      url_key="${url_param%%=*}"
      url_value="${url_param#*=}"
      ;;
    *)
      url_key="$url_param"
      url_value=''
      ;;
  esac
  [[ $url_key =~ $query_key_re ]] || die 'PG_BACKUP_DATABASE_URL has a malformed query parameter name'
  case "$url_key" in
    sslmode)
      [ "$url_value" = verify-full ] || die 'PG_BACKUP_DATABASE_URL must use sslmode=verify-full'
      url_sslmode_ok=1
      ;;
    host|hostaddr|port|password|service)
      die "PG_BACKUP_DATABASE_URL query must not set ${url_key}"
      ;;
  esac
done
IFS="$old_ifs"
set +f
[ "$url_sslmode_ok" -eq 1 ] || die 'PG_BACKUP_DATABASE_URL must set sslmode=verify-full'

# R2 targets. The account id becomes the endpoint's hostname label, so it may
# hold nothing that could point the credentials at another host.
account_re="^[${lower}${digits}][${lower}${digits}-]{0,62}\$"
bucket_re="^[${lower}${digits}][${lower}${digits}-]{1,61}[${lower}${digits}]\$"
for v in PG_BACKUP_R2_ACCOUNT_ID PG_BACKUP_OFFSITE_R2_ACCOUNT_ID; do
  [[ ${!v} =~ $account_re ]] || die "${v} must be a Cloudflare account id (lowercase letters, digits and hyphens)"
done
for v in PG_BACKUP_R2_BUCKET PG_BACKUP_OFFSITE_R2_BUCKET; do
  [[ ${!v} =~ $bucket_re ]] || die "${v} must be an R2 bucket name (3-63 lowercase letters, digits and hyphens)"
done
if [ "$PG_BACKUP_R2_ACCOUNT_ID" = "$PG_BACKUP_OFFSITE_R2_ACCOUNT_ID" ]; then
  die 'PG_BACKUP_OFFSITE_R2_ACCOUNT_ID must name a different Cloudflare account from PG_BACKUP_R2_ACCOUNT_ID'
fi

label="${PG_BACKUP_LABEL:-gogocash-prod}"
label_re="^[${lower}${digits}][${lower}${digits}-]{0,62}\$"
[[ $label =~ $label_re ]] || die 'PG_BACKUP_LABEL must match ^[a-z0-9][a-z0-9-]{0,62}$'

attempts="${PG_BACKUP_UPLOAD_ATTEMPTS:-3}"
[[ $attempts =~ ^[12345]$ ]] || die 'PG_BACKUP_UPLOAD_ATTEMPTS must be a whole number from 1 to 5'

retry_base="${PG_BACKUP_RETRY_BASE_SECONDS:-15}"
retry_re="^(0|[123456789][${digits}]{0,2})\$"
[[ $retry_base =~ $retry_re ]] || die 'PG_BACKUP_RETRY_BASE_SECONDS must be a whole number of seconds from 0 to 600'
[ "$retry_base" -le 600 ] || die 'PG_BACKUP_RETRY_BASE_SECONDS must be a whole number of seconds from 0 to 600'

# The exporter holds the snapshot, and with it the primary's xmin horizon, for
# as long as pg_dump and the manifest run, so both get a wall-clock bound.
bound_re="^[123456789][${digits}]{1,4}\$"
dump_timeout="${PG_BACKUP_DUMP_TIMEOUT_SECONDS:-14400}"
manifest_timeout="${PG_BACKUP_MANIFEST_TIMEOUT_SECONDS:-7200}"
for v in PG_BACKUP_DUMP_TIMEOUT_SECONDS PG_BACKUP_MANIFEST_TIMEOUT_SECONDS; do
  if [ "$v" = PG_BACKUP_DUMP_TIMEOUT_SECONDS ]; then seconds="$dump_timeout"; else seconds="$manifest_timeout"; fi
  if ! [[ $seconds =~ $bound_re ]] || [ "$seconds" -lt 60 ] || [ "$seconds" -gt 86400 ]; then
    die "${v} must be a whole number of seconds from 60 to 86400"
  fi
done

# Each name becomes one --exclude-extension=<name>. Globbing is off so an entry
# such as * stays a literal string, which then fails validation.
extension_re="^[${lower}_][${lower}${digits}_]{0,62}\$"
exclude_args=()
extensions_raw="${PG_BACKUP_EXCLUDE_EXTENSIONS:-}"
set -f
for extension in ${extensions_raw//,/ }; do
  [[ $extension =~ $extension_re ]] || die 'PG_BACKUP_EXCLUDE_EXTENSIONS entries must match ^[a-z_][a-z0-9_]{0,62}$'
  exclude_args+=("--exclude-extension=${extension}")
done
set +f

manifest_sql="${PG_BACKUP_MANIFEST_SQL:-${script_dir}/manifest.sql}"
if [ ! -f "$manifest_sql" ] || [ ! -r "$manifest_sql" ]; then
  die 'PG_BACKUP_MANIFEST_SQL must name a readable file (default: manifest.sql beside this script)'
fi

for tool in psql pg_dump aws mkfifo; do
  command -v "$tool" >/dev/null 2>&1 || die "required tool not found: ${tool}"
done
if [ -n "${PG_BACKUP_DEADMAN_URL:-}" ]; then
  command -v curl >/dev/null 2>&1 || die 'required tool not found: curl'
fi
if command -v sha256sum >/dev/null 2>&1; then
  sha_tool=sha256sum
elif command -v shasum >/dev/null 2>&1; then
  sha_tool=shasum
else
  die 'required tool not found: sha256sum'
fi
have_timeout=0
if command -v timeout >/dev/null 2>&1; then
  have_timeout=1
fi

stamp="$(date -u +%Y-%m-%dT%H%M%SZ)"
final_dump_key="pg/${label}-${stamp}.dump"
incoming_dump_key="pg/.incoming/${label}-${stamp}.dump"
primary_endpoint="https://${PG_BACKUP_R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
offsite_endpoint="https://${PG_BACKUP_OFFSITE_R2_ACCOUNT_ID}.r2.cloudflarestorage.com"

# --- 2. Spool and cleanup -----------------------------------------------------
# The spool holds the dump (production data) and libpq's own messages. It is
# private (umask 077) and removed on every exit path.
spool=''
exporter_pid=''
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  # Closing the exporter's stdin ends its session; the kill covers a session
  # that is not reading. Its open transaction is rolled back by the server.
  exec 3>&- 4<&-
  if [ -n "$exporter_pid" ]; then
    kill "$exporter_pid" >/dev/null 2>&1 || true
    wait "$exporter_pid" >/dev/null 2>&1 || true
  fi
  if [ -n "$spool" ]; then
    rm -rf "$spool"
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# An explicit template: macOS mktemp -d ignores TMPDIR without one.
spool="$(mktemp -d "${TMPDIR:-/tmp}/pg-r2-backup.XXXXXX")"
dump_file="${spool}/dump"
manifest_file="${spool}/manifest.json"
sha_file="${spool}/dump.sha256"
aws_err="${spool}/aws.err"

# --- 3. Exporter session and snapshot -----------------------------------------
# psql reads statements from one fifo and answers on another, so its session
# and transaction stay open while pg_dump and the manifest import the snapshot.
# psql was forked before fds 3 and 4 were opened, so it holds neither; every
# later child closes them explicitly.
exporter_in="${spool}/exporter.in"
exporter_out="${spool}/exporter.out"
mkfifo "$exporter_in" "$exporter_out"
PGPASSWORD="$PG_BACKUP_DATABASE_PASSWORD" PGAPPNAME=pg-r2-backup \
  psql -X -q -A -t -v ON_ERROR_STOP=1 --no-password \
  --dbname="$PG_BACKUP_DATABASE_URL" \
  <"$exporter_in" >"$exporter_out" 2>"${spool}/exporter.err" &
exporter_pid=$!
# Same order as the child's redirections (stdin, then stdout), so neither open
# blocks the other.
exec 3>"$exporter_in"
exec 4<"$exporter_out"

# The exporter's statements, one per line:
#   - Session timeouts as pg_dump sets its own, so a role or database default
#     cannot cancel the session or end the transaction that holds the
#     snapshot. transaction_timeout needs PostgreSQL 17, the supported floor.
#     lock_timeout matches pg_dump's --lock-wait-timeout.
#   - The lock list: one LOCK TABLE statement naming every table manifest.sql
#     reads (the same filters as its rel CTE), stored in a psql variable by
#     \gset. It runs before BEGIN, in its own implicit transaction.
#   - BEGIN, then LOCK TABLE, then pg_export_snapshot(). LOCK takes no
#     snapshot, so in REPEATABLE READ every table is locked before the
#     snapshot exists and stays locked until the exporter's COMMIT. TRUNCATE
#     and table-rewriting ALTER TABLE are not MVCC-safe: without these locks,
#     one that commits after pg_dump releases its own locks would show the
#     manifest an empty table, and one that commits before pg_dump takes them
#     would empty the dump too. A table dropped between the list and the lock
#     fails the run, which the next night retries.
lock_list_sql="SELECT coalesce('LOCK TABLE ' || string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY n.nspname, c.relname) || ' IN ACCESS SHARE MODE', '') AS pg_backup_lock_sql"
lock_list_sql+=" FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace"
lock_list_sql+=" WHERE c.relkind = 'r' AND c.relpersistence IN ('p', 'u')"
lock_list_sql+=" AND n.nspname NOT IN ('pg_catalog', 'information_schema')"
lock_list_sql+=" AND left(n.nspname::text, 8) NOT IN ('pg_toast', 'pg_temp_')"
lock_list_sql+=" AND NOT EXISTS (SELECT 1 FROM pg_depend AS e WHERE e.classid = 'pg_class'::regclass AND e.objid = c.oid AND e.deptype = 'e')"
lock_list_sql+=" \\gset"

# The subshell takes any SIGPIPE from a session that has already died, so the
# failure reaches die() instead of killing this shell before the cleanup.
if ! ( printf '%s\n' \
  'SET statement_timeout = 0;' \
  "SET lock_timeout = '300s';" \
  'SET idle_in_transaction_session_timeout = 0;' \
  'SET transaction_timeout = 0;' \
  'SET search_path = pg_catalog;' \
  "$lock_list_sql" \
  'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' \
  ':pg_backup_lock_sql;' \
  'SELECT pg_export_snapshot();' >&3 ) 2>/dev/null; then
  die 'could not start the exporter session'
fi

# Bounded wait: at most 330 one-second polls, which covers the 300 s lock
# wait. bash 3.2 returns the same status for end-of-file and a timeout, so a
# failed read asks whether psql is alive; a session that died (a lock timeout
# included, through ON_ERROR_STOP) stops the wait at once.
snapshot_id=''
snapshot_read=0
polls=0
while [ "$polls" -lt 330 ]; do
  polls=$((polls + 1))
  if IFS= read -r -t 1 snapshot_id <&4; then
    snapshot_read=1
    break
  fi
  kill -0 "$exporter_pid" 2>/dev/null || break
done
[ "$snapshot_read" -eq 1 ] || die 'the exporter session ended or stalled before it exported a snapshot'
snapshot_re="^[${upper_hex}]{8}-[${upper_hex}]{8}-[${digits}]+\$"
[[ $snapshot_id =~ $snapshot_re ]] || die 'the exporter session returned a malformed snapshot id'
log 'exporter session holds the snapshot'

# --- 4. pg_dump in the snapshot -----------------------------------------------
# Not retried: a second dump would need a new snapshot and a new manifest, and
# the next scheduled run is that retry. stderr stays in the spool because
# libpq messages name the server and some server errors quote data.
# timeout(1) exits 124 when the bound expires and 137 when the follow-up KILL
# was needed. pg_dump cancels its server queries when it receives SIGTERM.
dump_cmd=(pg_dump --format=custom --snapshot="$snapshot_id" --no-password
  --lock-wait-timeout=300s --file="$dump_file"
  ${exclude_args[@]+"${exclude_args[@]}"}
  --dbname="$PG_BACKUP_DATABASE_URL")
if [ "$have_timeout" -eq 1 ]; then
  dump_cmd=(timeout -k 60 "$dump_timeout" "${dump_cmd[@]}")
fi
dump_status=0
PGPASSWORD="$PG_BACKUP_DATABASE_PASSWORD" PGAPPNAME=pg-r2-backup \
  "${dump_cmd[@]}" \
  </dev/null >/dev/null 2>"${spool}/pg_dump.err" 3>&- 4<&- || dump_status=$?
if [ "$have_timeout" -eq 1 ] && { [ "$dump_status" -eq 124 ] || [ "$dump_status" -eq 137 ]; }; then
  die "pg_dump timed out after ${dump_timeout} s; nothing was uploaded"
fi
[ "$dump_status" -eq 0 ] || die "pg_dump failed (exit ${dump_status}); nothing was uploaded"
[ -s "$dump_file" ] || die 'pg_dump wrote no archive; nothing was uploaded'
dump_magic="$(head -c 5 "$dump_file")"
[ "$dump_magic" = PGDMP ] || die 'pg_dump output is not a custom-format archive; nothing was uploaded'

file_size() {
  wc -c < "$1" | tr -d ' '
}
dump_size="$(file_size "$dump_file")"
log "pg_dump finished: ${dump_size} bytes"

# --- 5. Manifest in the same snapshot -----------------------------------------
# The bound sends SIGINT, on which psql cancels its running query on the
# server. A plain SIGTERM would kill only the client and leave the backend
# scanning, with the snapshot, until its single statement finished.
manifest_cmd=(psql -X -q -A -t -v ON_ERROR_STOP=1 --no-password
  --dbname="$PG_BACKUP_DATABASE_URL"
  -c 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
  -c "SET TRANSACTION SNAPSHOT '${snapshot_id}'"
  -f "$manifest_sql"
  -c 'COMMIT')
if [ "$have_timeout" -eq 1 ]; then
  manifest_cmd=(timeout -s INT -k 60 "$manifest_timeout" "${manifest_cmd[@]}")
fi
manifest_status=0
PGPASSWORD="$PG_BACKUP_DATABASE_PASSWORD" PGAPPNAME=pg-r2-backup \
  "${manifest_cmd[@]}" \
  </dev/null >"$manifest_file" 2>"${spool}/manifest.err" 3>&- 4<&- || manifest_status=$?
if [ "$have_timeout" -eq 1 ] && { [ "$manifest_status" -eq 124 ] || [ "$manifest_status" -eq 137 ]; }; then
  die "the manifest session timed out after ${manifest_timeout} s; nothing was uploaded"
fi
[ "$manifest_status" -eq 0 ] || die "the manifest session failed (psql exit ${manifest_status}); nothing was uploaded"

# --- 6. Manifest allowlist ----------------------------------------------------
# Every line must have one of the shapes below, so the manifest can only hold
# names, integers and checksums. Elements are one per line, and every element
# but the last ends with a comma, so the file is also valid JSON. A failure
# names the line number only. Prints "<tables> <rows>". The subshell sets
# LC_ALL=C so the bracket expressions match bytes in any locale.
check_manifest() (
  LC_ALL=C
  s='"([^"\\]|\\.)*"'
  meta_re='^\{"kind":"meta","format":"pg-backup-manifest/v1","server_version_num":[0-9]+,"encoding":"[A-Z0-9_]+","locale_provider":"[bci]","datcollate":"[A-Za-z0-9._@-]*","datctype":"[A-Za-z0-9._@-]*","datlocale":(null|"[A-Za-z0-9._@-]*")\},?$'
  table_re='^\{"kind":"table","schema":'"$s"',"table":'"$s"',"rows":([0-9]+),"sum":"-?[0-9]+","xor":"-?[0-9]+"\},?$'
  sequence_re='^\{"kind":"sequence","schema":'"$s"',"sequence":'"$s"',"owned_by_table":(null|'"$s"'),"owned_by_column":(null|'"$s"'),"covers_max":(true|false|null)\},?$'
  n=0 first='' last='' line=''
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    if [ "$n" -eq 1 ]; then
      first="$line"
    fi
    last="$line"
  done < "$1"
  [ "$n" -ge 3 ] || die "manifest has ${n} lines; at least 3 are required"
  [ "$first" = '[' ] || die 'manifest line 1 is not on the allowlist'
  [ "$last" = ']' ] || die "manifest line ${n} is not on the allowlist"
  i=0 tables=0 rows=0
  while IFS= read -r line || [ -n "$line" ]; do
    i=$((i + 1))
    if [ "$i" -eq 1 ] || [ "$i" -eq "$n" ]; then
      continue
    fi
    ok=0
    want_comma=''
    if [ "$i" -lt $((n - 1)) ]; then
      want_comma=','
    fi
    has_comma=''
    case "$line" in
      *,) has_comma=',' ;;
    esac
    if [ "$has_comma" = "$want_comma" ]; then
      if [ "$i" -eq 2 ]; then
        if [[ $line =~ $meta_re ]]; then
          ok=1
        fi
      elif [[ $line =~ $table_re ]]; then
        ok=1
        tables=$((tables + 1))
        rows=$((rows + 10#${BASH_REMATCH[3]}))
      elif [[ $line =~ $sequence_re ]]; then
        ok=1
      fi
    fi
    [ "$ok" -eq 1 ] || die "manifest line ${i} is not on the allowlist"
  done < "$1"
  printf '%s %s\n' "$tables" "$rows"
)
if ! manifest_counts="$(check_manifest "$manifest_file")"; then
  exit 1
fi
log "manifest: tables=${manifest_counts% *} rows=${manifest_counts#* }"

# --- 7. Close the exporter ----------------------------------------------------
commit_status=0
( printf '%s\n' 'COMMIT;' >&3 ) 2>/dev/null || commit_status=$?
exec 3>&-
exporter_status=0
wait "$exporter_pid" || exporter_status=$?
exporter_pid=''
exec 4<&-
[ "$commit_status" -eq 0 ] || die 'could not send COMMIT to the exporter session; nothing was uploaded'
[ "$exporter_status" -eq 0 ] || die "the exporter session exited with status ${exporter_status}; nothing was uploaded"

# --- 8. SHA-256 sidecar -------------------------------------------------------
if [ "$sha_tool" = sha256sum ]; then
  sha_line="$(sha256sum < "$dump_file")"
else
  sha_line="$(shasum -a 256 < "$dump_file")"
fi
dump_sha="${sha_line%% *}"
sha_re="^[${digits}abcdef]{64}\$"
[[ $dump_sha =~ $sha_re ]] || die 'the dump checksum is malformed'
printf '%s\n' "$dump_sha" > "$sha_file"

# Index 0 is the dump, 1 its .sha256, 2 its .manifest.json. "large" calls move
# the dump body and get the long bounds below.
local_files=("$dump_file" "$sha_file" "$manifest_file")
local_sizes=("$dump_size" "$(file_size "$sha_file")" "$(file_size "$manifest_file")")
final_keys=("$final_dump_key" "${final_dump_key}.sha256" "${final_dump_key}.manifest.json")
incoming_keys=("$incoming_dump_key" "${incoming_dump_key}.sha256" "${incoming_dump_key}.manifest.json")
classes=(large small small)

# --- 9-11. Upload helpers -----------------------------------------------------
# One aws call against one account. The key pair, region and checksum settings
# go into that call's environment only, so the two accounts never mix and no
# other child sees a key. aws-cli 2.23+ sends CRC checksums R2 rejects; the
# producer image pins the CLI below that, and these settings relax the
# low-level s3api calls if the pin ever moves (aws/aws-cli#9214). A large call
# disables the socket read timeout, as R2 UploadPart can stall past the 60 s
# default, and relies on timeout(1) for its bound. stderr is kept in the spool
# because aws messages carry the endpoint; only the error code is reported.
aws_call() {
  local target="$1" class="$2" key_id secret endpoint read_timeout bound
  shift 2
  if [ "$target" = offsite ]; then
    key_id="$PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID"
    secret="$PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY"
    endpoint="$offsite_endpoint"
  else
    key_id="$PG_BACKUP_R2_ACCESS_KEY_ID"
    secret="$PG_BACKUP_R2_SECRET_ACCESS_KEY"
    endpoint="$primary_endpoint"
  fi
  if [ "$class" = large ]; then
    read_timeout=0
    bound=3600
  else
    read_timeout=60
    bound=120
  fi
  local cmd=(aws --cli-read-timeout "$read_timeout" --cli-connect-timeout 30 "$@" --endpoint-url "$endpoint")
  if [ "$have_timeout" -eq 1 ]; then
    cmd=(timeout "$bound" "${cmd[@]}")
  fi
  AWS_ACCESS_KEY_ID="$key_id" AWS_SECRET_ACCESS_KEY="$secret" \
    AWS_DEFAULT_REGION=auto \
    AWS_REQUEST_CHECKSUM_CALCULATION=when_required \
    AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    "${cmd[@]}" </dev/null 2>"$aws_err"
}

# The AWS error code (for example AccessDenied) of the last failed call, or
# 'unknown'.
aws_code_re='^[A-Za-z0-9]{1,64}$'
aws_error_code() {
  local code=''
  code="$(awk 'match($0, /An error occurred \([A-Za-z0-9]+\)/) { print substr($0, RSTART + 19, RLENGTH - 20); exit }' "$aws_err" 2>/dev/null)" || code=''
  if ! [[ $code =~ $aws_code_re ]]; then
    code=unknown
  fi
  printf '%s' "$code"
}

# Succeeds when <key> in <bucket> holds exactly <size> bytes; otherwise sets
# stage_error. Usage: remote_size_is <primary|offsite> <bucket> <key> <size>
stage_error=''
remote_size_is() {
  local remote='' status=0
  remote="$(aws_call "$1" small s3api head-object --bucket "$2" --key "$3" \
    --query ContentLength --output text)" || status=$?
  if [ "$status" -ne 0 ]; then
    stage_error="head-object ${3} failed (aws exit ${status}, $(aws_error_code))"
    return 1
  fi
  case "$remote" in
    ''|*[!0123456789]*) remote='an unreadable size' ;;
    *) remote="${remote} bytes" ;;
  esac
  if [ "$remote" != "${4} bytes" ]; then
    stage_error="${3} holds ${remote}, expected ${4}"
    return 1
  fi
}

# --- 9. Primary: stage under pg/.incoming/ and verify -------------------------
# Called as a loop condition, where errexit is off, so every status is checked.
primary_attempt() {
  local i status
  for i in 0 1 2; do
    status=0
    aws_call primary "${classes[$i]}" s3 cp "${local_files[$i]}" \
      "s3://${PG_BACKUP_R2_BUCKET}/${incoming_keys[$i]}" --no-progress >/dev/null || status=$?
    if [ "$status" -ne 0 ]; then
      stage_error="put ${incoming_keys[$i]} failed (aws exit ${status}, $(aws_error_code))"
      return 1
    fi
  done
  for i in 0 1 2; do
    remote_size_is primary "$PG_BACKUP_R2_BUCKET" "${incoming_keys[$i]}" "${local_sizes[$i]}" || return 1
  done
}

attempt=1
until primary_attempt; do
  if [ "$attempt" -ge "$attempts" ]; then
    warn "primary attempt ${attempt}/${attempts} failed (${stage_error})"
    die "primary upload failed after ${attempts} attempts; nothing was promoted"
  fi
  delay=$((retry_base * attempt * attempt))
  warn "primary attempt ${attempt}/${attempts} failed (${stage_error}); retrying in ${delay}s"
  sleep "$delay"
  attempt=$((attempt + 1))
done
log "primary: staged ${incoming_dump_key} with its .sha256 and .manifest.json"

# --- 10. Primary: promote, verify, delete the staged copies -------------------
# Low-level copy-object only: aws s3 mv sends x-amz-tagging-directive, which R2
# rejects. The sidecars go first so the dump is never restore-selectable
# without them. A failure keeps the staged objects for diagnosis; the bucket's
# lifecycle rule removes them later.
for i in 1 2 0; do
  status=0
  aws_call primary "${classes[$i]}" s3api copy-object --bucket "$PG_BACKUP_R2_BUCKET" \
    --copy-source "${PG_BACKUP_R2_BUCKET}/${incoming_keys[$i]}" \
    --key "${final_keys[$i]}" --output json >/dev/null || status=$?
  if [ "$status" -ne 0 ]; then
    die "promoting ${final_keys[$i]} failed (aws exit ${status}, $(aws_error_code)); the staged objects were kept"
  fi
done
if ! remote_size_is primary "$PG_BACKUP_R2_BUCKET" "$final_dump_key" "$dump_size"; then
  die "the promoted dump failed verification (${stage_error}); the staged objects were kept"
fi
log "primary: promoted ${final_dump_key} with its .sha256 and .manifest.json"

# A staged copy that cannot be deleted does not put the backup at risk, so the
# offsite copy still runs; the run then fails before the dead-man so someone
# fixes the token.
incoming_left=0
for i in 0 1 2; do
  status=0
  aws_call primary small s3api delete-object --bucket "$PG_BACKUP_R2_BUCKET" \
    --key "${incoming_keys[$i]}" >/dev/null || status=$?
  if [ "$status" -ne 0 ]; then
    warn "could not delete ${incoming_keys[$i]} (aws exit ${status}, $(aws_error_code))"
    incoming_left=$((incoming_left + 1))
  fi
done

# --- 11. Offsite: final keys, put directly ------------------------------------
# No staging prefix: the offsite bucket may carry a lock that refuses deletes
# and overwrites. A retry therefore checks the object first and only re-puts
# when it is missing or the wrong size. Called as a loop condition.
offsite_attempt() {
  local i="$1" n="$2" status=0
  if [ "$n" -gt 1 ] && remote_size_is offsite "$PG_BACKUP_OFFSITE_R2_BUCKET" "${final_keys[$i]}" "${local_sizes[$i]}"; then
    return 0
  fi
  aws_call offsite "${classes[$i]}" s3 cp "${local_files[$i]}" \
    "s3://${PG_BACKUP_OFFSITE_R2_BUCKET}/${final_keys[$i]}" --no-progress >/dev/null || status=$?
  if [ "$status" -ne 0 ]; then
    stage_error="put ${final_keys[$i]} failed (aws exit ${status}, $(aws_error_code))"
    return 1
  fi
  remote_size_is offsite "$PG_BACKUP_OFFSITE_R2_BUCKET" "${final_keys[$i]}" "${local_sizes[$i]}"
}

for i in 0 1 2; do
  attempt=1
  until offsite_attempt "$i" "$attempt"; do
    if [ "$attempt" -ge "$attempts" ]; then
      warn "offsite attempt ${attempt}/${attempts} failed (${stage_error})"
      die "offsite upload failed after ${attempts} attempts; the primary copy is promoted"
    fi
    delay=$((retry_base * attempt * attempt))
    warn "offsite attempt ${attempt}/${attempts} failed (${stage_error}); retrying in ${delay}s"
    sleep "$delay"
    attempt=$((attempt + 1))
  done
done
log "offsite: stored ${final_dump_key} with its .sha256 and .manifest.json"

# --- 12. Remove the spool -----------------------------------------------------
rm -rf "$spool"
spool=''
if [ "$incoming_left" -ne 0 ]; then
  die "both copies are stored, but ${incoming_left} staged object(s) under pg/.incoming/ could not be deleted"
fi

# --- 13. Dead-man, success only -----------------------------------------------
# Exactly one ping, as the last call, and only after both copies verified. If
# this job fails, hangs or stops being scheduled, the ping stops and the
# monitor alerts. curl's own messages can name the URL, so only its exit code
# is reported.
if [ -n "${PG_BACKUP_DEADMAN_URL:-}" ]; then
  status=0
  curl -fsS --max-time 20 "$PG_BACKUP_DEADMAN_URL" </dev/null >/dev/null 2>&1 || status=$?
  [ "$status" -eq 0 ] || die "both copies are stored, but the dead-man ping failed (curl exit ${status})"
  log 'dead-man pinged'
else
  log 'PG_BACKUP_DEADMAN_URL unset; no dead-man ping (required in production)'
fi
log 'done'
