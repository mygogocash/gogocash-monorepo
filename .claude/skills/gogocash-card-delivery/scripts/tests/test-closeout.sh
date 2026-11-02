#!/usr/bin/env bash
# Throwaway-repo tests for closeout.sh with a stub gh. Nothing here talks to GitHub.
# usage: test-closeout.sh [closeout.sh]   (needs git and jq)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
CO=${1:-$HERE/../closeout.sh}; STUB=$HERE/stub-gh
T=$(mktemp -d "${TMPDIR:-/tmp}/closeout-test-XXXXXX"); T=$(cd "$T" && pwd -P)
mkdir -p "$T/bin" "$T/state"; cp "$STUB" "$T/bin/gh"; chmod +x "$T/bin/gh"
export PATH="$T/bin:$PATH" STUB_STATE="$T/state" CARD_MAIN="$T/main" CARD_CLAIM_LABEL="claimed:test-session"
pass=0; failn=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; failn=$((failn + 1)); }
expect() { # expect <name> <want-exit> <got-exit> [<grep-in-log> ...]; "!pattern" means must not appear
  local name=$1 want=$2 got=$3; shift 3
  [ "$got" = "$want" ] || { bad "$name: exit $got, want $want"; sed 's/^/      /' "$T/out" | tail -8; return; }
  local p
  for p in "$@"; do
    case "$p" in
      '!'*) grep -qF -- "${p#!}" "$T/state/calls.log" "$T/out" && { bad "$name: found '${p#!}'"; return; } ;;
      *) grep -qF -- "$p" "$T/state/calls.log" "$T/out" || { bad "$name: missing '$p'"; sed 's/^/      /' "$T/out" | tail -8; return; } ;;
    esac
  done
  ok "$name"
}

# --- throwaway repo with a bare origin and worktrees
g() { git -c user.email=t@t -c user.name=t "$@"; }
git init -q --bare "$T/origin.git"
git init -q -b main "$T/main" && cd "$T/main" && git config core.hooksPath "$T/nohooks"
g commit -q --allow-empty -m init && git remote add origin "$T/origin.git" && git push -q origin main
git switch -q -c feat/x-4365 && echo card > card.txt && git add card.txt && g commit -q -m card && git push -q origin feat/x-4365
H=$(git rev-parse HEAD); git switch -q main; git fetch -q origin
W=$T/main/.claude/worktrees; mkdir -p "$W"
git worktree add -q "$W/wf_deadbeef-abc-1" feat/x-4365
git worktree add -q --detach "$W/wf_deadbeef-abc-2" main && (cd "$W/wf_deadbeef-abc-2" && g commit -q --allow-empty -m unpushed)
git worktree add -q --detach "$W/wf_deadbeef-abc-3" main && mkdir -p "$W/wf_deadbeef-abc-3/.local/state/gh" && echo x > "$W/wf_deadbeef-abc-3/.local/state/gh/s"
git worktree add -q --detach "$W/wf_deadbeef-abc-4" main && echo dirty > "$W/wf_deadbeef-abc-4/x.txt"
git worktree add -q --detach "$W/wf_deadbeef-abc-5" main
sleep 600 & LIVE=$!
git worktree lock --reason "claude agent wf_deadbeef-abc-5 (pid $LIVE start x)" "$W/wf_deadbeef-abc-5"
git worktree add -q --detach "$W/wf_deadbeef-abc-6" main
git worktree lock --reason "claude agent wf_deadbeef-abc-6 (pid $$ start x)" "$W/wf_deadbeef-abc-6"
git worktree add -q --detach "$W/wf_deadbeef-abc-7" main
(cd "$W/wf_deadbeef-abc-7" && exec sleep 600) & BUSY=$!
git worktree add -q -b r2-fix-4365 "$W/wf_cafebabe-123-1" main
git worktree add -q -b someone-else "$W/wf_cafebabe-123-2" main
git worktree add -q --detach "$W/agent-0123456789abc" main
git worktree add -q --detach "$W/agent-0123456789abc-x" main
git worktree add -q --detach "$W/member-apis" main
cd "$T"
printf 'Merged in #5313 (`@MERGE@`). Lows: none.\n' > "$T/note.md"

reset() { # reset [jq edits for pr.json] ; fresh state for one case
  rm -f "$T/state/"*
  jq -n --arg h "$H" '{headRefOid: $h, headRefName: "feat/x-4365", isDraft: true, state: "OPEN", baseRefName: "main",
    isCrossRepository: false, mergeable: "MERGEABLE", title: "feat(x): thing (#4365)", body: "Part of #4365", mergeCommit: null}' > "$T/state/pr.json"
  jq -n '{labels: [{name: "claimed:test-session"}, {name: "admin"}], comments: [{body: "spec"}], state: "OPEN"}' > "$T/state/issue.json"
  jq -n '{check_runs: [{name: "CI / CI gate", status: "completed", conclusion: "success"}]}' > "$T/state/checks.json"
  jq -n '[]' > "$T/state/prs.json"
  : > "$T/state/calls.log"
}
edit() { jq "$2" "$T/state/$1" > "$T/state/x.tmp" && mv "$T/state/x.tmp" "$T/state/$1"; }
run() { "$CO" "$@" > "$T/out" 2>&1; echo $?; }
SH=${H:0:12}

# --- usage and argument guards (H1, H2, M2)
reset; expect "no reviewed head -> usage" 2 "$(run 5313 4365 "$T/note.md")"
reset; expect "empty card -> usage" 2 "$(run 5313 '' "$SH" "$T/note.md")"
reset; expect "card 12a -> usage" 2 "$(run 5313 12a "$SH" "$T/note.md")"
reset; expect "6-char reviewed head -> usage" 2 "$(run 5313 4365 "${H:0:6}" "$T/note.md")"
reset; expect "run prefix 'member' -> usage" 2 "$(run 5313 4365 "$SH" "$T/note.md" member)"
reset; expect "run prefix 'agent' -> usage" 2 "$(run 5313 4365 "$SH" "$T/note.md" agent)"
reset; expect "run prefix 'wf_dead' -> usage" 2 "$(run 5313 4365 "$SH" "$T/note.md" wf_dead)"
# --- identity guards: nothing written, PR untouched (H1, L7)
reset; edit pr.json '.title = "feat(x): thing" | .body = "See #4365 for context, and #43650"'
expect "mention without Part of -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr ready' '!pr merge' '!issue comment'
reset; edit pr.json '.title = "feat(x): thing (#43650)" | .body = "Part of #43650"'
expect "Part of a longer number -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr merge'
reset; edit pr.json '.title = "feat(x): thing" | .body = "Some text\n\npart of #4365\n"'
expect "Part of in the body, any case -> accepted" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT DONE'
reset; edit issue.json '.labels = [{name: "admin"}]'
expect "card without our claim -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr ready' '!pr merge'
reset; edit issue.json '.labels += [{name: "claimed:cursor-e278"}]'
expect "card also claimed by another -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" 'claimed:cursor-e278' '!pr merge'
reset; edit pr.json '.baseRefName = "preview"'
expect "PR into preview -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr merge'
reset; edit pr.json '.isCrossRepository = true'
expect "fork PR -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr merge'
# --- merge guards: back to Draft on every non-merged path (H2, H3)
reset; edit pr.json '.isDraft = false'
expect "head moved since review -> exit 3, Draft again" 3 "$(run 5313 4365 deadbeefcafe "$T/note.md")" 'pr ready 5313 --repo mygogocash/gogocash-monorepo --undo' '!pr merge'
reset; edit pr.json '.mergeable = "CONFLICTING"'
expect "conflicting -> exit 3, Draft again" 3 "$(run 5313 4365 "$SH" "$T/note.md")" '--undo' '!pr merge'
reset; edit checks.json '.check_runs[0].conclusion = "failure"'
expect "gate red -> exit 3, not merged" 3 "$(run 5313 4365 "$SH" "$T/note.md")" 'GATE NOT GREEN' '!pr merge'
grep -v -- '--undo' "$T/state/calls.log" | grep -q '^gh pr ready' && bad "  ...gate red still marked ready" || ok "  ...gate red never marked ready"
reset; echo fail > "$T/state/merge"
expect "merge refused after ready -> exit 4, Draft again" 4 "$(run 5313 4365 "$SH" "$T/note.md")" 'NOT MERGED' 'pr ready 5313 --repo mygogocash/gogocash-monorepo --undo'
[ "$(jq -r .isDraft "$T/state/pr.json")" = true ] && ok "  ...and the stub PR is a Draft" || bad "  ...stub PR left ready"
# --- default close-out: note once, unclaim, card stays open (M1, M5)
reset
expect "merge, note, unclaim, card left open" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT DONE' 'note posted' 'removed claimed:test-session' 'left open' '!issue close' '!project item-edit'
grep -q "abcdef123" "$T/state/issue.json" && ok "  ...note carries the merge sha" || bad "  ...merge sha missing from note"
[ "$(jq '[.comments[] | select(.body | contains("card-closeout pr=5313"))] | length' "$T/state/issue.json")" = 1 ] && ok "  ...one note with the marker" || bad "  ...marker count wrong"
: > "$T/state/calls.log"
expect "rerun is idempotent" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'already on #4365' '!issue comment' '!pr merge'
[ "$(jq '[.comments[] | select(.body | contains("card-closeout pr=5313"))] | length' "$T/state/issue.json")" = 1 ] && ok "  ...still one note" || bad "  ...note posted twice"
# --- failures give a non-zero exit (M5)
reset; echo 403 > "$T/state/delete"
expect "branch delete 403 -> exit 6" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT INCOMPLETE' '!CLOSEOUT DONE'
reset; echo 422 > "$T/state/delete"
expect "branch already gone (422) -> exit 0" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'already gone' 'CLOSEOUT DONE'
reset; echo fail > "$T/state/comment"
expect "note fails -> exit 6, claim kept" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'FAILED: note' '!issue edit'
rm -f "$T/state/comment"; : > "$T/state/calls.log"
expect "rerun after failed note -> posts once, done" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'already merged' 'note posted' 'CLOSEOUT DONE'
reset; echo fail > "$T/state/project"
expect "Done fails with --close-card -> exit 6" 6 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'FAILED: set #4365 Status Done'
# --- --close-card (M1)
reset; edit issue.json '.labels += [{name: "awaiting-founder-proof"}]'
expect "--close-card, awaiting-founder-proof -> kept open" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'CARD KEPT OPEN' '!issue close'
reset; edit issue.json '.comments += [{body: "Merged; awaiting device proof on the founder phone"}]'
expect "--close-card, comment awaits device proof -> kept open" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'CARD KEPT OPEN' '!issue close'
reset; jq -n '[{number: 5311, title: "docs: part A", body: "Part of #4365"}, {number: 5313, title: "x", body: "Part of #4365"}]' > "$T/state/prs.json"
expect "--close-card, another open PR -> kept open" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'open PRs 5311' '!issue close'
reset; jq -n '[{number: 5400, title: "y", body: "Part of #43650"}]' > "$T/state/prs.json"
expect "--close-card, clean -> Done and closed" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'project item-edit 17' 'issue close 4365' 'CLOSEOUT DONE'
# --- token only reaches gh (L5)
grep -q '^gh issue close.*\[GH_TOKEN set\]' "$T/state/calls.log" && ok "gh calls get the token" || bad "gh calls lack the token"
# --- worktree cleanup with two run prefixes and one agent id (M2, L8)
reset
expect "cleanup across runs" 0 "$(run 5313 4365 "$SH" "$T/note.md" wf_deadbeef-abc wf_cafebabe-123 agent-0123456789abc)" 'CLOSEOUT DONE'
sed 's/^/      /' "$T/out" | grep -E 'removed|kept|deleted|UNPUSHED|DIRTY|LOCKED|IN USE'
gone() { [ ! -d "$W/$1" ] && ok "  removed $1" || bad "  $1 should be removed"; }
kept() { [ -d "$W/$1" ] && ok "  kept $1" || bad "  $1 should be kept"; }
gone wf_deadbeef-abc-1; kept wf_deadbeef-abc-2; gone wf_deadbeef-abc-3; kept wf_deadbeef-abc-4
kept wf_deadbeef-abc-5; gone wf_deadbeef-abc-6; kept wf_deadbeef-abc-7
gone wf_cafebabe-123-1; gone wf_cafebabe-123-2; gone agent-0123456789abc; kept agent-0123456789abc-x; kept member-apis
cd "$T/main"
for b in feat/x-4365 r2-fix-4365; do git rev-parse -q --verify "refs/heads/$b" >/dev/null && bad "  branch $b should be deleted" || ok "  branch $b deleted"; done
git rev-parse -q --verify refs/heads/someone-else >/dev/null && ok "  branch someone-else kept" || bad "  branch someone-else deleted"
cd "$T"

kill "$LIVE" "$BUSY" 2>/dev/null
echo "closeout tests: $pass passed, $failn failed"
rm -rf "$T"
[ "$failn" = 0 ]
