#!/usr/bin/env bash
# Cursor Cloud Agent — start phase for the GoGoCash monorepo.
#
# Per-boot, idempotent reconciliation of local infrastructure: a single-node
# MongoDB replica set, a MinIO object store with a public media bucket, a seeded
# throwaway admin, and the policy category-integrity migration. Must return; the
# three dev servers run as `terminals` (see .cursor/environment.json).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

log() { printf '[cloud-start] %s\n' "$*"; }

# Ensure the repo Node (.nvmrc) is on PATH (beats the /exec-daemon v22 shadow).
NODE_VERSION="$(tr -dc '0-9' < "$REPO_ROOT/.nvmrc" 2>/dev/null || true)"
NODE_VERSION="${NODE_VERSION:-26}"
export NVM_DIR="$HOME/.nvm"
# shellcheck disable=SC1091
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && nvm use "$NODE_VERSION" >/dev/null 2>&1 || true
export PATH="$(dirname "$(nvm which "$NODE_VERSION" 2>/dev/null)" 2>/dev/null):$HOME/minio-bin:$PATH"

# ── Lockfile drift → npm ci ───────────────────────────────────────────────────
# Snapshots run npm ci only in cloud-install.sh. When package-lock.json moves
# after the snapshot was built, knip/expo/turbo in node_modules go stale and
# pre-push fails for the wrong reason (agents then use --no-verify). Reconcile
# only when the lockfile hash differs from node_modules/.lock-hash.
LOCK_HASH="$(sha256sum "$REPO_ROOT/package-lock.json" | awk '{print $1}')"
STAMP_FILE="$REPO_ROOT/node_modules/.lock-hash"
STAMP_HASH=""
if [ -f "$STAMP_FILE" ]; then
  STAMP_HASH="$(tr -d '[:space:]' < "$STAMP_FILE" || true)"
fi
if [ ! -d "$REPO_ROOT/node_modules" ] || [ "$STAMP_HASH" != "$LOCK_HASH" ]; then
  log "package-lock.json drifted from node_modules/.lock-hash — running npm ci"
  npm ci
  mkdir -p "$REPO_ROOT/node_modules"
  printf '%s\n' "$LOCK_HASH" > "$STAMP_FILE"
  log "wrote node_modules/.lock-hash"
else
  log "lockfile stamp matches — skip npm ci"
fi

MONGO_URI_LOCAL="mongodb://localhost:27017/gogocash?replicaSet=rs0"

# ── MongoDB single-node replica set ───────────────────────────────────────────
mkdir -p "$HOME/gogocash-mongo-data"
if ! pgrep -x mongod >/dev/null 2>&1; then
  log "starting mongod (replica set rs0)"
  mongod --replSet rs0 --dbpath "$HOME/gogocash-mongo-data" \
    --bind_ip 127.0.0.1 --port 27017 --fork \
    --logpath "$HOME/gogocash-mongo-data/mongod.log"
fi
for _ in $(seq 1 30); do
  mongosh --quiet --eval 'db.runCommand({ping:1})' >/dev/null 2>&1 && break
  sleep 1
done
# rs.initiate is a one-time op; on a restored data dir it errors "already
# initialized", which is fine.
mongosh --quiet --eval 'try{rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})}catch(e){}' >/dev/null 2>&1 || true
for _ in $(seq 1 30); do
  [ "$(mongosh --quiet --eval 'rs.status().myState' 2>/dev/null)" = "1" ] && break
  sleep 1
done
log "mongod ready (PRIMARY)"

# ── MinIO + public media bucket ───────────────────────────────────────────────
mkdir -p "$HOME/minio-data"
if ! pgrep -x minio >/dev/null 2>&1; then
  log "starting MinIO on :9000"
  MINIO_ROOT_USER=minioadmin MINIO_ROOT_PASSWORD=minioadmin \
    nohup "$HOME/minio-bin/minio" server "$HOME/minio-data" \
    --address :9000 --console-address :9001 \
    >"$HOME/minio-data/minio.log" 2>&1 &
fi
minio_up=""
for _ in $(seq 1 30); do
  if curl -fsS http://localhost:9000/minio/health/live >/dev/null 2>&1; then
    minio_up=1
    break
  fi
  sleep 1
done
if [ -n "$minio_up" ]; then
  mc alias set local http://localhost:9000 minioadmin minioadmin >/dev/null 2>&1 || true
  mc mb -p local/gogocash-media >/dev/null 2>&1 || true
  mc anonymous set download local/gogocash-media >/dev/null 2>&1 || true
  log "MinIO ready (bucket gogocash-media, public read)"
else
  log "WARN: MinIO did not become healthy on :9000 — admin media uploads will fail (see $HOME/minio-data/minio.log)"
fi

# ── Seed throwaway local admin (admin@gogocash.co / 1234) ─────────────────────
# Signing secrets come from apps/api/.env (written per-install), never hardcoded.
set -a
# shellcheck disable=SC1091
[ -f "$REPO_ROOT/apps/api/.env" ] && . "$REPO_ROOT/apps/api/.env"
set +a
MONGO_URI="$MONGO_URI_LOCAL" \
  npm run seed:local-admin -w gogocash-api >/dev/null 2>&1 \
  && log "admin seeded (admin@gogocash.co / 1234)" \
  || log "admin seed skipped (already present)"

# ── Policy category-integrity migration (only if the marker is missing) ───────
MARKER="$(mongosh --quiet "$MONGO_URI_LOCAL" --eval 'const m=db.policy_integrity_states.findOne({key:"category-integrity",status:"ready",migration_version:2}); print(m?"ready":"missing")' 2>/dev/null || echo missing)"
if [ "$MARKER" = "ready" ]; then
  log "policy category-integrity migration already applied"
else
  bash "$REPO_ROOT/.cursor/cloud-apply-integrity-migration.sh" \
    || log "WARN: integrity migration failed; admin create-brand-with-category will be gated"
fi

log "local infra ready — start api/admin/app terminals next"
