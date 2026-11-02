#!/usr/bin/env bash
# Cursor Cloud Agent — install phase for the GoGoCash monorepo.
#
# Idempotent, non-interactive setup of the toolchain and dependencies needed to
# run api + admin + app locally. Runs after the repo is checked out. Long-lived
# services are NOT started here — see .cursor/cloud-start.sh and the `terminals`
# in .cursor/environment.json.
#
# See knowledge/delivery/cursor-cloud.md and knowledge/testing/local-stack.md.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

log() { printf '[cloud-install] %s\n' "$*"; }

# ── Node ──────────────────────────────────────────────────────────────────────
# Repo requires Node >=24 (package.json engines); .nvmrc pins the exact major.
# The Cloud VM ships a daemon Node v22 at /exec-daemon/node that sits ahead of
# nvm on PATH, so we prepend the nvm bin in ~/.bashrc to win in login shells and
# export it here for the rest of install.
NODE_VERSION="$(tr -dc '0-9' < "$REPO_ROOT/.nvmrc" 2>/dev/null || true)"
NODE_VERSION="${NODE_VERSION:-26}"
export NVM_DIR="$HOME/.nvm"
if [ ! -s "$NVM_DIR/nvm.sh" ]; then
  log "installing nvm"
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
fi
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
log "installing Node ${NODE_VERSION} via nvm"
nvm install "$NODE_VERSION" >/dev/null
nvm alias default "$NODE_VERSION" >/dev/null
NODE_BIN="$(dirname "$(nvm which "$NODE_VERSION")")"
export PATH="$NODE_BIN:$PATH"
if ! grep -q 'GOGOCASH_NODE_PATH' "$HOME/.bashrc" 2>/dev/null; then
  {
    printf '\n# GOGOCASH_NODE_PATH: repo Node (.nvmrc) must beat the /exec-daemon v22 shadow\n'
    printf 'export PATH="%s:$PATH"\n' "$NODE_BIN"
  } >> "$HOME/.bashrc"
fi
log "node $(node -v) / npm $(npm -v)"

# ── MongoDB 8.0 ───────────────────────────────────────────────────────────────
# No systemd / Docker in the VM. mongod is installed from apt and started as a
# single-node replica set by cloud-start.sh (withdraw uses transactions, which
# require a replica set).
if ! command -v mongod >/dev/null 2>&1; then
  log "installing MongoDB 8.0 (mongod + mongosh)"
  # shellcheck disable=SC1091
  . /etc/os-release
  curl -fsSL https://www.mongodb.org/static/pgp/server-8.0.asc \
    | sudo gpg -o /usr/share/keyrings/mongodb-server-8.0.gpg --dearmor --yes
  echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu ${VERSION_CODENAME}/mongodb-org/8.0 multiverse" \
    | sudo tee /etc/apt/sources.list.d/mongodb-org-8.0.list >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq mongodb-org-server mongodb-mongosh
fi
log "$(mongod --version | head -1)"

# ── MinIO (local S3-compatible object storage) ────────────────────────────────
# Admin media uploads (brand logos/banners) go through R2ObjectStorageService,
# which has no local-disk fallback. A local MinIO gives the environment a fully
# self-contained media path without real Cloudflare R2 credentials.
mkdir -p "$HOME/minio-bin"
if [ ! -x "$HOME/minio-bin/minio" ]; then
  log "downloading MinIO server"
  curl -fsSL -o "$HOME/minio-bin/minio" https://dl.min.io/server/minio/release/linux-amd64/minio
  chmod +x "$HOME/minio-bin/minio"
fi
if [ ! -x "$HOME/minio-bin/mc" ]; then
  log "downloading MinIO client (mc)"
  curl -fsSL -o "$HOME/minio-bin/mc" https://dl.min.io/client/mc/release/linux-amd64/mc
  chmod +x "$HOME/minio-bin/mc"
fi

# ── Workspace env files (gitignored; local-dev values only) ───────────────────
# These pin the dev database name `gogocash` and the local MinIO-backed R2
# config. Signing secrets are generated per-install (never committed literals);
# cloud-start.sh reads them back from apps/api/.env when it seeds the admin.
rand_secret() { node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))'; }

if [ ! -f "$REPO_ROOT/apps/api/.env" ]; then
  log "writing apps/api/.env"
  cat > "$REPO_ROOT/apps/api/.env" <<ENV
MONGO_URI=mongodb://localhost:27017/gogocash?replicaSet=rs0
JWT_SECRET=$(rand_secret)
JWT_ADMIN_SECRET=$(rand_secret)
PORT=8080
STRIPE_BILLING_ENABLED=false
E2E_DISABLE_RATE_LIMIT=1
# Local S3-compatible media storage (MinIO). Throwaway local creds — never real secrets.
# The 127.0.0.1 endpoint makes the AWS S3 SDK use path-style addressing (required by MinIO).
R2_BUCKET=gogocash-media
R2_ENDPOINT=http://127.0.0.1:9000
R2_PUBLIC_BASE_URL=http://127.0.0.1:9000/gogocash-media
R2_ACCESS_KEY_ID=minioadmin
R2_SECRET_ACCESS_KEY=minioadmin
R2_REGION=auto
ENV
else
  log "keeping existing apps/api/.env"
fi

if [ ! -f "$REPO_ROOT/apps/admin/.env.local" ]; then
  log "writing apps/admin/.env.local"
  cat > "$REPO_ROOT/apps/admin/.env.local" <<ENV
NEXT_PUBLIC_API_URL=http://localhost:8080
NEXTAUTH_URL=http://localhost:3000
NEXTAUTH_SECRET=$(rand_secret)
NEXT_PUBLIC_APP_URL=http://localhost:8081
ENV
else
  log "keeping existing apps/admin/.env.local"
fi

if [ ! -f "$REPO_ROOT/apps/app/.env" ]; then
  log "writing apps/app/.env"
  cat > "$REPO_ROOT/apps/app/.env" <<'ENV'
EXPO_PUBLIC_API_URL=http://localhost:8080
EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=backend
EXPO_PUBLIC_FRONTEND_URL=http://localhost:8081
EXPO_PUBLIC_APP_ENV=development
ENV
else
  log "keeping existing apps/app/.env"
fi

# ── gitleaks (pinned to the same version Depot DevSecOps uses) ────────────────
# pre-commit hard-fails without gitleaks on PATH. Pin 8.30.1 + checksum so the
# agent VM matches CI instead of whatever brew/apt would float to.
GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
if ! command -v gitleaks >/dev/null 2>&1 || \
   ! gitleaks version 2>/dev/null | grep -q "$GITLEAKS_VERSION"; then
  log "installing gitleaks ${GITLEAKS_VERSION}"
  curl -fsSL \
    "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
    -o /tmp/gitleaks.tgz
  printf '%s  %s\n' "$GITLEAKS_SHA256" /tmp/gitleaks.tgz | sha256sum -c -
  tar -xzf /tmp/gitleaks.tgz -C /tmp gitleaks
  mkdir -p "$HOME/minio-bin"
  mv /tmp/gitleaks "$HOME/minio-bin/gitleaks"
  chmod +x "$HOME/minio-bin/gitleaks"
  export PATH="$HOME/minio-bin:$PATH"
  if ! grep -q 'GOGOCASH_GITLEAKS_PATH' "$HOME/.bashrc" 2>/dev/null; then
    {
      printf '\n# GOGOCASH_GITLEAKS_PATH: pinned gitleaks for pre-commit\n'
      printf 'export PATH="%s:$PATH"\n' "$HOME/minio-bin"
    } >> "$HOME/.bashrc"
  fi
fi
log "gitleaks $(gitleaks version 2>/dev/null || echo missing)"

# ── Dependencies ──────────────────────────────────────────────────────────────
log "npm ci (workspaces)"
npm ci
# Stamp the lockfile hash so cloud-start.sh can skip a redundant npm ci when the
# lockfile has not changed since this install (see scripts/agent-doctor.mjs).
LOCK_HASH="$(sha256sum "$REPO_ROOT/package-lock.json" | awk '{print $1}')"
mkdir -p "$REPO_ROOT/node_modules"
printf '%s\n' "$LOCK_HASH" > "$REPO_ROOT/node_modules/.lock-hash"
log "wrote node_modules/.lock-hash"

log "install complete"
