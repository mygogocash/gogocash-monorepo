#!/usr/bin/env bash
#
# railway-apply-secrets.sh — apply GoGoCash secrets/config to Railway services.
#
# Reads a gitignored KEY=VALUE file (default: .env.railway.production at repo
# root) and pushes each variable to the correct Railway service via the
# authenticated `railway` CLI. Values are never printed.
#
# WHY THIS EXISTS
#   The Railway MCP token is expired; the local `railway` CLI (v5.23) is the
#   authenticated path for variable mutations. Non-secret config has already
#   been applied by the migration (see docs/railway-env-matrix.md); this script
#   applies the SECRETS plus the build-time public vars that must exist before
#   a build runs.
#
# BUILD-TIME vs RUNTIME (read before running)
#   - gogocash-admin: NEXT_PUBLIC_API_URL is inlined by Next at build time. The
#     Dockerfile (apps/admin/Dockerfile:32) declares `ARG NEXT_PUBLIC_API_URL`
#     with a STAGING default, so Railway forwards the service var as a build-arg.
#     Setting/changing it triggers a rebuild. NEXTAUTH_SECRET / NEXTAUTH_URL are
#     RUNTIME (read by the Node server), no rebuild needed for those.
#   - app-web (@gogocash/mobile): every EXPO_PUBLIC_* is inlined at `expo export`
#     (Dockerfile.web.railway:23-46 declares matching ARGs). They MUST exist
#     before the build; changing any of them triggers a rebuild.
#
# USAGE
#   1. Create the env file (gitignored — matched by `.env.*` in .gitignore):
#        cp .env.railway.production.example .env.railway.production   # then fill it
#   2. Link once per shell is NOT required — this script passes --service on
#      every call so it is project/service explicit. It DOES require the project
#      to be selectable; run from the repo with the Railway CLI logged in.
#   3. Dry run first (prints which KEY goes to which service, never values):
#        ./scripts/railway-apply-secrets.sh --dry-run
#   4. Apply:
#        ./scripts/railway-apply-secrets.sh
#
# SAFETY
#   - Only sets keys that are present (non-empty) in the env file.
#   - Never echoes a value. Logs `KEY -> service` only.
#   - Skips the non-secret config already applied by the migration.
#
set -euo pipefail

ENV_FILE="${ENV_FILE:-.env.railway.production}"
PROJECT="${RAILWAY_PROJECT:-GoGoCash}"
ENVIRONMENT="${RAILWAY_ENVIRONMENT:-production}"
DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: env file '$ENV_FILE' not found." >&2
  echo "Create it from the example and fill in real secret values." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

# ───────────────────────────────────────────────────────────────────────────
# Cross-environment media guard.
#
# ENVIRONMENT defaults to `production` and the env file is a filled-in copy of
# .env.railway.production.example. If that copy carries STAGING media values,
# applying it repoints live production media at the staging bucket — and every
# existing production offer row then resolves against a bucket production does
# not write to. That is a silent, data-level regression, so it is a hard stop
# rather than a warning.
#
# Scope is deliberately narrow: only the two keys whose misapplication is
# silent. A wrong NEXT_PUBLIC_API_URL is loud and immediately visible.
# Override with ALLOW_CROSS_ENV_MEDIA=1 when you genuinely mean it.
#
# See knowledge/delivery/media-buckets.md.
# ───────────────────────────────────────────────────────────────────────────
check_media_env_match() {
  [[ "${ALLOW_CROSS_ENV_MEDIA:-0}" == "1" ]] && return 0

  local want_marker other_env
  if [[ "$ENVIRONMENT" == "production" ]]; then
    want_marker="production"
    other_env="staging/preview"
  else
    want_marker="staging"
    other_env="production"
  fi

  local mismatched=()
  local key value
  for key in R2_BUCKET R2_PUBLIC_BASE_URL; do
    value="${!key:-}"
    [[ -z "$value" ]] && continue

    local marker=""
    case "$value" in
      *catalog-production* | *//media.gogocash.co*) marker="production" ;;
      *catalog-staging* | *media-staging.gogocash.co*) marker="staging" ;;
    esac

    # An unrecognised value is not assumed wrong — only a value that clearly
    # belongs to the OTHER environment is.
    if [[ -n "$marker" && "$marker" != "$want_marker" ]]; then
      mismatched+=("$key")
    fi
  done

  if [[ ${#mismatched[@]} -gt 0 ]]; then
    # Names keys only — never values. This function must not leak config.
    echo "ERROR: refusing to apply $other_env media settings to '$ENVIRONMENT'." >&2
    echo "       Mismatched key(s): ${mismatched[*]}" >&2
    echo >&2
    echo "       $ENV_FILE carries $other_env media values but ENVIRONMENT=$ENVIRONMENT." >&2
    echo "       Applying this would repoint '$ENVIRONMENT' media at the wrong bucket," >&2
    echo "       breaking every already-stored media reference in that environment." >&2
    echo "       See knowledge/delivery/media-buckets.md." >&2
    echo >&2
    echo "       Fix the value(s), or set RAILWAY_ENVIRONMENT to the environment they" >&2
    echo "       belong to. Deliberate override: ALLOW_CROSS_ENV_MEDIA=1" >&2
    exit 1
  fi
}

set_var() {
  local service="$1" key="$2"
  local value="${!key:-}"
  if [[ -z "$value" ]]; then
    echo "skip   $key -> $service (not set in $ENV_FILE)"
    return 0
  fi
  echo "set    $key -> $service"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    return 0
  fi
  railway variables \
    --project "$PROJECT" \
    --environment "$ENVIRONMENT" \
    --service "$service" \
    --set "${key}=${value}"
}

echo "== GoGoCash Railway secrets apply =="
echo "   project=$PROJECT env=$ENVIRONMENT file=$ENV_FILE dry_run=$DRY_RUN"
echo

# Runs before any write, and in --dry-run too — catching this at apply time
# would already be too late.
check_media_env_match

# ───────────────────────────────────────────────────────────────────────────
# gogocash-api  (NestJS)
# ───────────────────────────────────────────────────────────────────────────
set_var gogocash-api MONGO_URI
set_var gogocash-api JWT_SECRET
set_var gogocash-api JWT_ADMIN_SECRET
set_var gogocash-api FIREBASE_PROJECT_ID
set_var gogocash-api INVOLVE_SECRET
set_var gogocash-api INVOLVE_POSTBACK_SECRET
set_var gogocash-api INVOLVE_AI_API_KEY
set_var gogocash-api RESEND_API_KEY
set_var gogocash-api POSTHOG_KEY
set_var gogocash-api TELEGRAM_LOGIN_BOT_TOKEN
set_var gogocash-api TELEGRAM_BOT_TOKEN
set_var gogocash-api OPTIMISE_API_KEY
set_var gogocash-api CORS_EXTRA_ORIGINS
# optional media (GCS JSON one-liner or R2 — see runbook)
set_var gogocash-api MEDIA_MAX_UPLOAD_BYTES
set_var gogocash-api MEDIA_UPLOAD_SIGNING_SECRET
set_var gogocash-api R2_BUCKET
set_var gogocash-api R2_ENDPOINT
set_var gogocash-api R2_PUBLIC_BASE_URL
set_var gogocash-api R2_ACCESS_KEY_ID
set_var gogocash-api R2_SECRET_ACCESS_KEY

# ───────────────────────────────────────────────────────────────────────────
# gogocash-admin  (Next.js standalone)
# ───────────────────────────────────────────────────────────────────────────
set_var gogocash-admin NEXT_PUBLIC_API_URL
set_var gogocash-admin NEXTAUTH_SECRET
set_var gogocash-admin NEXTAUTH_URL

# ───────────────────────────────────────────────────────────────────────────
# app-web  (@gogocash/mobile — Expo web static export)
# ───────────────────────────────────────────────────────────────────────────
set_var app-web EXPO_PUBLIC_API_URL
set_var app-web EXPO_PUBLIC_APP_ENV
set_var app-web EXPO_PUBLIC_ACCOUNT_DATA_SOURCE
set_var app-web EXPO_PUBLIC_FRONTEND_URL
set_var app-web EXPO_PUBLIC_LEARN_URL
set_var app-web EXPO_PUBLIC_FIREBASE_API_KEY
set_var app-web EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN
set_var app-web EXPO_PUBLIC_FIREBASE_PROJECT_ID
set_var app-web EXPO_PUBLIC_FIREBASE_APP_ID
set_var app-web EXPO_PUBLIC_POSTHOG_KEY
set_var app-web EXPO_PUBLIC_POSTHOG_HOST
set_var app-web EXPO_PUBLIC_SENTRY_DSN
set_var app-web EXPO_PUBLIC_EAS_PROJECT_ID

echo
echo "== done =="
if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "(dry run — no variables were written)"
else
  echo "Reminder: admin NEXT_PUBLIC_API_URL and every app-web EXPO_PUBLIC_* are"
  echo "build-time. Trigger a redeploy of those services so the new build inlines"
  echo "them:  railway redeploy --service gogocash-admin   (and  --service app-web)"
fi
