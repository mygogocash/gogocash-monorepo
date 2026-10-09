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
#   applies runtime secrets/config only. Frontend build-time vars require a
#   clean source build plus artifact/environment-manifest verification, so this
#   helper refuses them instead of pretending a plain redeploy can rewrite an
#   already-built bundle.
#
# BUILD-TIME vs RUNTIME (read before running)
#   - admin: NEXT_PUBLIC_API_URL and NEXT_PUBLIC_APP_URL are inlined by
#     Next at build time. This helper hard-stops when either is configured.
#     API_URL / NEXTAUTH_SECRET / NEXTAUTH_URL are RUNTIME (read by the Node
#     server) and are the only admin keys this helper can mutate.
#   - app-web: every EXPO_PUBLIC_* is inlined at `expo export`
#     (both app web Dockerfiles declare matching ARGs). This helper refuses all
#     app build vars. Preview additionally runs an immutable Depot image.
#
# USAGE
#   1. Create the runtime-only env file (gitignored by `.env.*`). Its
#      GOGOCASH_RAILWAY_LANE marker must exactly match the external target:
#        cp .env.railway.production.example .env.railway.production   # then fill it
#      Keep NEXT_PUBLIC_* and EXPO_PUBLIC_* blank; use the clean-build workflow.
#   2. Linking is not required. The helper uses pinned project, environment, and
#      service UUIDs; run from the repo with the Railway CLI logged in.
#   3. Dry run first (prints which KEY goes to which service, never values):
#        ENV_FILE=.env.railway.production RAILWAY_ENVIRONMENT=production \
#          ./scripts/railway-apply-secrets.sh --dry-run
#   4. Rotation preseed (provider overlap + JWT-independent derivation secrets):
#        ENV_FILE=.env.railway.production RAILWAY_ENVIRONMENT=production \
#          ./scripts/railway-apply-secrets.sh --rotation-preseed --dry-run
#        ENV_FILE=.env.railway.production RAILWAY_ENVIRONMENT=production \
#          ./scripts/railway-apply-secrets.sh --rotation-preseed
#   5. Apply the remaining values only after preseed continuity is verified:
#        ENV_FILE=.env.railway.production RAILWAY_ENVIRONMENT=production \
#          ./scripts/railway-apply-secrets.sh
#
# SAFETY
#   - Parses the values file as strict data; it is never shell-sourced.
#   - Clears inherited managed variables before parsing the selected file.
#   - Only sets keys that are present (non-empty) in the env file.
#   - Never echoes a value. Logs `KEY -> service` only.
#   - Passes values on stdin, never in process arguments or exported env.
#   - Stages a complete phase with --skip-deploys, then redeploys each changed
#     service exactly once.
#   - Non-dry mutation requires an explicit preview/production lane.
#   - Pins the immutable project/environment IDs, verifies exact service
#     instances through read-only `railway status --json`, then mutates by the
#     verified service IDs rather than mutable names.
#   - Supports only the repository's isolated `production` and `preview`
#     service contracts. Unknown environments fail before any write.
#   - Solana signing keys (API_CRON_OWNER_KEYS) are staged only where the API
#     service is the CRON owner (preview) and must be the 64-byte JSON array
#     from scripts/solana-keypair-to-env.mjs; production refuses them.
#
if [[ "$-" == *x* ]]; then
  set +x
  echo "ERROR: xtrace is refused because it can expose secret values." >&2
  exit 2
fi
set -Eeuo pipefail

REQUESTED_ENV_FILE="${ENV_FILE:-}"
PROJECT_ID="9b10473a-2831-4115-a69d-091e41f0511f"
PROJECT_NAME="GoGoCash"
PRODUCTION_ENVIRONMENT_ID="b24540c5-dc62-4585-9285-86485e86a399"
PREVIEW_ENVIRONMENT_ID="477ad843-3947-4392-9ff7-817c5d2d8d52"
REQUESTED_ENVIRONMENT="${RAILWAY_ENVIRONMENT:-}"
ALLOW_CROSS_ENV_MEDIA="${ALLOW_CROSS_ENV_MEDIA:-0}"
DRY_RUN=0
ROTATION_PRESEED=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --rotation-preseed) ROTATION_PRESEED=1 ;;
    *)
      echo "ERROR: unknown option '$arg'." >&2
      exit 2
      ;;
  esac
done

if [[ -z "$REQUESTED_ENVIRONMENT" ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    ENVIRONMENT="production"
  else
    echo "ERROR: mutation requires an explicit RAILWAY_ENVIRONMENT=preview or production." >&2
    exit 2
  fi
else
  ENVIRONMENT="$REQUESTED_ENVIRONMENT"
fi

if [[ "$DRY_RUN" -eq 0 && -z "$REQUESTED_ENV_FILE" ]]; then
  echo "ERROR: mutation requires an explicit ENV_FILE values-file path." >&2
  exit 2
fi
ENV_FILE="${REQUESTED_ENV_FILE:-.env.railway.${ENVIRONMENT}}"

if [[ -n "${RAILWAY_PROJECT:-}" && "$RAILWAY_PROJECT" != "$PROJECT_ID" ]]; then
  echo "ERROR: RAILWAY_PROJECT cannot override the immutable project ID." >&2
  echo "       Unset it or set it to '$PROJECT_ID'." >&2
  exit 2
fi

case "$ENVIRONMENT" in
  production)
    ENVIRONMENT_ID="$PRODUCTION_ENVIRONMENT_ID"
    API_SERVICE="gogocash-api"
    BACKEND_RAILWAY_SERVICE_UUID="912b6753-2f4c-46c5-bdd8-4eebfa0d3271"
    ADMIN_SERVICE="gogocash-admin"
    ADMIN_RAILWAY_SERVICE_UUID="d51b463c-6efd-4da9-a021-8a0990b9d312"
    ;;
  preview)
    ENVIRONMENT_ID="$PREVIEW_ENVIRONMENT_ID"
    API_SERVICE="gogocash-api-preview"
    BACKEND_RAILWAY_SERVICE_UUID="3d541b8e-ad90-4fee-be19-75634338bdfd"
    ADMIN_SERVICE="gogocash-admin-preview"
    ADMIN_RAILWAY_SERVICE_UUID="11a4e1da-bae6-4a10-8b1d-e141ea2eac06"
    ;;
  *)
    echo "ERROR: Railway environment must be preview or production." >&2
    exit 2
    ;;
esac
case "$ALLOW_CROSS_ENV_MEDIA" in
  0 | 1) ;;
  *)
    echo "ERROR: ALLOW_CROSS_ENV_MEDIA must be 0 or 1." >&2
    exit 2
    ;;
esac
readonly REQUESTED_ENV_FILE ENV_FILE PROJECT_ID PROJECT_NAME
readonly PRODUCTION_ENVIRONMENT_ID PREVIEW_ENVIRONMENT_ID
readonly REQUESTED_ENVIRONMENT ENVIRONMENT ENVIRONMENT_ID ALLOW_CROSS_ENV_MEDIA
readonly DRY_RUN ROTATION_PRESEED
readonly API_SERVICE BACKEND_RAILWAY_SERVICE_UUID
readonly ADMIN_SERVICE ADMIN_RAILWAY_SERVICE_UUID

FILE_METADATA_KEYS=(
  GOGOCASH_RAILWAY_LANE
)

API_KEYS=(
  MONGO_URI
  ANALYTICS_ACTOR_HMAC_SECRET
  MEDIA_UPLOAD_SIGNING_SECRET
  INVOLVE_SECRET
  JWT_SECRET
  JWT_ADMIN_SECRET
  FIREBASE_PROJECT_ID
  FIREBASE_SECONDARY_PROJECT_ID
  INVOLVE_POSTBACK_SECRET
  OPTIMISE_POSTBACK_SECRET
  ACCESSTRADE_POSTBACK_SECRET
  INVOLVE_AI_API_KEY
  INVOLVE_MARKET
  ACCESSTRADE_MARKET
  OPTIMISE_MARKET
  INVOLVE_XTRA_MARKETS
  # LAUNCHED_MARKETS retired at the #1953 cutover: market launch state and the
  # per-market payout brake live in the market_availability collection now and
  # are set from the admin panel, not from a Railway variable.
  RESEND_API_KEY
  POSTHOG_KEY
  TELEGRAM_LOGIN_BOT_TOKEN
  TELEGRAM_BOT_TOKEN
  TELEGRAM_POLLER_ENABLED
  OPTIMISE_API_KEY
  CORS_EXTRA_ORIGINS
  ADMIN_APP_URL
  WEB_APP_URL
  CUSTOMER_APP_URL
  CUSTOMER_FRONTEND_URL
  API_BASE_URL
  EMAIL_LOGO_URL
  MEDIA_MAX_UPLOAD_BYTES
  R2_BUCKET
  R2_ENDPOINT
  R2_PUBLIC_BASE_URL
  R2_ACCESS_KEY_ID
  R2_SECRET_ACCESS_KEY
  BRAND_AFFILIATE_INDEXES_READY
  # Solana payout rail, contract v0 §7.10 (#3122). The rail stays off unless
  # SOLANA_WITHDRAW_ENABLED is the literal 'true'. SOLANA_RPC_URL is a secret
  # (it carries the provider key); the others are plain settings. The two
  # signing keys are in API_CRON_OWNER_KEYS. SOLANA_WITHDRAW_LOCAL_DEVNET is
  # deliberately unmanaged: it only applies when RAILWAY_ENVIRONMENT_NAME is
  # absent (§7.7), so a non-empty value here means a local file was copied.
  SOLANA_WITHDRAW_ENABLED
  SOLANA_WITHDRAW_REQUESTS_ENABLED
  SOLANA_WITHDRAW_SENDER_ENABLED
  SOLANA_WITHDRAW_RECONCILER_ENABLED
  SOLANA_CLUSTER
  SOLANA_PROGRAM_ID
  SOLANA_USDC_MINT
  SOLANA_CLAIM_AUTHORITY_PUBKEY
  SOLANA_FEE_PAYER_PUBKEY
  SOLANA_SIWS_DOMAIN
  SOLANA_SIWS_URI
  SOLANA_PROGRAM_UPGRADE_AUTHORITY
  SOLANA_PROGRAM_DEPLOY_SLOT
  SOLANA_RPC_URL
  SOLANA_RPC_PROVIDER_LABEL
  SOLANA_WITHDRAW_PILOT_APPROVED
  SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC
  SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC
  SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY
  SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY
  SOLANA_WITHDRAW_FEE_FLOOR_MINOR
  SOLANA_WITHDRAW_ATA_FEE_MINOR
  SOLANA_WITHDRAW_FX_SPREAD_BPS
  SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS
  SOLANA_WITHDRAW_FX_MIN_E8
  SOLANA_WITHDRAW_FX_MAX_E8
  SOLANA_WITHDRAW_PRIORITY_FEE_CAP_MICROLAMPORTS
  SOLANA_WITHDRAW_VAULT_LOW_ATOMIC
  SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS
)

# Signing keys (secrets) that contract §9 allows only on the CRON owner. On
# preview that is the API service itself (gogocash-api-preview). In production
# it is gogocash-worker, which this helper has no service contract for, so a
# non-empty production value is refused instead of landing on the web service.
# Each value must be the 64-byte JSON array that
# scripts/solana-keypair-to-env.mjs writes from a Solana CLI keypair file.
API_CRON_OWNER_KEYS=(
  SOLANA_CLAIM_AUTHORITY_KEYPAIR
  SOLANA_FEE_PAYER_KEYPAIR
)

ADMIN_BUILD_TIME_KEYS=(
  NEXT_PUBLIC_API_URL
  NEXT_PUBLIC_APP_URL
)

ADMIN_RUNTIME_KEYS=(
  API_URL
  NEXTAUTH_SECRET
  NEXTAUTH_URL
)

ADMIN_KEYS=(
  "${ADMIN_BUILD_TIME_KEYS[@]}"
  "${ADMIN_RUNTIME_KEYS[@]}"
)

APP_WEB_BUILD_TIME_KEYS=(
  EXPO_PUBLIC_API_URL
  EXPO_PUBLIC_APP_ENV
  EXPO_PUBLIC_ACCOUNT_DATA_SOURCE
  EXPO_PUBLIC_FRONTEND_URL
  EXPO_PUBLIC_LIFF_ID
  EXPO_PUBLIC_FIREBASE_API_KEY
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN
  EXPO_PUBLIC_FIREBASE_PROJECT_ID
  EXPO_PUBLIC_FIREBASE_APP_ID
  EXPO_PUBLIC_POSTHOG_KEY
  EXPO_PUBLIC_POSTHOG_HOST
  EXPO_PUBLIC_GA4_MEASUREMENT_ID
  EXPO_PUBLIC_EAS_PROJECT_ID
  EXPO_PUBLIC_ENABLE_GOGOPASS
  EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL
  EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE
  EXPO_PUBLIC_ENABLE_SOLANA_WALLET
  EXPO_PUBLIC_DESIGN_MIX
  EXPO_PUBLIC_REVENUECAT_WEB_API_KEY
  EXPO_PUBLIC_ENABLE_GOTOTRACK
  EXPO_PUBLIC_ENABLE_GOLINK
  EXPO_PUBLIC_GOLINK_COMING_SOON
  EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER
  EXPO_PUBLIC_ENABLE_CREDIT_SCORE
  EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS
  EXPO_PUBLIC_ENABLE_SPEND
  EXPO_PUBLIC_ENABLE_COMPARE
  EXPO_PUBLIC_ENABLE_WEBMCP
  EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E
  EXPO_PUBLIC_ENABLE_LAUNCH_V2
  EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS
  EXPO_PUBLIC_ENABLE_REWARDED_ADS
  EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY
  EXPO_PUBLIC_ENABLE_DAILY_CHECKIN
  EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED
  EXPO_PUBLIC_ENABLE_FLASH_SALE
  EXPO_PUBLIC_ENABLE_FLOATING_WIDGET
  EXPO_PUBLIC_ENABLE_CHAT_HUB
  EXPO_PUBLIC_ENABLE_SUPPORT_CHAT
  EXPO_PUBLIC_VAPID_PUBLIC_KEY
  EXPO_PUBLIC_TELEGRAM_BOT_USERNAME
  EXPO_PUBLIC_TELEGRAM_BOT_ID
)

ROTATION_PRESEED_KEYS=(
  ANALYTICS_ACTOR_HMAC_SECRET
  MEDIA_UPLOAD_SIGNING_SECRET
  INVOLVE_SECRET
)

MANAGED_KEYS=(
  "${API_KEYS[@]}"
  "${API_CRON_OWNER_KEYS[@]}"
  "${ADMIN_KEYS[@]}"
  "${APP_WEB_BUILD_TIME_KEYS[@]}"
)

EXECUTION_CONTROL_KEYS=(
  ENV_FILE
  PROJECT
  PROJECT_ID
  PROJECT_NAME
  ENVIRONMENT
  ENVIRONMENT_ID
  DRY_RUN
  ROTATION_PRESEED
  ALLOW_CROSS_ENV_MEDIA
  RAILWAY_PROJECT
  RAILWAY_ENVIRONMENT
  API_SERVICE
  BACKEND_RAILWAY_SERVICE_UUID
  ADMIN_SERVICE
  ADMIN_RAILWAY_SERVICE_UUID
  APP_WEB_SERVICE
)

readonly -a FILE_METADATA_KEYS API_KEYS API_CRON_OWNER_KEYS
readonly -a ADMIN_BUILD_TIME_KEYS ADMIN_RUNTIME_KEYS ADMIN_KEYS
readonly -a APP_WEB_BUILD_TIME_KEYS
readonly -a ROTATION_PRESEED_KEYS MANAGED_KEYS EXECUTION_CONTROL_KEYS

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: env file '$ENV_FILE' not found." >&2
  echo "Create it from the example and fill in real secret values." >&2
  exit 1
fi

# The parent process may already export production values. Clear the complete
# managed namespace so only keys declared in ENV_FILE can enter the plan.
for key in "${MANAGED_KEYS[@]}"; do
  unset "$key"
done

LOADED_KEY_NAMES="|"
FILE_LANE=""
FILE_LANE_SEEN=0
PLAN_KEYS=()
PLAN_SERVICES=()
STAGED_KEYS=()
STAGED_SERVICES=()
REDEPLOYED_SERVICES=()
STAGED_API=0
STAGED_ADMIN=0
STAGED_COUNT=0
REDEPLOYED_COUNT=0
VERIFIED_BACKEND_SERVICE_UUID=""
VERIFIED_ADMIN_SERVICE_UUID=""
CURRENT_KEY=""
CURRENT_SERVICE=""
CURRENT_SERVICE_ID=""
MUTATION_PHASE="idle"

array_contains() {
  local needle="$1"
  shift
  local candidate
  for candidate in "$@"; do
    [[ "$candidate" == "$needle" ]] && return 0
  done
  return 1
}

is_managed_key() {
  array_contains "$1" "${MANAGED_KEYS[@]}"
}

is_execution_control_key() {
  array_contains "$1" "${EXECUTION_CONTROL_KEYS[@]}"
}

is_file_metadata_key() {
  array_contains "$1" "${FILE_METADATA_KEYS[@]}"
}

load_env_file() {
  local line line_number=0 key raw value first last
  while IFS= read -r line || [[ -n "$line" ]]; do
    line_number="$((line_number + 1))"
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*$ ]] && continue
    [[ "$line" =~ ^[[:space:]]*# ]] && continue

    if [[ ! "$line" =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]]; then
      echo "ERROR: env file line $line_number must be a KEY=VALUE assignment." >&2
      exit 2
    fi
    key="${BASH_REMATCH[1]}"
    raw="${BASH_REMATCH[2]}"

    if is_execution_control_key "$key"; then
      echo "ERROR: env file execution control '$key' is forbidden." >&2
      echo "       Select execution controls outside the values file." >&2
      exit 2
    fi

    value="$raw"
    if [[ -n "$raw" ]]; then
      first="${raw:0:1}"
      last="${raw: -1}"
      if [[ "$first" == '"' || "$first" == "'" ]]; then
        if [[ ${#raw} -lt 2 || "$last" != "$first" ]]; then
          echo "ERROR: env file key '$key' has an unmatched quote." >&2
          exit 2
        fi
        value="${raw:1:${#raw}-2}"
      elif [[ "$last" == '"' || "$last" == "'" ]]; then
        echo "ERROR: env file key '$key' has an unmatched quote." >&2
        exit 2
      fi
    fi

    if is_file_metadata_key "$key"; then
      if [[ "$FILE_LANE_SEEN" -eq 1 ]]; then
        echo "ERROR: env file repeats lane marker '$key'." >&2
        exit 2
      fi
      case "$value" in
        production | preview) ;;
        *)
          echo "ERROR: env file lane marker must be production or preview." >&2
          exit 2
          ;;
      esac
      FILE_LANE="$value"
      FILE_LANE_SEEN=1
      continue
    fi

    if ! is_managed_key "$key"; then
      if [[ -n "$value" ]]; then
        echo "ERROR: env file contains unmanaged non-empty key '$key'." >&2
        echo "       Add an explicit service contract before applying it." >&2
        exit 2
      fi
      echo "skip   unmanaged empty $key (not handled by this script)"
      continue
    fi
    if [[ "$LOADED_KEY_NAMES" == *"|$key|"* ]]; then
      echo "ERROR: env file repeats managed key '$key'." >&2
      exit 2
    fi

    printf -v "$key" '%s' "$value"
    LOADED_KEY_NAMES+="$key|"
  done < "$ENV_FILE"
}

load_env_file

check_file_lane_binding() {
  if [[ "$FILE_LANE_SEEN" -eq 0 ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
      return 0
    fi
    echo "ERROR: mutation values file is missing GOGOCASH_RAILWAY_LANE." >&2
    echo "       No Railway target was read or changed." >&2
    exit 2
  fi
  if [[ "$FILE_LANE" != "$ENVIRONMENT" ]]; then
    echo "ERROR: values-file lane does not match RAILWAY_ENVIRONMENT." >&2
    echo "       No Railway target was read or changed." >&2
    exit 2
  fi
}

check_unresolved_placeholders() {
  local key value
  for key in "${MANAGED_KEYS[@]}"; do
    [[ "$LOADED_KEY_NAMES" == *"|$key|"* ]] || continue
    value="${!key:-}"
    [[ -n "$value" ]] || continue
    case "$value" in
      *"<"*">"* | *SET_ME* | *CHANGEME* | *REPLACE_ME*)
        echo "ERROR: env file key '$key' contains an unresolved placeholder." >&2
        echo "       No Railway target was read or changed." >&2
        exit 2
        ;;
    esac
  done
}

check_file_lane_binding
check_unresolved_placeholders

# ───────────────────────────────────────────────────────────────────────────
# Cross-environment media guard.
#
# A dry-run may default to `production`, and the env file is commonly a
# filled-in copy of .env.railway.production.example. If that copy carries
# STAGING media values,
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

check_frontend_build_time_vars() {
  local configured=()
  local key

  for key in "${ADMIN_BUILD_TIME_KEYS[@]}"; do
    [[ -n "${!key:-}" ]] && configured+=("$key")
  done
  if [[ ${#configured[@]} -gt 0 ]]; then
    echo "ERROR: admin build-time variables cannot be applied by variable set + redeploy." >&2
    echo "       Configured key(s): ${configured[*]}" >&2
    echo "       Use a clean exact-source railway up --ci build, then require" >&2
    echo "       env-manifest and deployed digest verification before promotion." >&2
    exit 1
  fi

  configured=()
  for key in "${APP_WEB_BUILD_TIME_KEYS[@]}"; do
    [[ -n "${!key:-}" ]] && configured+=("$key")
  done
  [[ ${#configured[@]} -eq 0 ]] && return 0

  if [[ "$ENVIRONMENT" == "preview" ]]; then
    echo "ERROR: preview app variables cannot be applied to its immutable exact-digest image." >&2
    echo "       Configured key(s): ${configured[*]}" >&2
    echo "       Run a Depot rebuild with the intended build-time values, then digest repin" >&2
    echo "       gogocash-app-preview to that scanned artifact." >&2
  else
    echo "ERROR: production app build-time variables cannot be applied by variable set + redeploy." >&2
    echo "       Configured key(s): ${configured[*]}" >&2
    echo "       Use a clean exact-source railway up --ci build, then require" >&2
    echo "       env-manifest and deployed digest verification before promotion." >&2
  fi
  exit 1
}

# Contract §9 keeps the signing keys on the CRON owner (see API_CRON_OWNER_KEYS).
# Names keys only, never a value or any part of one.
check_cron_owner_keys() {
  local configured=()
  local malformed=()
  local key value
  # Seed then public key: 64 decimals 0..255, no spaces or leading zeros, the
  # compact text scripts/solana-keypair-to-env.mjs writes.
  local byte='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
  local keypair_format="^\\[(${byte},){63}${byte}]\$"

  for key in "${API_CRON_OWNER_KEYS[@]}"; do
    value="${!key:-}"
    [[ -n "$value" ]] || continue
    configured+=("$key")
    [[ "$value" =~ $keypair_format ]] || malformed+=("$key")
  done
  [[ ${#configured[@]} -eq 0 ]] && return 0

  if [[ "$ENVIRONMENT" != "preview" ]]; then
    echo "ERROR: Solana signing keys belong only on the CRON owner (contract §9)." >&2
    echo "       Configured key(s): ${configured[*]}" >&2
    echo "       In $ENVIRONMENT the CRON owner is gogocash-worker, which this helper" >&2
    echo "       does not manage; $API_SERVICE is the web service." >&2
    echo "       No Railway target was read or changed." >&2
    exit 1
  fi
  if [[ ${#malformed[@]} -gt 0 ]]; then
    echo "ERROR: signing key(s) ${malformed[*]} must each be a 64-byte JSON array." >&2
    echo "       Convert the keypair file with scripts/solana-keypair-to-env.mjs." >&2
    echo "       No Railway target was read or changed." >&2
    exit 1
  fi
}

queue_var() {
  local service="$1" key="$2"
  local value="${!key:-}"
  if [[ -z "$value" ]]; then
    echo "skip   $key -> $service (not set in $ENV_FILE)"
    return 0
  fi
  echo "set    $key -> $service"
  PLAN_KEYS+=("$key")
  PLAN_SERVICES+=("$service")
}

build_plan() {
  local key
  if [[ "$ROTATION_PRESEED" -eq 1 ]]; then
    for key in "${ROTATION_PRESEED_KEYS[@]}"; do
      queue_var "$API_SERVICE" "$key"
    done
    return 0
  fi

  for key in "${API_KEYS[@]}"; do
    queue_var "$API_SERVICE" "$key"
  done
  # Only preview's API service is the CRON owner; check_cron_owner_keys has
  # already refused a configured signing key anywhere else.
  if [[ "$ENVIRONMENT" == "preview" ]]; then
    for key in "${API_CRON_OWNER_KEYS[@]}"; do
      queue_var "$API_SERVICE" "$key"
    done
  fi
  for key in "${ADMIN_RUNTIME_KEYS[@]}"; do
    queue_var "$ADMIN_SERVICE" "$key"
  done
}

is_known_service() {
  [[ "$1" == "$API_SERVICE" || "$1" == "$ADMIN_SERVICE" ]]
}

preflight_plan() {
  local count="${#PLAN_KEYS[@]}"
  if [[ "$count" -ne "${#PLAN_SERVICES[@]}" ]]; then
    echo "ERROR: internal mutation plan mismatch." >&2
    exit 2
  fi

  local index prior key service
  for ((index = 0; index < count; index++)); do
    key="${PLAN_KEYS[$index]}"
    service="${PLAN_SERVICES[$index]}"
    if ! is_managed_key "$key" || ! is_known_service "$service"; then
      echo "ERROR: mutation plan contains an unknown key or service." >&2
      exit 2
    fi
    if [[ -z "${!key:-}" ]]; then
      echo "ERROR: mutation plan key '$key' became empty before staging." >&2
      exit 2
    fi
    for ((prior = 0; prior < index; prior++)); do
      if [[ "${PLAN_KEYS[$prior]}" == "$key" && "${PLAN_SERVICES[$prior]}" == "$service" ]]; then
        echo "ERROR: mutation plan repeats '$key' for '$service'." >&2
        exit 2
      fi
    done
  done

  if [[ "$DRY_RUN" -eq 0 && "$count" -gt 0 ]]; then
    if ! command -v railway >/dev/null 2>&1; then
      echo "ERROR: railway CLI is unavailable; no variables were staged." >&2
      exit 1
    fi
    if ! command -v node >/dev/null 2>&1; then
      echo "ERROR: node is unavailable for identity validation; no variables were staged." >&2
      exit 1
    fi
  fi
  echo "preflight value-free plan: $count variable(s) for '$ENVIRONMENT'"
}

preflight_railway_target() {
  [[ "$DRY_RUN" -eq 0 ]] || return 0
  [[ ${#PLAN_KEYS[@]} -gt 0 ]] || return 0

  local status_json verified_ids
  if ! status_json="$(
    railway status \
      --project "$PROJECT_ID" \
      --environment "$ENVIRONMENT_ID" \
      --json 2>/dev/null
  )"; then
    echo "ERROR: Railway identity preflight could not read the pinned target;" >&2
    echo "       no variables were staged." >&2
    exit 1
  fi

  if ! verified_ids="$(
    printf '%s' "$status_json" |
      node -e '
        const fs = require("node:fs");
        const [
          projectId,
          projectName,
          environmentId,
          environmentName,
          apiName,
          apiId,
          adminName,
          adminId,
        ] = process.argv.slice(1);
        const uuid =
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        let project;
        try {
          project = JSON.parse(fs.readFileSync(0, "utf8"));
        } catch {
          process.exit(10);
        }
        if (project?.id !== projectId || project?.name !== projectName) {
          process.exit(11);
        }
        const environmentEdges = project?.environments?.edges;
        if (!Array.isArray(environmentEdges)) {
          process.exit(12);
        }
        // A Railway project owns BOTH lanes, so status --json legitimately
        // enumerates sibling environments; demanding exactly one edge made
        // this preflight able only to REJECT, never to accept a real target.
        // Select by the pinned id AND name and require exactly one match: the
        // fence keeps its full strength (both identifiers still pinned, still
        // fail-closed on zero or ambiguous matches) without assuming the
        // payload contains nothing but the target. Matches how
        // scripts/railway-config-drift.mjs and the pre-deploy verify workflow
        // already read the same command.
        const environmentMatches = environmentEdges
          .map((edge) => edge?.node)
          .filter(
            (node) =>
              node?.id === environmentId && node?.name === environmentName,
          );
        if (environmentMatches.length !== 1) {
          process.exit(13);
        }
        const environment = environmentMatches[0];
        const projectServices = project?.services?.edges;
        const instanceEdges = environment?.serviceInstances?.edges;
        if (!Array.isArray(projectServices) || !Array.isArray(instanceEdges)) {
          process.exit(14);
        }
        const serviceIds = [];
        for (const [expectedName, expectedId] of [
          [apiName, apiId],
          [adminName, adminId],
        ]) {
          const matches = projectServices
            .map((edge) => edge?.node)
            .filter((service) => service?.name === expectedName);
          if (
            matches.length !== 1 ||
            matches[0].id !== expectedId ||
            !uuid.test(expectedId)
          ) {
            process.exit(15);
          }
          const service = matches[0];
          const instances = instanceEdges
            .map((edge) => edge?.node)
            .filter(
              (instance) =>
                instance?.environmentId === environmentId &&
                instance?.serviceId === service.id &&
                instance?.serviceName === expectedName,
            );
          if (instances.length !== 1) {
            process.exit(16);
          }
          serviceIds.push(service.id);
        }
        if (new Set(serviceIds).size !== serviceIds.length) {
          process.exit(17);
        }
        process.stdout.write(serviceIds.join("\t"));
      ' \
      "$PROJECT_ID" \
      "$PROJECT_NAME" \
      "$ENVIRONMENT_ID" \
      "$ENVIRONMENT" \
      "$API_SERVICE" \
      "$BACKEND_RAILWAY_SERVICE_UUID" \
      "$ADMIN_SERVICE" \
      "$ADMIN_RAILWAY_SERVICE_UUID" 2>/dev/null
  )"; then
    echo "ERROR: Railway identity preflight rejected the returned" >&2
    echo "       project/environment/service identities; no variables were staged." >&2
    exit 1
  fi

  IFS=$'\t' read -r VERIFIED_BACKEND_SERVICE_UUID VERIFIED_ADMIN_SERVICE_UUID <<< "$verified_ids"
  if [[
    "$VERIFIED_BACKEND_SERVICE_UUID" != "$BACKEND_RAILWAY_SERVICE_UUID" ||
      "$VERIFIED_ADMIN_SERVICE_UUID" != "$ADMIN_RAILWAY_SERVICE_UUID"
  ]]; then
    echo "ERROR: Railway identity preflight returned unexpected service IDs;" >&2
    echo "       no variables were staged." >&2
    exit 1
  fi
  echo "Railway identity preflight verified pinned '$ENVIRONMENT' runtime services"
}

mark_service_staged() {
  local service="$1"
  if [[ "$service" == "$API_SERVICE" ]]; then
    STAGED_API=1
  elif [[ "$service" == "$ADMIN_SERVICE" ]]; then
    STAGED_ADMIN=1
  else
    echo "ERROR: unknown Railway service '$service'." >&2
    return 2
  fi
}

set_current_verified_service_id() {
  local service="$1"
  if [[ "$service" == "$API_SERVICE" ]]; then
    CURRENT_SERVICE_ID="$VERIFIED_BACKEND_SERVICE_UUID"
  elif [[ "$service" == "$ADMIN_SERVICE" ]]; then
    CURRENT_SERVICE_ID="$VERIFIED_ADMIN_SERVICE_UUID"
  else
    echo "ERROR: unknown Railway service '$service'." >&2
    return 2
  fi
  [[ -n "$CURRENT_SERVICE_ID" ]]
}

handle_mutation_error() {
  local status="$1"
  trap - ERR
  set +e
  [[ "$status" -ne 0 ]] || status=1

  if [[ "$MUTATION_PHASE" == "staging" ]]; then
    echo "ERROR: Railway staging failed at $CURRENT_KEY -> $CURRENT_SERVICE." >&2
    if [[ "$STAGED_COUNT" -gt 0 ]]; then
      echo "       Staged with --skip-deploys before failure (not redeployed):" >&2
      local index
      for ((index = 0; index < STAGED_COUNT; index++)); do
        echo "       - ${STAGED_KEYS[$index]} -> ${STAGED_SERVICES[$index]}" >&2
      done
    else
      echo "       No key was confirmed staged." >&2
    fi
    echo "       No redeploy was attempted." >&2
    echo "       Resolve the failure, then perform a full safe rerun with the complete values file." >&2
  elif [[ "$MUTATION_PHASE" == "redeploy" ]]; then
    echo "ERROR: Railway redeploy failed for $CURRENT_SERVICE." >&2
    echo "       All configured keys were staged with --skip-deploys." >&2
    if [[ "$REDEPLOYED_COUNT" -gt 0 ]]; then
      echo "       Redeploys completed before failure: ${REDEPLOYED_SERVICES[*]}" >&2
      echo "       Deployment state is partial; reconcile service state before a full safe rerun." >&2
    else
      echo "       No service redeploy was confirmed complete; reconcile service state." >&2
      echo "       Staged variables may remain; resolve the failure, then perform a full safe rerun." >&2
    fi
  else
    echo "ERROR: Railway mutation failed before completion." >&2
  fi
  exit "$status"
}

handle_mutation_signal() {
  local signal="$1" exit_code=1
  trap - ERR INT TERM
  set +e
  [[ "$signal" == "INT" ]] && exit_code=130
  [[ "$signal" == "TERM" ]] && exit_code=143

  echo "ERROR: Railway mutation interrupted by $signal during $MUTATION_PHASE." >&2
  if [[ "$MUTATION_PHASE" == "staging" ]]; then
    if [[ "$STAGED_COUNT" -gt 0 ]]; then
      echo "       Staged with --skip-deploys before interruption (not redeployed):" >&2
      local index
      for ((index = 0; index < STAGED_COUNT; index++)); do
        echo "       - ${STAGED_KEYS[$index]} -> ${STAGED_SERVICES[$index]}" >&2
      done
    else
      echo "       No key was confirmed staged." >&2
    fi
    echo "       No redeploy was attempted." >&2
  elif [[ "$MUTATION_PHASE" == "redeploy" ]]; then
    echo "       All configured keys were staged with --skip-deploys." >&2
    if [[ "$REDEPLOYED_COUNT" -gt 0 ]]; then
      echo "       Redeploys completed before interruption: ${REDEPLOYED_SERVICES[*]}" >&2
      echo "       Deployment state is partial." >&2
    else
      echo "       No service redeploy was confirmed complete." >&2
    fi
  else
    echo "       Mutation completion was not confirmed." >&2
  fi
  echo "       No automatic rollback or further redeploy was attempted." >&2
  echo "       Reconcile service state, then perform a full safe rerun." >&2
  exit "$exit_code"
}

stage_plan() {
  local index value
  for ((index = 0; index < ${#PLAN_KEYS[@]}; index++)); do
    CURRENT_KEY="${PLAN_KEYS[$index]}"
    CURRENT_SERVICE="${PLAN_SERVICES[$index]}"
    set_current_verified_service_id "$CURRENT_SERVICE"
    value="${!CURRENT_KEY}"
    echo "stage  $CURRENT_KEY -> $CURRENT_SERVICE"
    printf '%s' "$value" | railway variable set \
      --project "$PROJECT_ID" \
      --environment "$ENVIRONMENT_ID" \
      --service "$CURRENT_SERVICE_ID" \
      --stdin \
      --skip-deploys \
      "$CURRENT_KEY" >/dev/null 2>&1
    STAGED_KEYS+=("$CURRENT_KEY")
    STAGED_SERVICES+=("$CURRENT_SERVICE")
    STAGED_COUNT="$((STAGED_COUNT + 1))"
    mark_service_staged "$CURRENT_SERVICE"
  done
}

service_was_staged() {
  local service="$1"
  if [[ "$service" == "$API_SERVICE" ]]; then
    [[ "$STAGED_API" -eq 1 ]]
  elif [[ "$service" == "$ADMIN_SERVICE" ]]; then
    [[ "$STAGED_ADMIN" -eq 1 ]]
  else
    return 1
  fi
}

redeploy_staged_services() {
  local order=("$ADMIN_SERVICE" "$API_SERVICE")

  local service
  for service in "${order[@]}"; do
    service_was_staged "$service" || continue
    CURRENT_KEY=""
    CURRENT_SERVICE="$service"
    set_current_verified_service_id "$CURRENT_SERVICE"
    echo "deploy staged variables -> $service"
    railway redeploy \
      --project "$PROJECT_ID" \
      --environment "$ENVIRONMENT_ID" \
      --service "$CURRENT_SERVICE_ID" \
      --yes >/dev/null 2>&1
    REDEPLOYED_SERVICES+=("$service")
    REDEPLOYED_COUNT="$((REDEPLOYED_COUNT + 1))"
  done
}

run_mutation_plan() {
  [[ "$DRY_RUN" -eq 0 ]] || return 0
  [[ ${#PLAN_KEYS[@]} -gt 0 ]] || return 0

  trap 'handle_mutation_error "$?"' ERR
  trap 'handle_mutation_signal INT' INT
  trap 'handle_mutation_signal TERM' TERM
  MUTATION_PHASE="staging"
  stage_plan
  MUTATION_PHASE="redeploy"
  redeploy_staged_services
  MUTATION_PHASE="complete"
  trap - ERR INT TERM
}

require_rotation_preseed() {
  local required=(
    ANALYTICS_ACTOR_HMAC_SECRET
    MEDIA_UPLOAD_SIGNING_SECRET
    INVOLVE_SECRET
  )
  local missing=()
  local key
  for key in "${required[@]}"; do
    [[ -n "${!key:-}" ]] || missing+=("$key")
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "ERROR: rotation preseed is missing required key(s): ${missing[*]}" >&2
    exit 1
  fi
  if [[ "$ANALYTICS_ACTOR_HMAC_SECRET" == "$MEDIA_UPLOAD_SIGNING_SECRET" ]]; then
    echo "ERROR: analytics HMAC and media signing secrets must be independent." >&2
    exit 1
  fi
}

echo "== GoGoCash Railway secrets apply =="
echo "   project_id=$PROJECT_ID env=$ENVIRONMENT file=$ENV_FILE dry_run=$DRY_RUN preseed=$ROTATION_PRESEED"
echo

# Runs before any write, and in --dry-run too — catching this at apply time
# would already be too late.
check_media_env_match
check_frontend_build_time_vars
check_cron_owner_keys

if [[ "$ROTATION_PRESEED" -eq 1 ]]; then
  require_rotation_preseed
fi

build_plan
preflight_plan
preflight_railway_target
run_mutation_plan

if [[ "$ROTATION_PRESEED" -eq 1 ]]; then
  echo
  echo "== rotation preseed done =="
  echo "Verify analytics continuity, signed media upload, and Involve activation."
  echo "Rotate JWT_ADMIN_SECRET and JWT_SECRET only after those checks pass."
  exit 0
fi

echo
echo "== done =="
if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "(dry run — no variables were written)"
else
  echo "Every changed service was redeployed once after its full variable set was staged."
fi
