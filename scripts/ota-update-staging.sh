#!/usr/bin/env bash
# Publish an EAS Update to the staging channel (preview / staging native builds).
# Requires EXPO_TOKEN and EXPO_PUBLIC_EAS_PROJECT_ID (see apps/app/.env.example),
# plus EXPO_PUBLIC_ENABLE_LAUNCH_V2=0|1 stated explicitly (see the guard below):
#   EXPO_PUBLIC_ENABLE_LAUNCH_V2=0 scripts/ota-update-staging.sh "<message>"
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$ROOT/apps/app"
MESSAGE="${1:-ota-staging: $(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo manual)}"

if [ -z "${EXPO_TOKEN:-}" ]; then
  echo "EXPO_TOKEN is required. Create one at expo.dev → Account → Access Tokens."
  exit 1
fi

# Launch V2 (EXPO_PUBLIC_ENABLE_LAUNCH_V2, opt-in: only "1" is on) is inlined
# at bundle time. `eas update --environment preview` bakes this shell's
# environment overlaid by the EAS "preview" environment; eas.json build-profile
# `env` is never read by `eas update`. Channel `staging` serves the preview
# profile ("1") and the closedtest / staging-gogopass profiles ("0"), so one
# update ships one value to all of them. Refuse to guess: the publisher states
# the value, and it must match what the EAS environment would actually bake.
# This script never changes an EAS environment. See docs/railway-env-matrix.md
# ("Launch V2 on the staging OTA channel").
LAUNCH_V2="${EXPO_PUBLIC_ENABLE_LAUNCH_V2-<unset>}"
if [ "$LAUNCH_V2" != "0" ] && [ "$LAUNCH_V2" != "1" ]; then
  echo "EXPO_PUBLIC_ENABLE_LAUNCH_V2 must be set to 0 or 1 for a staging OTA (got: $LAUNCH_V2)." >&2
  echo "Channel 'staging' serves preview (\"1\") and closedtest/staging-gogopass (\"0\") builds;" >&2
  echo "the update ships one value to all of them. Example:" >&2
  echo "  EXPO_PUBLIC_ENABLE_LAUNCH_V2=0 $0 \"<message>\"" >&2
  exit 1
fi

cd "$APP_DIR"

# Same merge `eas update` uses ({...shell, ...EAS env}): prints what will bake.
EFFECTIVE_LAUNCH_V2="$(
  eas env:exec preview \
    'printf "LAUNCH_V2_EFFECTIVE=%s\n" "${EXPO_PUBLIC_ENABLE_LAUNCH_V2-<unset>}"' \
    --non-interactive | sed -n 's/^LAUNCH_V2_EFFECTIVE=//p' | tail -n 1
)"
if [ "$EFFECTIVE_LAUNCH_V2" != "$LAUNCH_V2" ]; then
  echo "The EAS \"preview\" environment would bake EXPO_PUBLIC_ENABLE_LAUNCH_V2=${EFFECTIVE_LAUNCH_V2:-<unknown>}," >&2
  echo "not the requested $LAUNCH_V2. Refusing to publish. Aligning the EAS environment is an" >&2
  echo "owner decision (docs/railway-env-matrix.md); this script never changes it." >&2
  exit 1
fi

echo "Staging OTA will ship EXPO_PUBLIC_ENABLE_LAUNCH_V2=$LAUNCH_V2 to every build on channel 'staging' (preview, closedtest, staging-gogopass)."
eas update --non-interactive --channel staging --environment preview --platform all --message "$MESSAGE"
