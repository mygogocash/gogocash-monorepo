#!/usr/bin/env bash
for v in $(git rev-parse --local-env-vars); do unset "$v"; done
# Runs SKILL.md's step 0 block (the durable session folder) twice in a throwaway HOME and
# checks that the second run changes nothing: the run map keeps its rows, and the script
# copies that resumable runs use are not overwritten, even after the checkout changed.
# usage: test-skill-step0.sh [SKILL.md]   CARD_TEST_SHELL=zsh runs the block under zsh.
# Skipped in a session copy of scripts/, which has no SKILL.md next to it.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
SKILL=${1:-$HERE/../../SKILL.md}
RUNSH=${CARD_TEST_SHELL:-bash}
[ -f "$SKILL" ] || { echo "SKIP  step 0 (no SKILL.md next to scripts/)"; echo "step0 tests: 0 passed, 0 failed"; exit 0; }
T=$(mktemp -d "${TMPDIR:-/tmp}/step0-test-XXXXXX"); T=$(cd "$T" && pwd -P)
pass=0; failn=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; failn=$((failn + 1)); }

# The first ```bash block after the step 0 heading, with <session> filled in.
awk '/^## 0\. / { s = 1 } s && /^```bash$/ { f = 1; next } f && /^```$/ { exit } f' "$SKILL" | sed 's/<session>/t1/g' > "$T/step0.sh"
[ -s "$T/step0.sh" ] && ok "step 0 block found" || bad "no bash block under '## 0.' in $SKILL"
grep -q '<' "$T/step0.sh" && bad "step 0 block has a placeholder left: $(grep '<' "$T/step0.sh")" || ok "  ...no placeholder left"

# A fake checkout holding the skill's scripts, and a HOME of its own.
mkdir -p "$T/home" "$T/repo/.claude/skills/gogocash-card-delivery"
cp -R "$HERE/.." "$T/repo/.claude/skills/gogocash-card-delivery/scripts"
step0() { (cd "$T/repo" && HOME=$T/home "$RUNSH" "$T/step0.sh") > "$T/out" 2>&1; }
S=$T/home/gogocash-pipeline/t1

step0 && ok "first run exits 0" || { bad "first run failed"; sed 's/^/      /' "$T/out" | tail -5; }
[ -f "$S/card-runs.tsv" ] && [ "$(head -1 "$S/card-runs.tsv")" = "$(printf 'card\tkind\ttask\trun\tpr\tnote')" ] \
  && ok "run map created with its header" || bad "run map missing or without its header"
[ -f "$S/workflows/card-build.js" ] && [ -f "$S/closeout.sh" ] && ok "scripts copied" || bad "scripts not copied"

# Use the folder: log a launch, and let a resumable run depend on the copy. Then the
# checkout moves on (a pull) and step 0 runs again.
printf '5307\tbuild\ttask1\twf_12345678-abc\t5313\tfirst\n' >> "$S/card-runs.tsv"
copy0=$(cat "$S/workflows/card-build.js")
[ -f "$S/env.sh" ] && echo '# edited by hand' >> "$S/env.sh"
echo '// changed by a pull' >> "$T/repo/.claude/skills/gogocash-card-delivery/scripts/workflows/card-build.js"
step0 && ok "second run exits 0" || { bad "second run failed"; sed 's/^/      /' "$T/out" | tail -5; }
[ "$(wc -l < "$S/card-runs.tsv" | tr -d ' ')" = 2 ] && grep -q 'wf_12345678-abc' "$S/card-runs.tsv" \
  && ok "second run keeps the run map's rows" || bad "second run changed the run map: $(cat "$S/card-runs.tsv")"
[ "$(cat "$S/workflows/card-build.js")" = "$copy0" ] && ok "second run keeps the workflow copy" || bad "second run overwrote the workflow copy"
grep -qx '# edited by hand' "$S/env.sh" 2>/dev/null && ok "second run keeps env.sh" || bad "second run overwrote env.sh"

# Exports do not last between Claude Code Bash calls: env.sh sets them again.
if [ -f "$S/env.sh" ]; then
  got=$(HOME=$T/home "$RUNSH" -c ". '$S/env.sh' && printf '%s|%s' \"\$CARD_CLAIM_LABEL\" \"\$CARD_SCRATCH\"")
  [ "$got" = "claimed:claude-t1|$S" ] && ok "env.sh sets CARD_CLAIM_LABEL and CARD_SCRATCH" || bad "env.sh gives '$got'"
else
  bad "step 0 writes no env.sh to set the variables again"
fi

# Round 5 L4: the default gh account cannot see the repo, so every gh command in SKILL.md's
# bash blocks carries the KunanonJ token. Trailing comments are skipped.
GHK='GH_TOKEN="$(gh auth token --user KunanonJ)" gh '
bare=""
while IFS= read -r l; do
  l=${l%%[[:space:]]#*}
  l=${l//"$GHK"/}
  case " $l" in *[[:space:]\;\&\|\(]gh\ *) bare="$bare$l"$'\n' ;; esac
done < <(awk '/^```(bash|sh)$/ { f = 1; next } f && /^```$/ { f = 0 } f' "$SKILL")
[ -z "$bare" ] && ok "every gh call in SKILL.md's bash blocks carries the KunanonJ token" || bad "gh calls without the token: $bare"
# Round 6 L2: the same for the commands in the prose, as `inline code` (a span may wrap a line).
bare=""
while IFS= read -r l; do
  l=${l//"$GHK"/}
  case " $l" in *[[:space:]\;\&\|\(\`]gh\ *) bare="$bare$l"$'\n' ;; esac
done < <(awk '/^[[:space:]]*```/ { f = !f; next } !f' "$SKILL" | tr '\n' ' ' | grep -o '`[^`]*`')
[ -z "$bare" ] && ok "every gh command in SKILL.md's prose carries the KunanonJ token" || bad "gh commands in the prose without the token: $bare"
echo "step0 tests: $pass passed, $failn failed"
rm -rf "$T"
[ "$failn" = 0 ]
