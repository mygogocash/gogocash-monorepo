#!/usr/bin/env bash
# One-time physical-recovery proof for the immutable pre-oplog Railway archive.
# Run through `railway run` on the mongo-backup service so credentials remain in
# the process environment and never enter a file, shell history, or command log.
set -euo pipefail

archive_key="${1:-mongo/railway-2026-07-28T044029Z.archive.gz}"
expected_size=194561472
expected_sha=c64cf53b98d1e79b84eaa73970b494de999b2a64ea33b9cc623c6b3830c7693e
restore_port="${RESTORE_PROOF_PORT:-27099}"

case "$archive_key" in
  mongo/railway-2026-07-28T044029Z.archive.gz) ;;
  *)
    printf '[restore-proof] ERROR: this proof is pinned to the audited immutable archive\n' >&2
    exit 1
    ;;
esac

missing=0
for name in \
  MONGO_BACKUP_R2_ACCOUNT_ID \
  MONGO_BACKUP_R2_ACCESS_KEY_ID \
  MONGO_BACKUP_R2_SECRET_ACCESS_KEY \
  MONGO_BACKUP_R2_BUCKET
do
  if [ -z "${!name:-}" ]; then
    printf '[restore-proof] ERROR: missing required env: %s\n' "$name" >&2
    missing=1
  fi
done
[ "$missing" -eq 0 ] || exit 1

case "$restore_port" in
  ''|*[!0-9]*)
    printf '[restore-proof] ERROR: RESTORE_PROOF_PORT must be numeric\n' >&2
    exit 1
    ;;
esac

repo_root="$(git rev-parse --show-toplevel)"
restore_parent="$(dirname "$repo_root")"
work_dir="$(mktemp -d "${restore_parent}/.gogocash-restore-proof.XXXXXX")"
work_dir="$(cd "$work_dir" && pwd -P)"
chmod 700 "$work_dir"
archive_path="$work_dir/backup.archive.gz"
restore_log="$work_dir/restore.log"
container_name="gogocash-restore-proof-$$"

cleanup() {
  cleanup_exit=$?
  trap - EXIT INT TERM
  docker rm -f "$container_name" >/dev/null 2>&1 || true
  if [ -f "$archive_path" ]; then
    chmod 600 "$archive_path" || true
    rm -f "$archive_path"
  fi
  [ ! -f "$restore_log" ] || rm -f "$restore_log"
  rmdir "$work_dir" 2>/dev/null || true
  exit "$cleanup_exit"
}
trap cleanup EXIT INT TERM

if docker ps -a --format '{{.Names}}' | grep -Fxq "$container_name"; then
  printf '[restore-proof] ERROR: generated container name already exists\n' >&2
  exit 1
fi
if command -v lsof >/dev/null && lsof -nP -iTCP:"$restore_port" -sTCP:LISTEN >/dev/null 2>&1; then
  printf '[restore-proof] ERROR: port %s is already in use\n' "$restore_port" >&2
  exit 1
fi

export AWS_ACCESS_KEY_ID="$MONGO_BACKUP_R2_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$MONGO_BACKUP_R2_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION=auto
endpoint="https://${MONGO_BACKUP_R2_ACCOUNT_ID}.r2.cloudflarestorage.com"

printf '[restore-proof] downloading immutable archive into private temp storage\n'
docker run --rm \
  --env AWS_ACCESS_KEY_ID \
  --env AWS_SECRET_ACCESS_KEY \
  --env AWS_DEFAULT_REGION \
  --volume "$work_dir:/work" \
  amazon/aws-cli:2.31.15 \
  s3 cp \
  "s3://${MONGO_BACKUP_R2_BUCKET}/${archive_key}" \
  /work/backup.archive.gz \
  --endpoint-url "$endpoint" \
  --no-progress
chmod 600 "$archive_path"

actual_size="$(wc -c < "$archive_path" | tr -d ' ')"
if [ "$actual_size" -ne "$expected_size" ]; then
  printf '[restore-proof] ERROR: archive size=%s expected=%s\n' "$actual_size" "$expected_size" >&2
  exit 1
fi
archive_sha="$(shasum -a 256 "$archive_path" | awk '{print $1}')"
if [ "$archive_sha" != "$expected_sha" ]; then
  printf '[restore-proof] ERROR: archive SHA-256 does not match audited receipt\n' >&2
  exit 1
fi
printf '[restore-proof] archive=%s bytes=%s sha256=%s\n' \
  "$archive_key" "$actual_size" "$archive_sha"

docker run -d \
  --name "$container_name" \
  --publish "127.0.0.1:${restore_port}:27017" \
  mongo:8.3.7 >/dev/null

ready=0
for _ in $(seq 1 30); do
  if docker exec "$container_name" \
    mongosh --quiet --eval 'db.runCommand({ ping: 1 }).ok' localhost:27017 \
    | grep -Fxq 1; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" -ne 1 ]; then
  printf '[restore-proof] ERROR: throwaway Mongo did not become ready\n' >&2
  exit 1
fi

set +e
mongorestore \
  --uri="mongodb://127.0.0.1:${restore_port}" \
  --gzip \
  --archive="$archive_path" \
  --stopOnError \
  >"$restore_log" 2>&1
restore_exit=$?
set -e
if [ "$restore_exit" -ne 0 ]; then
  printf '[restore-proof] ERROR: mongorestore exited %s\n' "$restore_exit" >&2
  tail -80 "$restore_log" >&2
  exit "$restore_exit"
fi

restored="$(
  grep -oE '[0-9]+ document\(s\) restored successfully' "$restore_log" \
    | grep -oE '^[0-9]+' | tail -1
)"
failed="$(
  grep -oE '[0-9]+ document\(s\) failed to restore' "$restore_log" \
    | grep -oE '^[0-9]+' | tail -1
)"
restored="${restored:-0}"
failed="${failed:-0}"
if [ "$failed" -ne 0 ] || [ "$restored" -lt 1 ]; then
  printf '[restore-proof] ERROR: restored=%s failed=%s\n' "$restored" "$failed" >&2
  exit 1
fi

counts="$(
  docker exec "$container_name" \
    mongosh "mongodb://localhost:27017/gogocash" --quiet --eval '
      const expected = {
        users: 760,
        conversions: 47696,
        usermycashbacks: 1410613,
        points: 16891,
        offers: 262,
        withdraws: 96,
      };
      const rows = [];
      for (const [name, wanted] of Object.entries(expected)) {
        const actual = db.getCollection(name).countDocuments({});
        if (actual !== wanted) {
          print(`COUNT_MISMATCH ${name} actual=${actual} expected=${wanted}`);
          quit(1);
        }
        rows.push(`${name}=${actual}`);
      }
      const offer = db.offers.findOne(
        {},
        { _id: 0, offer_id: 1, offer_name: 1 },
      );
      if (
        !offer ||
        !["string", "number"].includes(typeof offer.offer_id) ||
        typeof offer.offer_name !== "string"
      ) {
        print("INVALID offers schema");
        quit(1);
      }
      print(rows.join(" "));
    '
)"

printf '[restore-proof] restored=%s failed=%s %s\n' "$restored" "$failed" "$counts"
printf '[restore-proof] offer_schema=pass document_values_printed=false\n'
printf '[restore-proof] physical_recovery_only=true point_in_time_consistency=false\n'
