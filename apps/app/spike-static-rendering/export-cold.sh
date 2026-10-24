#!/bin/bash
# Cold-cache static export (metro --clear) with the production catalog, timed.
set -u
S=/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app/dist/spike
APP=/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app
OUT="$S/export-cold"
rm -rf "$OUT"
cd "$APP" || exit 1
START=$(date +%s)
NODE_PATH=./node_modules npx expo export --clear --platform web --output-dir "$OUT" > "$S/export-cold.log" 2>&1
CODE=$?
END=$(date +%s)
echo "exit=$CODE elapsed=$((END-START))s"
grep -n "Bundled\|Static routes\|Loaders (" "$S/export-cold.log" | head
echo "html files: $(find "$OUT" -name '*.html' | wc -l)"
du -sh "$OUT"
