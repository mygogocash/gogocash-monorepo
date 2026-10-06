#!/usr/bin/env bash
set -euo pipefail
# Synthetic dump/restore round trip for the Postgres backup (issue #3023).
#
# Usage (Linux with a Docker daemon; nothing else is needed on the host):
#   docker build --file scripts/pg-backup/Dockerfile --tag pgrt-producer:local .
#   PG_IMAGE=postgres:18.N@sha256:<64 hex> PRODUCER_IMAGE=pgrt-producer:local \
#     [PGRT_RUN_ID=id] [PGRT_SUMMARY_FILE=path] \
#     bash scripts/pg-backup/synthetic-roundtrip.sh
#
# PRODUCER_IMAGE is the producer image built from this checkout, as a local
# pgrt-producer:<tag> or an image id; it is never pulled.
#
# It runs the real scripts end to end on throwaway containers and synthetic
# data only:
#   0. The producer image is checked before any database starts. Its USER is
#      not root, its entrypoint is the producer, and a networkless smoke
#      container, run as that USER, reports the pinned aws-cli, PG_IMAGE's
#      pg_dump minor, timeout(1) and the CA bundle. The baked pg-r2-backup.sh
#      and manifest.sql must hash the same as this checkout.
#   1. A source postgres container with TLS. A throwaway CA signs a server
#      certificate for DNS:pg-source, so the producer keeps
#      sslmode=verify-full; there is no insecure override.
#   2. fixtures/synthetic-seed.sql seeds it, including the backup_ro role.
#   3. A background writer container appends to public.hot_writes for the
#      whole run, so pg_dump and the manifest run under concurrent commits.
#   4. The producer runs from PRODUCER_IMAGE through its baked entrypoint, so
#      the script is the one in the image, unmodified, as backup_ro. Fake aws
#      and curl come first on PATH. The fake aws stores objects under a mounted
#      directory per bucket and refuses any call whose key pair does not belong
#      to the endpoint's account.
#   5. Assertions: exactly the 3 final keys in the primary bucket and none
#      left under pg/.incoming/; the same 3 keys, byte-identical, in the
#      offsite bucket; exactly one dead-man ping; more hot_writes rows on the
#      source now than in the manifest (otherwise the run proves nothing and
#      fails INCONCLUSIVE); the producer image's pg_dump --help lists
#      --exclude-extension.
#   6. pg-restore-verify.sh into a fresh target container must PASS with
#      --require-rows. Then the negative cases:
#        N1 one flipped byte in a dump copy: exit 3, and the target database
#           was never created;
#        N2 one tampered row count in a manifest copy: exit 6, naming only
#           that table;
#        N3 pg_trgm.control removed from the target: exit 5.
#
# Every container and the network are named pgrt-<run id>-* and removed by
# the EXIT trap with docker rm --force --volumes. No port is published: the
# source network is --internal and the target runs with --network none.
# Passwords come from openssl rand -hex 32 and reach containers only through
# --env NAME, so no value appears in any argv. Output is value-free: names,
# counts and exit codes.

log() { printf '[pgrt] %s\n' "$1"; }

summary_line() {
  if [ -n "${PGRT_SUMMARY_FILE:-}" ]; then
    printf -- '- %s\n' "$1" >>"$PGRT_SUMMARY_FILE" || true
  fi
}
pass() {
  printf 'PASS %s\n' "$1"
  summary_line "PASS $1"
}
die() {
  printf 'FAIL %s\n' "$1" >&2
  summary_line "FAIL $1"
  exit 1
}

[ "$(uname -s)" = Linux ] || die 'synthetic-roundtrip.sh runs on Linux with Docker only'
for tool in docker openssl od dd cmp find sort timeout; do
  command -v "$tool" >/dev/null 2>&1 || die "required tool not found: ${tool}"
done

image_re='^postgres:18\.[0-9]+@sha256:[0-9a-f]{64}$'
[[ ${PG_IMAGE:-} =~ $image_re ]] || die 'PG_IMAGE must be postgres:18.N@sha256:<64 lowercase hex>'
producer_re='^(pgrt-producer:[a-z0-9][a-z0-9-]{0,62}|sha256:[0-9a-f]{64})$'
[[ ${PRODUCER_IMAGE:-} =~ $producer_re ]] \
  || die 'PRODUCER_IMAGE must be a local pgrt-producer:<tag> or an image id sha256:<64 lowercase hex>'
run_id="${PGRT_RUN_ID:-local-$(date +%s)-$$}"
run_re='^[a-z0-9][a-z0-9-]{0,40}$'
[[ $run_id =~ $run_re ]] || die 'PGRT_RUN_ID must match ^[a-z0-9][a-z0-9-]{0,40}$'

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
for f in Dockerfile pg-r2-backup.sh pg-restore-verify.sh manifest.sql fixtures/synthetic-seed.sql; do
  [ -f "${script_dir}/${f}" ] || die "missing ${f}"
done
# The aws-cli version the Dockerfile pins, and the minor of PG_IMAGE
# (postgres:18.N@sha256:...), which the image's pg_dump must report.
awscli_pin="$(sed -n 's/^ARG AWSCLI_VERSION=\([0-9][0-9.]*\)$/\1/p' "${script_dir}/Dockerfile")"
[ -n "$awscli_pin" ] || die 'the Dockerfile does not pin ARG AWSCLI_VERSION'
pg_minor="${PG_IMAGE#postgres:}"
pg_minor="${pg_minor%%@*}"

prefix="pgrt-${run_id}"
net="${prefix}-net"
source_c="${prefix}-source"
writer_c="${prefix}-writer"
producer_c="${prefix}-producer"
target_c="${prefix}-target"
# The image's own client binaries, ahead of Debian's pg_wrapper in /usr/bin,
# because the producer and the writer run as the host uid without a passwd
# entry.
pg_lib=/usr/lib/postgresql/18/bin
pg_bin="${pg_lib}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
pg_share=/usr/share/postgresql/18

umask 077
work="$(mktemp -d "${TMPDIR:-/tmp}/pgrt.XXXXXX")"
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  docker ps -aq --filter "name=^${prefix}-" | xargs -r docker rm --force --volumes >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ -n "${PGRT_SUMMARY_FILE:-}" ]; then
  printf '### PG backup synthetic round trip\n\n' >>"$PGRT_SUMMARY_FILE" || true
fi

# --- 0. The producer image ---------------------------------------------------
# Value-free checks, before any database container starts. The inspect reads
# only the image's USER, entrypoint and command.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum <"$1"; else shasum -a 256 <"$1"; fi | cut -d' ' -f1
}
inspect="$(docker image inspect --format '{{.Config.User}}|{{json .Config.Entrypoint}}|{{json .Config.Cmd}}' "$PRODUCER_IMAGE")" \
  || die 'could not inspect PRODUCER_IMAGE; build it from scripts/pg-backup/Dockerfile first'
IFS='|' read -r image_user image_entrypoint image_cmd <<<"$inspect"
case "$image_user" in
  '' | 0 | 0:* | root | root:* | postgres | postgres:* | 999 | 999:*)
    die "PRODUCER_IMAGE must run as a dedicated non-root USER, not '${image_user}'" ;;
esac
[ "$image_entrypoint" = '["/opt/pg-backup/pg-r2-backup.sh"]' ] \
  || die 'PRODUCER_IMAGE entrypoint is not ["/opt/pg-backup/pg-r2-backup.sh"]'
case "$image_cmd" in
  null | '[]') ;;
  *) die 'PRODUCER_IMAGE must have an empty CMD' ;;
esac

# The smoke runs as the image's own USER, with no network, environment or
# mount, and prints versions, a uid, a yes/no and two file hashes only.
smoke_script="$(
  cat <<'EOF'
printf 'aws=%s\n' "$(aws --version 2>&1)"
printf 'pg_dump=%s\n' "$(pg_dump --version 2>&1)"
printf 'timeout=%s\n' "$(command -v timeout)"
printf 'uid=%s\n' "$(id -u)"
if test -s /etc/ssl/certs/ca-certificates.crt; then echo ca=ok; else echo ca=missing; fi
printf 'script_sha256=%s\n' "$(sha256sum /opt/pg-backup/pg-r2-backup.sh | cut -d' ' -f1)"
printf 'manifest_sha256=%s\n' "$(sha256sum /opt/pg-backup/manifest.sql | cut -d' ' -f1)"
EOF
)"
smoke="$(docker run --rm --name "${prefix}-smoke" --network none --entrypoint /bin/sh \
  "$PRODUCER_IMAGE" -c "$smoke_script")" || die 'the PRODUCER_IMAGE smoke container failed'
smoke_field() { printf '%s\n' "$smoke" | sed -n "s/^$1=//p"; }
case "$(smoke_field aws)" in
  "aws-cli/${awscli_pin} "*) ;;
  *) die "PRODUCER_IMAGE aws-cli is not the Dockerfile pin ${awscli_pin}" ;;
esac
case "$(smoke_field pg_dump)" in
  "pg_dump (PostgreSQL) ${pg_minor}" | "pg_dump (PostgreSQL) ${pg_minor} "*) ;;
  *) die "PRODUCER_IMAGE pg_dump is not PostgreSQL ${pg_minor}, the PG_IMAGE minor" ;;
esac
[ -n "$(smoke_field timeout)" ] \
  || die 'PRODUCER_IMAGE has no timeout(1), so the dump and manifest bounds would not apply'
smoke_uid="$(smoke_field uid)"
case "$smoke_uid" in
  '' | *[!0-9]* | 0 | 999) die "PRODUCER_IMAGE smoke ran as uid '${smoke_uid}', not a non-root uid" ;;
esac
[ "$(smoke_field ca)" = ok ] || die 'PRODUCER_IMAGE has no CA bundle at /etc/ssl/certs/ca-certificates.crt'
[ "$(smoke_field script_sha256)" = "$(sha256_of "${script_dir}/pg-r2-backup.sh")" ] \
  || die 'the pg-r2-backup.sh baked into PRODUCER_IMAGE differs from this checkout; rebuild the image'
[ "$(smoke_field manifest_sha256)" = "$(sha256_of "${script_dir}/manifest.sql")" ] \
  || die 'the manifest.sql baked into PRODUCER_IMAGE differs from this checkout; rebuild the image'
pass "producer image: user ${image_user}, aws-cli/${awscli_pin}, pg_dump ${pg_minor}, timeout(1), CA bundle; the baked pg-r2-backup.sh and manifest.sql match this checkout"

# --- Secrets and fixtures ----------------------------------------------------
# Random passwords for this run only. They are exported so docker can forward
# them with --env NAME; no command line ever carries a value.
PGRT_SOURCE_PASSWORD="$(openssl rand -hex 32)"
PGRT_TARGET_PASSWORD="$(openssl rand -hex 32)"
PGRT_BACKUP_RO_PASSWORD="$(openssl rand -hex 32)"
export PGRT_SOURCE_PASSWORD PGRT_TARGET_PASSWORD PGRT_BACKUP_RO_PASSWORD

# Two distinct fixture R2 accounts. The fake aws checks every call against
# these, which proves the producer never mixes the two key pairs.
export PGRT_FAKE_R2_ROOT=/r2
export PGRT_PRIMARY_ACCOUNT=pgrtprimary0000 PGRT_PRIMARY_BUCKET=pgrt-primary
PGRT_PRIMARY_SECRET="$(openssl rand -hex 16)"
PGRT_OFFSITE_SECRET="$(openssl rand -hex 16)"
export PGRT_PRIMARY_KEY_ID=pgrt-fixture-primary-key PGRT_PRIMARY_SECRET
export PGRT_OFFSITE_ACCOUNT=pgrtoffsite0000 PGRT_OFFSITE_BUCKET=pgrt-offsite
export PGRT_OFFSITE_KEY_ID=pgrt-fixture-offsite-key PGRT_OFFSITE_SECRET

mkdir -p "$work/tls" "$work/ca" "$work/fakebin" "$work/r2/_log" "$work/restore"
chmod 0755 "$work" "$work/ca" "$work/fakebin" "$work/restore"

# --- 1. Throwaway CA and the pg-source certificate ---------------------------
openssl req -x509 -new -newkey rsa:2048 -nodes -sha256 -days 1 \
  -subj '/CN=pgrt throwaway CA' \
  -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$work/tls/ca.key" -out "$work/ca/ca.crt" >/dev/null 2>&1 \
  || die 'could not create the throwaway CA'
openssl req -new -newkey rsa:2048 -nodes -sha256 -subj '/CN=pg-source' \
  -keyout "$work/tls/server.key" -out "$work/tls/server.csr" >/dev/null 2>&1 \
  || die 'could not create the server key'
printf '%s\n' 'subjectAltName=DNS:pg-source' 'basicConstraints=CA:FALSE' \
  'keyUsage=critical,digitalSignature,keyEncipherment' 'extendedKeyUsage=serverAuth' \
  >"$work/tls/server.ext"
openssl x509 -req -sha256 -days 1 -in "$work/tls/server.csr" \
  -CA "$work/ca/ca.crt" -CAkey "$work/tls/ca.key" -CAcreateserial \
  -extfile "$work/tls/server.ext" -out "$work/tls/server.crt" >/dev/null 2>&1 \
  || die 'could not sign the server certificate'
rm -f "$work/tls/ca.key" "$work/tls/server.csr"
chmod 0644 "$work/ca/ca.crt"

# The image runs as root until docker-entrypoint.sh drops to postgres, so this
# wrapper can install the key as postgres-owned 0600, which the server requires.
cat >"$work/tls/entrypoint.sh" <<'EOF'
#!/bin/sh
set -eu
install -d -o postgres -g postgres -m 0700 /etc/pgrt-tls
install -o postgres -g postgres -m 0644 /pgrt-tls/server.crt /etc/pgrt-tls/server.crt
install -o postgres -g postgres -m 0600 /pgrt-tls/server.key /etc/pgrt-tls/server.key
exec docker-entrypoint.sh "$@"
EOF
chmod 0700 "$work/tls/entrypoint.sh"

# --- Fake aws and curl for the producer --------------------------------------
cat >"$work/fakebin/aws" <<'EOF'
#!/usr/bin/env bash
# Fake aws-cli: buckets are directories under $PGRT_FAKE_R2_ROOT. It accepts
# only the calls pg-r2-backup.sh makes, and refuses a key pair that does not
# belong to the endpoint's account, any wrong bucket, and any copy, delete or
# list against the offsite account.
set -euo pipefail
endpoint='' bucket='' key='' copy_source='' query='' output=''
pos=()
while [ $# -gt 0 ]; do
  case "$1" in
    --cli-read-timeout | --cli-connect-timeout) shift 2 ;;
    --endpoint-url) endpoint="$2"; shift 2 ;;
    --bucket) bucket="$2"; shift 2 ;;
    --key) key="$2"; shift 2 ;;
    --copy-source) copy_source="$2"; shift 2 ;;
    --query) query="$2"; shift 2 ;;
    --output) output="$2"; shift 2 ;;
    --no-progress) shift ;;
    --*) printf 'fake aws: unexpected option %s\n' "$1" >&2; exit 2 ;;
    *) pos+=("$1"); shift ;;
  esac
done
case "$endpoint" in
  "https://${PGRT_PRIMARY_ACCOUNT}.r2.cloudflarestorage.com")
    side=primary want_bucket="$PGRT_PRIMARY_BUCKET"
    want_id="$PGRT_PRIMARY_KEY_ID" want_secret="$PGRT_PRIMARY_SECRET" ;;
  "https://${PGRT_OFFSITE_ACCOUNT}.r2.cloudflarestorage.com")
    side=offsite want_bucket="$PGRT_OFFSITE_BUCKET"
    want_id="$PGRT_OFFSITE_KEY_ID" want_secret="$PGRT_OFFSITE_SECRET" ;;
  *) printf 'fake aws: unknown endpoint\n' >&2; exit 2 ;;
esac
if [ "${AWS_ACCESS_KEY_ID:-}" != "$want_id" ] || [ "${AWS_SECRET_ACCESS_KEY:-}" != "$want_secret" ]; then
  printf 'fake aws: An error occurred (InvalidAccessKeyId): the key pair is not the %s account'"'"'s\n' "$side" >&2
  exit 3
fi
if [ "${AWS_DEFAULT_REGION:-}" != auto ] || [ "${AWS_REQUEST_CHECKSUM_CALCULATION:-}" != when_required ]; then
  printf 'fake aws: region or checksum settings missing\n' >&2
  exit 3
fi
root="$PGRT_FAKE_R2_ROOT"
op="${pos[0]:-} ${pos[1]:-}"
case "$op" in
  's3 cp')
    dest="${pos[3]:-}"
    bucket="${dest#s3://}"
    bucket="${bucket%%/*}"
    key="${dest#s3://*/}"
    ;;
esac
[ "$bucket" = "$want_bucket" ] || { printf 'fake aws: bucket does not belong to the %s account\n' "$side" >&2; exit 3; }
printf '%s %s %s\n' "$side" "$op" "$key" >>"$root/_log/aws.log"
case "$op" in
  's3 cp')
    mkdir -p "$(dirname "$root/$bucket/$key")"
    cp "${pos[2]}" "$root/$bucket/$key"
    ;;
  's3api head-object')
    if [ ! -f "$root/$bucket/$key" ]; then
      printf 'An error occurred (404) when calling the HeadObject operation: Not Found\n' >&2
      exit 254
    fi
    size="$(wc -c <"$root/$bucket/$key" | tr -d ' ')"
    if [ "$query" = ContentLength ] && [ "$output" = text ]; then
      printf '%s\n' "$size"
    else
      printf '{"ContentLength": %s}\n' "$size"
    fi
    ;;
  's3api copy-object')
    [ "$side" = primary ] || { printf 'fake aws: copy-object against the offsite account\n' >&2; exit 3; }
    [ "${copy_source%%/*}" = "$bucket" ] || { printf 'fake aws: cross-bucket copy\n' >&2; exit 3; }
    mkdir -p "$(dirname "$root/$bucket/$key")"
    cp "$root/$bucket/${copy_source#*/}" "$root/$bucket/$key"
    printf '{"CopyObjectResult": {}}\n'
    ;;
  's3api delete-object')
    [ "$side" = primary ] || { printf 'fake aws: delete-object against the offsite account\n' >&2; exit 3; }
    rm -f "$root/$bucket/$key"
    ;;
  *) printf 'fake aws: unexpected call %s\n' "$op" >&2; exit 2 ;;
esac
EOF
cat >"$work/fakebin/curl" <<'EOF'
#!/usr/bin/env bash
# Fake dead-man: counts pings, never records the URL.
printf 'ping\n' >>"$PGRT_FAKE_R2_ROOT/_log/curl.log"
EOF
chmod 0755 "$work/fakebin/aws" "$work/fakebin/curl"
chmod 0755 "$work/r2" "$work/r2/_log"

docker network create --internal "$net" >/dev/null || die 'could not create the docker network'

wait_ready() {
  local container="$1" i=0
  # TCP on 127.0.0.1, not the socket: the image's init-time server listens on
  # the socket only, and is restarted once initialisation finishes.
  while [ "$i" -lt 90 ]; do
    if docker exec "$container" pg_isready -q -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  die "${container#"${prefix}"-} did not become ready within 90 s"
}
src_sql() {
  docker exec "$source_c" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d synthetic -c "$1"
}

# --- 2. Source with TLS, seeded ----------------------------------------------
POSTGRES_PASSWORD="$PGRT_SOURCE_PASSWORD" docker run -d --name "$source_c" \
  --network "$net" --network-alias pg-source \
  --env POSTGRES_PASSWORD --env POSTGRES_DB=synthetic \
  --volume "$work/tls:/pgrt-tls:ro" \
  --entrypoint /pgrt-tls/entrypoint.sh \
  "$PG_IMAGE" postgres -c ssl=on \
  -c ssl_cert_file=/etc/pgrt-tls/server.crt -c ssl_key_file=/etc/pgrt-tls/server.key \
  >/dev/null || die 'could not start the source container'
wait_ready "$source_c"
docker exec -i --env PGRT_BACKUP_RO_PASSWORD "$source_c" \
  psql -X -q -v ON_ERROR_STOP=1 -U postgres -d synthetic -f - \
  <"${script_dir}/fixtures/synthetic-seed.sql" >/dev/null \
  || die 'the synthetic seed failed'
log 'source seeded'

# --- 3. Background writer ----------------------------------------------------
# One session commits a row every few milliseconds until it is terminated.
PGPASSWORD="$PGRT_SOURCE_PASSWORD" docker run -d --name "$writer_c" \
  --network "$net" --user "$(id -u):$(id -g)" \
  --env PGPASSWORD --env PGAPPNAME=pgrt-writer --env HOME=/tmp \
  --volume "$work/ca:/pgrt-ca:ro" \
  --entrypoint "${pg_lib}/psql" "$PG_IMAGE" -X -q -v ON_ERROR_STOP=1 \
  'host=pg-source port=5432 dbname=synthetic user=postgres sslmode=verify-full sslrootcert=/pgrt-ca/ca.crt' \
  -c "DO \$\$ BEGIN LOOP INSERT INTO public.hot_writes (source) VALUES ('writer'); COMMIT; PERFORM pg_sleep(0.005); END LOOP; END \$\$" \
  >/dev/null || die 'could not start the writer container'
i=0
until [ "$(src_sql "SELECT count(*) FROM public.hot_writes WHERE source = 'writer'")" -ge 20 ]; do
  i=$((i + 1))
  [ "$i" -lt 60 ] || die 'the background writer did not commit 20 rows within 30 s'
  sleep 0.5
done
log 'background writer is committing'

# --- 4. Producer, unmodified, as backup_ro -----------------------------------
# PRODUCER_IMAGE through its baked entrypoint: the script that runs is the one
# in the image, with no argument and no script mount. It runs as the host uid
# rather than the image's USER, so the host can read and remove what the fake
# R2 writes under its umask 077; step 0 ran the image as its own USER.
PG_BACKUP_DATABASE_URL='postgresql://backup_ro@pg-source:5432/synthetic?sslmode=verify-full&sslrootcert=/pgrt-ca/ca.crt' \
PG_BACKUP_DATABASE_PASSWORD="$PGRT_BACKUP_RO_PASSWORD" \
PG_BACKUP_R2_ACCOUNT_ID="$PGRT_PRIMARY_ACCOUNT" \
PG_BACKUP_R2_ACCESS_KEY_ID="$PGRT_PRIMARY_KEY_ID" \
PG_BACKUP_R2_SECRET_ACCESS_KEY="$PGRT_PRIMARY_SECRET" \
PG_BACKUP_R2_BUCKET="$PGRT_PRIMARY_BUCKET" \
PG_BACKUP_OFFSITE_R2_ACCOUNT_ID="$PGRT_OFFSITE_ACCOUNT" \
PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID="$PGRT_OFFSITE_KEY_ID" \
PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY="$PGRT_OFFSITE_SECRET" \
PG_BACKUP_OFFSITE_R2_BUCKET="$PGRT_OFFSITE_BUCKET" \
PG_BACKUP_DEADMAN_URL='https://deadman.invalid/pgrt-synthetic' \
PG_BACKUP_LABEL=pgrt-synthetic \
PG_BACKUP_RETRY_BASE_SECONDS=0 \
  timeout 600 docker run --rm --name "$producer_c" \
  --network "$net" --user "$(id -u):$(id -g)" \
  --env HOME=/tmp --env "PATH=/pgrt-fakebin:${pg_bin}" \
  --env PG_BACKUP_DATABASE_URL --env PG_BACKUP_DATABASE_PASSWORD \
  --env PG_BACKUP_R2_ACCOUNT_ID --env PG_BACKUP_R2_ACCESS_KEY_ID \
  --env PG_BACKUP_R2_SECRET_ACCESS_KEY --env PG_BACKUP_R2_BUCKET \
  --env PG_BACKUP_OFFSITE_R2_ACCOUNT_ID --env PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID \
  --env PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY --env PG_BACKUP_OFFSITE_R2_BUCKET \
  --env PG_BACKUP_DEADMAN_URL --env PG_BACKUP_LABEL --env PG_BACKUP_RETRY_BASE_SECONDS \
  --env PGRT_FAKE_R2_ROOT \
  --env PGRT_PRIMARY_ACCOUNT --env PGRT_PRIMARY_BUCKET --env PGRT_PRIMARY_KEY_ID --env PGRT_PRIMARY_SECRET \
  --env PGRT_OFFSITE_ACCOUNT --env PGRT_OFFSITE_BUCKET --env PGRT_OFFSITE_KEY_ID --env PGRT_OFFSITE_SECRET \
  --volume "$work/fakebin:/pgrt-fakebin:ro" \
  --volume "$work/ca:/pgrt-ca:ro" \
  --volume "$work/r2:/r2" \
  "$PRODUCER_IMAGE" \
  >"$work/producer.out" 2>"$work/producer.err" && producer_status=0 || producer_status=$?
# The producer's own output is value-free by contract, so it is shown as is.
sed 's/^/[producer] /' "$work/producer.out" "$work/producer.err"
[ "$producer_status" -eq 0 ] || die "pg-r2-backup.sh exited ${producer_status}"

# --- Stop the writer ---------------------------------------------------------
src_sql "SELECT count(*) FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'pgrt-writer') AS t" >/dev/null
docker rm --force --volumes "$writer_c" >/dev/null 2>&1 || true

# --- 5. Producer assertions --------------------------------------------------
list_objects() {
  if [ -d "$work/r2/$1" ]; then
    (cd "$work/r2/$1" && find . -type f | sed 's|^\./||' | sort)
  fi
}
primary_objects="$(list_objects "$PGRT_PRIMARY_BUCKET")"
offsite_objects="$(list_objects "$PGRT_OFFSITE_BUCKET")"
dump_key="$(printf '%s\n' "$primary_objects" | grep -E '^pg/pgrt-synthetic-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.dump$' || true)"
[ -n "$dump_key" ] && [ "$(printf '%s\n' "$dump_key" | wc -l)" -eq 1 ] \
  || die 'the primary bucket does not hold exactly one final dump key'
expected="$(printf '%s\n' "$dump_key" "${dump_key}.manifest.json" "${dump_key}.sha256" | sort)"
[ "$primary_objects" = "$expected" ] \
  || die "the primary bucket holds $(printf '%s\n' "$primary_objects" | grep -c .) objects, not exactly the 3 final keys"
[ "$offsite_objects" = "$expected" ] \
  || die "the offsite bucket holds $(printf '%s\n' "$offsite_objects" | grep -c .) objects, not exactly the 3 final keys"
for suffix in '' .sha256 .manifest.json; do
  cmp -s "$work/r2/$PGRT_PRIMARY_BUCKET/${dump_key}${suffix}" "$work/r2/$PGRT_OFFSITE_BUCKET/${dump_key}${suffix}" \
    || die "the offsite copy of the ${suffix:-.dump} object differs from the primary"
done
if grep -Eq '^offsite s3api (copy-object|delete-object)' "$work/r2/_log/aws.log"; then
  die 'the producer copied or deleted in the offsite bucket'
fi
pass 'producer: exit 0; primary holds exactly the 3 final keys and nothing under pg/.incoming/; offsite holds the same 3 keys, byte-identical'
pings="$(grep -c . "$work/r2/_log/curl.log" 2>/dev/null || true)"
[ "${pings:-0}" -eq 1 ] || die "expected exactly 1 dead-man ping, saw ${pings:-0}"
pass 'dead-man: exactly 1 ping, after both copies'

manifest_file="$work/r2/$PGRT_PRIMARY_BUCKET/${dump_key}.manifest.json"
manifest_hot="$(sed -n 's/^{"kind":"table","schema":"public","table":"hot_writes","rows":\([0-9][0-9]*\),.*/\1/p' "$manifest_file")"
[ -n "$manifest_hot" ] || die 'the manifest has no public.hot_writes line'
source_hot="$(src_sql 'SELECT count(*) FROM public.hot_writes')"
if [ "$source_hot" -le "$manifest_hot" ]; then
  die "INCONCLUSIVE: hot_writes source_rows_after=${source_hot} is not above manifest_rows=${manifest_hot}; no write landed after the snapshot"
fi
pass "concurrent writes: public.hot_writes manifest_rows=${manifest_hot} source_rows_after=${source_hot}"

# Captured first: grep -q closing the pipe early would fail the pipeline.
pg_dump_help="$(docker run --rm --name "${prefix}-help" --network none --entrypoint "${pg_lib}/pg_dump" "$PRODUCER_IMAGE" --help)" \
  || die 'pg_dump --help failed in PRODUCER_IMAGE'
case "$pg_dump_help" in
  *--exclude-extension*) ;;
  *) die 'pg_dump --help in PRODUCER_IMAGE does not list --exclude-extension' ;;
esac
pass 'pg_dump --help lists --exclude-extension'

# --- 6. Restore and verify ---------------------------------------------------
cp "$work/r2/$PGRT_PRIMARY_BUCKET/${dump_key}" "$work/restore/backup.dump"
cp "$work/r2/$PGRT_PRIMARY_BUCKET/${dump_key}.sha256" "$work/restore/backup.dump.sha256"
cp "$manifest_file" "$work/restore/backup.dump.manifest.json"
chmod 0644 "$work/restore/"*

POSTGRES_PASSWORD="$PGRT_TARGET_PASSWORD" docker run -d --name "$target_c" \
  --network none --env POSTGRES_PASSWORD \
  --volume "$work/restore:/work:ro" --volume "${script_dir}:/pgb:ro" \
  "$PG_IMAGE" >/dev/null || die 'could not start the target container'
wait_ready "$target_c"

# verify <target-db> <dump> <manifest>: runs the verifier as the drill does,
# over the target's local socket. Sets verify_status and verify_output.
verify() {
  verify_status=0
  verify_output="$(docker exec --env PGHOST=/var/run/postgresql --env PGUSER=postgres "$target_c" \
    bash /pgb/pg-restore-verify.sh --dump "/work/$2" --sha256 /work/backup.dump.sha256 \
    --manifest "/work/$3" --target-db "$1" --require-rows --summary /tmp/pgrt-verify-summary 2>&1)" \
    || verify_status=$?
}
target_sql() {
  docker exec "$target_c" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d postgres -c "$1"
}

verify restore_verify backup.dump backup.dump.manifest.json
printf '%s\n' "$verify_output" | sed 's/^/[verify] /'
[ "$verify_status" -eq 0 ] || die "pg-restore-verify.sh exited ${verify_status} on the untouched archive"
pass_line="$(printf '%s\n' "$verify_output" | grep -E '^PASS tables=[0-9]+ rows=[0-9]+$' || true)"
[ -n "$pass_line" ] || die 'pg-restore-verify.sh did not print PASS tables=N rows=M'
docker exec "$target_c" grep -qx 'result=PASS' /tmp/pgrt-verify-summary \
  || die 'the --summary file does not record result=PASS'
pass "restore-verify into a fresh target: ${pass_line#PASS }"

# N1: one flipped byte in a copy of the dump.
cp "$work/restore/backup.dump" "$work/restore/n1.dump"
size="$(wc -c <"$work/restore/n1.dump" | tr -d ' ')"
offset=$((size / 2))
byte="$(od -An -tu1 -j "$offset" -N1 "$work/restore/n1.dump" | tr -d ' ')"
# shellcheck disable=SC2059 # the format is an octal escape built on purpose
printf "$(printf '\\%03o' $(((byte + 1) % 256)))" \
  | dd of="$work/restore/n1.dump" bs=1 seek="$offset" count=1 conv=notrunc status=none
chmod 0644 "$work/restore/n1.dump"
! cmp -s "$work/restore/backup.dump" "$work/restore/n1.dump" || die 'N1: the byte flip did not change the copy'
verify restore_n1 n1.dump backup.dump.manifest.json
[ "$verify_status" -eq 3 ] || die "N1: a flipped dump byte exited ${verify_status}, expected 3"
[ "$(target_sql "SELECT count(*) FROM pg_database WHERE datname = 'restore_n1'")" = 0 ] \
  || die 'N1: the target database was created despite the checksum failure'
pass 'N1 flipped dump byte: exit 3, restore_n1 never created'

# N2: one tampered row count in a copy of the manifest.
orders_rows="$(sed -n 's/^{"kind":"table","schema":"billing","table":"orders","rows":\([0-9][0-9]*\),.*/\1/p' "$work/restore/backup.dump.manifest.json")"
[ -n "$orders_rows" ] || die 'N2: the manifest has no billing.orders line'
tampered=$((orders_rows + 1))
sed "s/^\\({\"kind\":\"table\",\"schema\":\"billing\",\"table\":\"orders\",\"rows\":\\)${orders_rows},/\\1${tampered},/" \
  "$work/restore/backup.dump.manifest.json" >"$work/restore/n2.manifest.json"
chmod 0644 "$work/restore/n2.manifest.json"
verify restore_n2 backup.dump n2.manifest.json
[ "$verify_status" -eq 6 ] || die "N2: a tampered row count exited ${verify_status}, expected 6"
diff_lines="$(printf '%s\n' "$verify_output" | grep -E '^(MISMATCH|MISSING|EXTRA) ' || true)"
[ "$diff_lines" = "MISMATCH billing.orders rows source=${tampered} restored=${orders_rows}" ] \
  || die 'N2: the verifier did not name exactly billing.orders and its two counts'
pass 'N2 tampered manifest row count: exit 6, only billing.orders named'

# N3: an extension the dump needs is missing from the target.
# The file must exist first, or the case would prove nothing.
docker exec --env "PGRT_CONTROL=${pg_share}/extension/pg_trgm.control" "$target_c" \
  sh -c 'test -f "$PGRT_CONTROL" && rm "$PGRT_CONTROL" && test ! -e "$PGRT_CONTROL"' \
  || die 'N3: could not remove pg_trgm.control from the target'
verify restore_n3 backup.dump backup.dump.manifest.json
[ "$verify_status" -eq 5 ] || die "N3: a missing extension exited ${verify_status}, expected 5"
pass 'N3 missing pg_trgm.control: pg_restore --exit-on-error, exit 5'

log 'all synthetic round-trip checks passed'
