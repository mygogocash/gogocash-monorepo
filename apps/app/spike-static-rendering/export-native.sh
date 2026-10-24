#!/bin/bash
# Native (iOS + Android) JS export to prove the spike leaves native bundling intact.
set -u
S=/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app/dist/spike
APP=/Users/kunanonjarat/Developer/gogocash/.claude/worktrees/agent-a781c8484ce6561ac/apps/app
LABEL="$1"
OUT="$S/export-native-$LABEL"
rm -rf "$OUT"
cd "$APP" || exit 1
START=$(date +%s)
NODE_PATH=./node_modules npx expo export --platform ios --platform android --output-dir "$OUT" > "$S/export-native-$LABEL.log" 2>&1
CODE=$?
END=$(date +%s)
echo "exit=$CODE elapsed=$((END-START))s"
grep -n -i "error\|fail" "$S/export-native-$LABEL.log" | grep -v "invalid package.json" | head -20
find "$OUT/_expo/static/js" -name "*.hbc" -o -name "*.js" | while read -r f; do printf '%s %s\n' "$(wc -c < "$f")" "${f#$OUT/}"; done
grep -c "expo-server\|createStaticLoader\|generateStaticParams\|api.gogocash.co/offer?limit" "$OUT"/_expo/static/js/*/* 2>/dev/null | head
