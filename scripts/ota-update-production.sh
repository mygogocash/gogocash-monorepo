#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <production|production-closed> <message>" >&2
  exit 1
fi

LANE="$1"
MESSAGE="$2"

case "$LANE" in
  production)
    PLATFORM="all"
    ;;
  production-closed)
    PLATFORM="android"
    ;;
  *)
    echo "Lane must be production or production-closed." >&2
    exit 1
    ;;
esac

if [ -z "${EXPO_TOKEN:-}" ]; then
  echo "EXPO_TOKEN is required for a non-interactive production OTA." >&2
  exit 1
fi

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  echo "Production OTA requires a clean source checkout." >&2
  exit 1
fi

git fetch --quiet origin main preview production
SOURCE_SHA="$(git rev-parse HEAD)"
for RELEASE_REF in origin/main origin/preview origin/production; do
  if [ "$(git rev-parse "$RELEASE_REF")" != "$SOURCE_SHA" ]; then
    echo "Production OTA requires HEAD to equal main, preview, and production." >&2
    exit 1
  fi
done

cd "$REPO_ROOT/apps/app"
for CHANNEL_TO_PROVE in production production-closed; do
  eas channel:view "$CHANNEL_TO_PROVE" --json --non-interactive |
    node "$REPO_ROOT/scripts/validate-production-mobile-ota-channel.mjs" \
      "$CHANNEL_TO_PROVE"
done

VALIDATION_COMMAND="GOGOCASH_OTA_CHANNEL=$LANE GOGOCASH_OTA_PLATFORM=$PLATFORM node ../../scripts/validate-production-mobile-ota-env.mjs"
eas env:exec production "$VALIDATION_COMMAND" --non-interactive

# An update only reaches a binary whose runtime matches, so publishing into a
# runtime nobody has installed exits 0 and reaches nobody. That happened for a
# day and a half in August 2026, and again on 2026-08-13 when source sat at
# 0.6.0 while the newest store binaries were 0.5.1. The guard was written for
# exactly this and was called from nowhere; prove the audience before publishing.
DECLARED_RUNTIME_VERSION="$(
  node -e "process.stdout.write(String(require('./app.config.js')({ config: {} }).version))"
)"
BUILD_LIST_JSON="$(mktemp -t gogocash-ota-builds)"
trap 'rm -f "$BUILD_LIST_JSON"' EXIT
eas build:list --profile "$LANE" --limit 50 --json --non-interactive \
  >"$BUILD_LIST_JSON"
DECLARED_RUNTIME_VERSION="$DECLARED_RUNTIME_VERSION" \
  EAS_BUILD_JSON="$BUILD_LIST_JSON" OTA_CHANNEL="$LANE" \
  node "$REPO_ROOT/scripts/check-ota-runtime-has-build.mjs"

GOGOCASH_OTA_CHANNEL="$LANE" GOGOCASH_OTA_PLATFORM="$PLATFORM" \
  eas update --non-interactive --channel "$LANE" --environment production \
  --platform "$PLATFORM" --message "$MESSAGE"
