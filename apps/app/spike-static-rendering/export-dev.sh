#!/bin/bash
# Development-mode static export (non-minified React, full hydration diffs).
set -u
S=/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app/dist/spike
APP=/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app
OUT="$S/export-dev"
rm -rf "$OUT"
cd "$APP" || exit 1
START=$(date +%s)
EXPO_PUBLIC_APP_ENV=preview EXPO_PUBLIC_API_URL=http://localhost:8091/__api EXPO_PUBLIC_FRONTEND_URL=http://localhost:8091 STATIC_CATALOG_API_URL=https://api-preview.gogocash.co EXPO_PUBLIC_DESIGN_MIX=all NODE_PATH=./node_modules npx expo export --platform web --dev --output-dir "$OUT" > "$S/export-dev.log" 2>&1
CODE=$?
END=$(date +%s)
echo "exit=$CODE elapsed=$((END-START))s"
tail -3 "$S/export-dev.log"
