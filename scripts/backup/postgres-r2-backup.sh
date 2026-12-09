#!/usr/bin/env bash
# Offsite disaster-recovery backup: Neon PostgreSQL 19 -> Cloudflare R2 (AES-256-GCM encrypted).
#
# Required env for --dump (set in Railway / secret store, never in repo):
#   POSTGRES_BACKUP_URI                  Source Postgres URI (never printed)
#   POSTGRES_BACKUP_KEY                  32-byte encryption key (64 hex or base64; never printed)
#   POSTGRES_BACKUP_R2_ACCOUNT_ID        Cloudflare account id
#   POSTGRES_BACKUP_R2_ACCESS_KEY_ID     R2 access key scoped to private backup bucket
#   POSTGRES_BACKUP_R2_SECRET_ACCESS_KEY R2 secret for that key
#   POSTGRES_BACKUP_R2_BUCKET            Private bucket, e.g. gogocash-pg-backups
#
# Optional:
#   BACKUP_DEADMAN_URL                   Dead-man ping URL (hit on success only)
#   BACKUP_LABEL                         Object prefix label (default: neon)
#   POSTGRES_BACKUP_LOCAL_DIR            Optional local directory for --check-freshness
set +x
set -euo pipefail
umask 077

log() { printf '[pg-backup] %s\n' "$1"; }
err() { printf '[pg-backup] ERROR: %s\n' "$1" >&2; }
die() { printf '[pg-backup] ERROR: %s\n' "$1" >&2; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DRILL_SCRIPT="${SCRIPT_DIR}/postgres-restore-drill.mjs"

mode=""
max_age_hours="26"
enc_path=""

for arg in "$@"; do
  case "$arg" in
    --selftest)
      mode="selftest"
      ;;
    --dump)
      mode="dump"
      ;;
    --check-freshness)
      mode="check-freshness"
      ;;
    --max-age-hours=*)
      max_age_hours="${arg#--max-age-hours=}"
      ;;
    --enc-path=*)
      enc_path="${arg#--enc-path=}"
      ;;
    *)
      die "unknown argument: $arg"
      ;;
  esac
done

[ -n "$mode" ] || die "usage: postgres-r2-backup.sh [--selftest | --dump | --check-freshness --max-age-hours=26 --enc-path=...]"

case "$max_age_hours" in
  ''|*[!0-9]*)
    die "max-age-hours must be an integer"
    ;;
esac

if [ "$mode" = "selftest" ]; then
  log "selftest ok (mode=selftest max_age_hours=${max_age_hours})"
  exit 0
fi

if [ "$mode" = "check-freshness" ]; then
  [ -n "$enc_path" ] || die "MISSING_BACKUP: --enc-path is required for --check-freshness"
  node "$DRILL_SCRIPT" --verify-freshness --enc-path="$enc_path" --max-age-hours="$max_age_hours"
  log "freshness check passed"
  exit 0
fi

# --dump mode: require credentials and R2 target without ever printing them.
for name in \
  POSTGRES_BACKUP_URI \
  POSTGRES_BACKUP_KEY \
  POSTGRES_BACKUP_R2_ACCOUNT_ID \
  POSTGRES_BACKUP_R2_ACCESS_KEY_ID \
  POSTGRES_BACKUP_R2_SECRET_ACCESS_KEY \
  POSTGRES_BACKUP_R2_BUCKET
do
  [ -n "${!name:-}" ] || die "missing required env: $name"
done

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/.gogocash-pg-backup.XXXXXX")"
chmod 700 "$work_dir"
cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT INT TERM

label="${BACKUP_LABEL:-neon}"
stamp="$(date -u +%Y-%m-%dT%H%M%SZ)"
backup_name="${label}-${stamp}"

log "creating AES-256-GCM encrypted pg_dump (${backup_name})"
node "$DRILL_SCRIPT" --create-dump --output-dir="$work_dir" --backup-name="$backup_name" >/dev/null

enc_file="${work_dir}/${backup_name}.dump.enc"
sha_file="${enc_file}.sha256"
meta_file="${enc_file}.meta.json"

endpoint="https://${POSTGRES_BACKUP_R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
export AWS_ACCESS_KEY_ID="$POSTGRES_BACKUP_R2_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$POSTGRES_BACKUP_R2_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION="auto"

for artifact in "$enc_file" "$sha_file" "$meta_file"; do
  key="postgres/$(basename "$artifact")"
  log "uploading ${key} to private R2 bucket"
  aws s3 cp "$artifact" "s3://${POSTGRES_BACKUP_R2_BUCKET}/${key}" --endpoint-url "$endpoint" --only-show-errors
done

if [ -n "${BACKUP_DEADMAN_URL:-}" ]; then
  curl -fsS --max-time 15 "$BACKUP_DEADMAN_URL" >/dev/null || log "WARN: deadman ping failed"
fi

log "encrypted Postgres backup complete (${backup_name})"
