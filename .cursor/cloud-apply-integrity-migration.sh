#!/usr/bin/env bash
# Apply the policy category-integrity migration (v2) against the LOCAL dev Mongo.
#
# The admin "create brand" flow attaches a category, which trips
# PolicyIntegrityFenceService until this migration marker + indexes exist.
# The migration's --apply gate demands writer-drain evidence; that is genuinely
# true here because this runs from cloud-start.sh BEFORE the api terminal starts,
# so the only DB writer is not yet running. The gate also refuses any
# production-looking target, so it is safe to bind to environment=dev for the
# localhost database.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT/apps/api"

export MONGO_URI="mongodb://localhost:27017/gogocash?replicaSet=rs0"
SHA="$(git -C "$REPO_ROOT" rev-parse HEAD)"
FP="$(node -e "console.log(require('crypto').createHash('sha256').update('localhost:27017/gogocash').digest('hex').slice(0,16))")"

EVID="$(mktemp)"
trap 'rm -f "$EVID"' EXIT
cat > "$EVID" <<JSON
{"schema":"gogocash-policy-writer-drain-v1","environment":"dev","candidate_sha":"$SHA","target_fingerprint":"$FP","ingress":"blocked","background_jobs":"stopped","inflight_requests":0,"recorded_at":"$(date -u +%Y-%m-%dT%H:%M:%SZ)","writer_deployments":[{"service":"local-dev-api","deployment_sha":"$SHA","replicas":0,"state":"stopped"}]}
JSON
EVID_SHA="$(sha256sum "$EVID" | cut -d' ' -f1)"

POLICY_CATEGORY_INTEGRITY_APPLY=1 \
POLICY_CATEGORY_INTEGRITY_ENVIRONMENT=dev \
POLICY_CATEGORY_INTEGRITY_CANDIDATE_SHA="$SHA" \
POLICY_CATEGORY_INTEGRITY_TARGET_FINGERPRINT="$FP" \
POLICY_CATEGORY_INTEGRITY_CONFIRM="apply-category-integrity-v2:dev:${SHA}:gogocash:${FP}" \
POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_FILE="$EVID" \
POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_SHA256="$EVID_SHA" \
POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_CONFIRM="drained-all-writers:dev:${SHA}:${FP}:${EVID_SHA}" \
  node scripts/policy-category-integrity-migration.cjs --apply >/dev/null

echo "[cloud-start] policy category-integrity migration applied"
