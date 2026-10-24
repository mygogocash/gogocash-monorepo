#!/bin/bash
# Usage: export-raw.sh <label> [spa]  -> prepare:web-metadata + expo export into
# dist/spike/export-<label>. With "spa", runs the full npm export:web (finalize too).
set -u
S=/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app/dist/spike
APP=/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app
LABEL="$1"
MODE="${2:-raw}"
OUT="$S/export-$LABEL"
rm -rf "$OUT"
cd "$APP" || exit 1
START=$(date +%s)
if [ "$MODE" = "spa" ]; then
  WEB_EXPORT_DIR="$OUT" npm run export:web > "$S/export-$LABEL.log" 2>&1
else
  { npm run prepare:web-metadata && NODE_PATH=./node_modules npx expo export --platform web --output-dir "$OUT"; } > "$S/export-$LABEL.log" 2>&1
fi
CODE=$?
END=$(date +%s)
echo "exit=$CODE elapsed=$((END-START))s" | tee -a "$S/export-$LABEL.log"
grep -n -i "error\|warn\|fail\|not defined" "$S/export-$LABEL.log" | grep -v "invalid package.json" | head -40
tail -3 "$S/export-$LABEL.log"
