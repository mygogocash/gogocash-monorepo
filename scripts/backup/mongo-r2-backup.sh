#!/usr/bin/env bash
# Offsite disaster-recovery backup: MongoDB -> Cloudflare R2.
#
# Ported from .github/workflows/mongo-r2-backup.yml (deleted 2026-07-25 with the
# rest of GitHub Actions; original recoverable at commit e80ee652). Runs as a
# Railway cron service instead of an Actions schedule.
#
# Volume snapshots protect against volume loss. THIS protects against losing the
# whole project or region — a different failure, and the only one with no other
# cover.
#
# Required env (set in the Railway dashboard, never in this repo):
#   MONGO_BACKUP_URI      URI for a DEDICATED READ-ONLY backup user
#                         (role: readAnyDatabase). NEVER the root user.
#   R2_ACCOUNT_ID         Cloudflare account id (the R2 endpoint subdomain).
#   R2_ACCESS_KEY_ID      R2 access key with write access to the bucket.
#   R2_SECRET_ACCESS_KEY  R2 secret.
#   R2_BUCKET             e.g. gogocash-mongo-backups
# Optional:
#   BACKUP_DEADMAN_URL    healthchecks.io ping URL. Hit on SUCCESS ONLY, so a
#                         silent failure trips the alarm.
#   BACKUP_RETENTION_DAYS Prune archives older than N days after a good upload.
#   BACKUP_LABEL          Prefix for the object key. Default: gogocash.
set -euo pipefail

log() { printf '[backup] %s\n' "$1" >&2; }
die() { printf '[backup] ERROR: %s\n' "$1" >&2; exit 1; }

# --- 1. Guard -----------------------------------------------------------------
missing=0
for v in MONGO_BACKUP_URI R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET; do
  if [ -z "${!v:-}" ]; then
    printf '[backup] ERROR: missing required env: %s\n' "$v" >&2
    missing=1
  fi
done
[ "$missing" -eq 0 ] || die 'refusing to run with missing configuration'

export AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
export AWS_DEFAULT_REGION=auto   # R2 ignores region; the aws cli demands one

label="${BACKUP_LABEL:-gogocash}"
stamp="$(date -u +%Y-%m-%dT%H%M%SZ)"
key="mongo/${label}-${stamp}.archive.gz"
endpoint="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"

# --- 2. Dump -> gzip -> R2, streamed ------------------------------------------
# Nothing hits local disk, so no PII sits in a container layer. `set -o pipefail`
# means a mongodump failure fails the script even though it is upstream of the pipe.
log "dumping to s3://${R2_BUCKET}/${key}"
mongodump --uri="$MONGO_BACKUP_URI" --gzip --archive \
  | aws s3 cp - "s3://${R2_BUCKET}/${key}" --endpoint-url "$endpoint" --no-progress

# --- 3. Verify ----------------------------------------------------------------
# An upload that "succeeded" with a truncated body is the failure mode that
# matters — it looks green and restores nothing.
size="$(aws s3api head-object \
  --bucket "$R2_BUCKET" --key "$key" \
  --endpoint-url "$endpoint" \
  --query 'ContentLength' --output text)"

log "uploaded ${size} bytes"
if [ -z "$size" ] || [ "$size" = "None" ] || [ "$size" -lt 1024 ]; then
  die "backup object missing or suspiciously small (${size} bytes)"
fi

# --- 4. Prune (opt-in) --------------------------------------------------------
if [ -n "${BACKUP_RETENTION_DAYS:-}" ]; then
  cutoff="$(date -u -d "-${BACKUP_RETENTION_DAYS} days" +%s)"
  log "pruning archives older than ${BACKUP_RETENTION_DAYS} days"
  aws s3 ls "s3://${R2_BUCKET}/mongo/" --endpoint-url "$endpoint" \
    | while read -r d t _ name; do
        ts="$(date -u -d "$d $t" +%s 2>/dev/null || echo 0)"
        if [ "$ts" -gt 0 ] && [ "$ts" -lt "$cutoff" ]; then
          log "pruning $name"
          aws s3 rm "s3://${R2_BUCKET}/mongo/${name}" --endpoint-url "$endpoint"
        fi
      done
else
  log 'BACKUP_RETENTION_DAYS unset — keeping all archives'
fi

# --- 5. Dead-man's switch, success only ---------------------------------------
# Pinged ONLY on success. If this job dies, stops being scheduled, or silently
# stops running, the ping stops and the monitor alerts. A backup nobody is
# watching is a backup nobody knows is broken.
if [ -n "${BACKUP_DEADMAN_URL:-}" ]; then
  curl -fsS --max-time 20 "$BACKUP_DEADMAN_URL" >/dev/null && log 'deadman pinged'
else
  log 'BACKUP_DEADMAN_URL unset — no dead-man switch. Strongly recommended.'
fi

log 'done'
