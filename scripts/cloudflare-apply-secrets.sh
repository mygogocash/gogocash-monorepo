#!/usr/bin/env bash
#
# cloudflare-apply-secrets.sh — apply Worker secrets for the Cloudflare preview
# lane (migration program P1; docs/cloudflare-migration/preview-runbook.md).
#
# Reads a gitignored KEY=VALUE file and puts each key into one preview Worker
# with `wrangler secret put`, passing the value on stdin. Values are never
# printed, never placed in process arguments and never exported.
#
# Only for after the program's P0 hard gate (H0 step 3 / G2) has passed and
# the founder holds the scoped Cloudflare token. Uploading versions stays the
# job of .depot/workflows/workers-deploy.yml; this helper only sets secrets.
#
# TARGETS AND KEYS (nothing else is accepted)
#   gateway-preview  CF_EDGE_SECRET
#                    -> infra/cloudflare/gateway/wrangler.preview.jsonc
#   admin-preview    NEXTAUTH_URL NEXTAUTH_SECRET
#                    -> apps/admin/wrangler.preview.jsonc
#   admin-synthetic-api-preview  SYNTHETIC_ADMIN_PASSWORD
#                    -> apps/admin/synthetic-api/wrangler.preview.jsonc
#   app-web-preview has no secrets (FIREBASE_HELPER_HOST is a plain var).
#   API_URL is refused: on Workers the admin's only upstream is its service
#   binding, ADMIN_API_UPSTREAM to the gateway's AdminUpstream entrypoint
#   (preview runbook D2 phase 2; ADMIN_SYNTHETIC_API is the fallback), and the
#   admin fails closed if API_URL is set.
#
# USAGE
#   cp .env.cloudflare.preview.example .env.cloudflare.preview   # then fill it
#   chmod 600 .env.cloudflare.preview
#   ENV_FILE=.env.cloudflare.preview ./scripts/cloudflare-apply-secrets.sh admin-preview --dry-run
#   ENV_FILE=.env.cloudflare.preview ./scripts/cloudflare-apply-secrets.sh admin-preview
#
# SAFETY
#   - Refuses xtrace, which would print values.
#   - Parses the file as strict data; it is never sourced.
#   - Refuses a file git tracks or that group/other can read.
#   - Requires GOGOCASH_CLOUDFLARE_LANE=preview in the file.
#   - Refuses unknown keys, http:// URLs, secrets under 32 characters and a
#     synthetic sign-in password under 16.
#   - Only keys with a non-empty value are applied; --dry-run lists KEY -> Worker.
#   - Non-dry runs need CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the
#     environment (the founder's scoped token); they are never printed.

set -euo pipefail

case "$-" in
  *x*)
    echo "ERROR: xtrace is refused because it can expose secret values." >&2
    exit 1
    ;;
esac
if [[ -o xtrace ]]; then
  echo "ERROR: xtrace is refused because it can expose secret values." >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-}"
MODE="${2:-}"
ENV_FILE="${ENV_FILE:-.env.cloudflare.preview}"
WRANGLER_BIN="${WRANGLER_BIN:-$REPO_ROOT/node_modules/.bin/wrangler}"

case "$TARGET" in
  gateway-preview)
    CONFIG="infra/cloudflare/gateway/wrangler.preview.jsonc"
    ALLOWED_KEYS=(CF_EDGE_SECRET)
    ;;
  admin-preview)
    CONFIG="apps/admin/wrangler.preview.jsonc"
    ALLOWED_KEYS=(NEXTAUTH_URL NEXTAUTH_SECRET)
    ;;
  admin-synthetic-api-preview)
    CONFIG="apps/admin/synthetic-api/wrangler.preview.jsonc"
    ALLOWED_KEYS=(SYNTHETIC_ADMIN_PASSWORD)
    ;;
  *)
    echo "ERROR: target must be gateway-preview, admin-preview or admin-synthetic-api-preview (app-web-preview has no secrets)." >&2
    exit 2
    ;;
esac
if [[ -n "$MODE" && "$MODE" != "--dry-run" ]]; then
  echo "ERROR: the only option is --dry-run." >&2
  exit 2
fi

cd "$REPO_ROOT"
if [[ ! -f "$CONFIG" ]]; then
  echo "ERROR: $CONFIG does not exist in this checkout." >&2
  exit 1
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: $ENV_FILE not found (copy .env.cloudflare.preview.example and fill it)." >&2
  exit 1
fi
if git ls-files --error-unmatch -- "$ENV_FILE" > /dev/null 2>&1; then
  echo "ERROR: $ENV_FILE is tracked by git; secret values must stay in an ignored file." >&2
  exit 1
fi
perms="$(stat -f '%Lp' "$ENV_FILE" 2> /dev/null || stat -c '%a' "$ENV_FILE")"
if [[ "${perms: -2}" != "00" ]]; then
  echo "ERROR: $ENV_FILE is readable by group or others (mode $perms); run chmod 600 on it." >&2
  exit 1
fi

is_allowed() {
  local key="$1" allowed
  for allowed in "${ALLOWED_KEYS[@]}"; do
    [[ "$allowed" == "$key" ]] && return 0
  done
  return 1
}

declare -a KEYS=()
declare -a VALUES=()
lane=""
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ -z "${line//[[:space:]]/}" || "$line" =~ ^[[:space:]]*# ]] && continue
  if ! [[ "$line" =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]]; then
    echo "ERROR: $ENV_FILE has a line that is not KEY=VALUE." >&2
    exit 1
  fi
  key="${BASH_REMATCH[1]}"
  value="${BASH_REMATCH[2]}"
  if [[ "$key" == "GOGOCASH_CLOUDFLARE_LANE" ]]; then
    lane="$value"
    continue
  fi
  # Keys for the other target may share the file; anything unknown is refused.
  case "$key" in
    CF_EDGE_SECRET|NEXTAUTH_URL|NEXTAUTH_SECRET|SYNTHETIC_ADMIN_PASSWORD) ;;
    API_URL)
      echo "ERROR: $ENV_FILE sets API_URL. On Workers the admin's only upstream is its service binding (ADMIN_API_UPSTREAM, preview D2 phase 2); remove it." >&2
      exit 1
      ;;
    *)
      echo "ERROR: $ENV_FILE sets $key, which this helper does not manage." >&2
      exit 1
      ;;
  esac
  is_allowed "$key" || continue
  [[ -z "$value" ]] && continue
  case "$key" in
    NEXTAUTH_URL)
      if ! [[ "$value" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[^[:space:]]*)?$ ]]; then
        echo "ERROR: $key must be an https:// URL." >&2
        exit 1
      fi
      ;;
    CF_EDGE_SECRET|NEXTAUTH_SECRET)
      if (( ${#value} < 32 )); then
        echo "ERROR: $key must be at least 32 characters." >&2
        exit 1
      fi
      ;;
    SYNTHETIC_ADMIN_PASSWORD)
      if (( ${#value} < 16 )); then
        echo "ERROR: $key must be at least 16 characters." >&2
        exit 1
      fi
      ;;
  esac
  KEYS+=("$key")
  VALUES+=("$value")
done < "$ENV_FILE"

if [[ "$lane" != "preview" ]]; then
  echo "ERROR: $ENV_FILE must set GOGOCASH_CLOUDFLARE_LANE=preview." >&2
  exit 1
fi
if (( ${#KEYS[@]} == 0 )); then
  echo "Nothing to apply for $TARGET (no non-empty keys)."
  exit 0
fi

if [[ "$MODE" == "--dry-run" ]]; then
  for key in "${KEYS[@]}"; do
    echo "[dry-run] $key -> $TARGET ($CONFIG)"
  done
  exit 0
fi

if [[ -z "${CLOUDFLARE_API_TOKEN:-}" || -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]]; then
  echo "ERROR: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required (the program's P0 hard gate must have passed)." >&2
  exit 1
fi
if [[ ! -x "$WRANGLER_BIN" ]]; then
  echo "ERROR: wrangler not found at $WRANGLER_BIN (run npm ci)." >&2
  exit 1
fi

export WRANGLER_SEND_METRICS=false
for i in "${!KEYS[@]}"; do
  printf '%s' "${VALUES[$i]}" | "$WRANGLER_BIN" secret put "${KEYS[$i]}" --config "$CONFIG" > /dev/null
  echo "${KEYS[$i]} -> $TARGET"
done
