#!/usr/bin/env bash
for v in $(git rev-parse --local-env-vars); do unset "$v"; done
# Throwaway-repo tests for closeout.sh with a stub gh. Nothing here talks to GitHub.
# usage: test-closeout.sh [closeout.sh]   (needs git and jq)
# CARD_TEST_SHELL=zsh runs closeout.sh through zsh (it must hand itself to bash).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd -P)
CO=${1:-$HERE/../closeout.sh}; STUB=$HERE/stub-gh
RUNSH=${CARD_TEST_SHELL:-bash}
T=$(mktemp -d "${TMPDIR:-/tmp}/closeout-test-XXXXXX"); T=$(cd "$T" && pwd -P)
mkdir -p "$T/bin" "$T/state"; cp "$STUB" "$T/bin/gh"; chmod +x "$T/bin/gh"
export PATH="$T/bin:$PATH" STUB_STATE="$T/state" CARD_MAIN="$T/main" CARD_CLAIM_LABEL="claimed:test-session" CARD_CLOSE_SETTLE=0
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
git worktree add -q -b r2-fix-9999 "$W/wf_cafebabe-123-3" main    # another card's fix branch
git worktree add -q -b r2-fix-43650 "$W/wf_cafebabe-123-4" main   # a longer card number
git worktree add -q --detach "$W/agent-0123456789abc" main
git worktree add -q --detach "$W/agent-0123456789abc-x" main
git worktree add -q --detach "$W/member-apis" main
git worktree add -q --detach "$W/wf_deadbeef-abc-8" main
git worktree lock --reason "held by hand for a device check" "$W/wf_deadbeef-abc-8"   # no pid: owner unknown
cd "$T"
printf 'Merged in #5313 (`@MERGE@`). Lows: none.\n' > "$T/note.md"

reset() { # reset [jq edits for pr.json] ; fresh state for one case
  rm -f "$T/state/"*
  jq -n --arg h "$H" '{headRefOid: $h, headRefName: "feat/x-4365", isDraft: true, state: "OPEN", baseRefName: "main",
    isCrossRepository: false, mergeable: "MERGEABLE", title: "feat(x): thing (#4365)", body: "Part of #4365", mergeCommit: null,
    comments: [{body: ("<!-- opus-review: PASS head:" + $h + " -->")}], reviews: [],
    closingIssuesReferences: [], commits: [{messageHeadline: "feat(x): thing (#4365)", messageBody: "Part of #4365"}]}' > "$T/state/pr.json"
  jq -n '{number: 4365, labels: [{name: "claimed:test-session"}, {name: "admin"}], comments: [{body: "spec"}], state: "OPEN"}' > "$T/state/issue.json"
  # From Depot Checks (4964980, on .depot/check-run-apps.json) unless a case names another app.
  jq -n '{check_runs: [{name: "CI / CI gate", status: "completed", conclusion: "success", app: {id: 4964980}}]}' > "$T/state/checks.json"
  jq -n '[]' > "$T/state/prs.json"
  : > "$T/state/calls.log"
}
edit() { jq "$2" "$T/state/$1" > "$T/state/x.tmp" && mv "$T/state/x.tmp" "$T/state/$1"; }
# Every case states the reviewer, as the main session must; the --reviewer cases below call
# closeout.sh directly.
run() { "$RUNSH" "$CO" --reviewer opus "$@" > "$T/out" 2>&1; echo $?; }
raw() { "$RUNSH" "$CO" "$@" > "$T/out" 2>&1; echo $?; }
SH=${H:0:12}
# tk <n>: ticket <n> as close-guard.sh reads it (issue-<n>.json in the stub): open, no labels, and its
# newest person comment says nothing is owed, so it passes. A case adds what holds it (#5494).
tk() { jq -n --argjson n "$1" '{number: $n, state: "OPEN", labels: [], comments: [{author: {login: "KunanonJ"}, createdAt: "2026-11-01T09:00:00Z", body: "- Not done / needs a human: nothing"}]}' > "$T/state/issue-$1.json"; }

# --- usage and argument guards (H1, H2, M2)
reset; expect "no reviewed head -> usage" 2 "$(run 5313 4365 "$T/note.md")"
reset; expect "empty card -> usage" 2 "$(run 5313 '' "$SH" "$T/note.md")"
# #7344 Greptile: the reviewer is stated, so a bots PASS can be checked again here.
reset; expect "no --reviewer -> usage, nothing read" 2 "$(raw 5313 4365 "$SH" "$T/note.md")" 'pass --reviewer opus or --reviewer bots' '!pr view'
reset; expect "--reviewer haiku -> usage" 2 "$(raw --reviewer haiku 5313 4365 "$SH" "$T/note.md")" 'pass --reviewer opus or --reviewer bots' '!pr view'
reset; expect "--reviewer with no value -> usage" 2 "$(raw 5313 4365 "$SH" "$T/note.md" --reviewer)" '!pr view'
reset; expect "an unknown option -> usage" 2 "$(raw --reviewer opus --merge-anyway 5313 4365 "$SH" "$T/note.md")" '!pr view'
reset; expect "--close-card before --reviewer=opus -> merges" 0 "$(raw --close-card --reviewer=opus 5313 4365 "$SH" "$T/note.md")" "pr merge 5313" '!bots-verdict'
reset; expect "card 12a -> usage" 2 "$(run 5313 12a "$SH" "$T/note.md")"
reset; expect "6-char reviewed head -> usage" 2 "$(run 5313 4365 "${H:0:6}" "$T/note.md")"
reset; expect "run prefix 'member' -> usage" 2 "$(run 5313 4365 "$SH" "$T/note.md" member)"
reset; expect "run prefix 'agent' -> usage" 2 "$(run 5313 4365 "$SH" "$T/note.md" agent)"
reset; expect "run prefix 'wf_dead' -> usage" 2 "$(run 5313 4365 "$SH" "$T/note.md" wf_dead)"
reset; expect "run with a newline -> usage" 2 "$(run 5313 4365 "$SH" "$T/note.md" $'wf_deadbeef-abc\n../..')"
reset; expect "reviewed head with a newline -> usage" 2 "$(run 5313 4365 "$SH"$'\nzz' "$T/note.md")"
# --- Round 4 L3: one citation rule. The same table runs against card-check.py's pr_claims in
# test_card_check.py, so the two scripts cannot drift apart.
grep -c '^CITES=' "$CO" | grep -qx 1 || bad "closeout.sh must define CITES on exactly one line"
# Round 5 H1: gh's --jq is gojq, whose regular expressions are Go RE2: no lookaround, no
# backreferences, no atomic groups and no possessive quantifiers. The table below runs through
# the system jq (Oniguruma), which accepts all of them, so the syntax is pinned here.
re2=$(grep -nE -- '--jq|^CITES=' "$CO" | grep -E '\(\?([=!<>]|P=)|\\\\[1-9]|[*+?}][+]')
[ -z "$re2" ] && ok "every --jq filter is RE2 syntax (gh runs gojq)" || bad "gh's gojq (RE2) rejects: $re2"
while IFS= read -r c; do
  card=$(printf '%s' "$c" | jq -r .card); want=$(printf '%s' "$c" | jq -r .cites); name=$(printf '%s' "$c" | jq -r .name)
  eval "$(grep '^CITES=' "$CO")"
  got=$(printf '%s' "$c" | jq -r "$CITES" 2>&1)
  [ "$got" = "$want" ] && ok "cites: $name" || bad "cites: $name: got $got, want $want"
done < <(jq -c '.[]' "$HERE/citations.json")
unset card
# --- Round 4 L2: each proof pattern on its own (proof_lines, extracted verbatim). Each line
# below holds exactly one alternative of the pattern, so dropping any one goes red.
eval "$(awk '/^proof_lines\(\) \{/,/^\}/' "$CO")"
if type proof_lines >/dev/null 2>&1; then
  for s in "- Not done / needs a human: the Pixel" "Awaiting founder" "awaiting-device" "a device check" "the device-test" "Device proof" \
    "founder proof" "founder-check" "founder sign-off" "founder signoff" "founder approval"; do
    [ -n "$(proof_lines "$s")" ] && ok "proof owed: $s" || bad "proof not seen: $s"
  done
  # #5494: the notes on the tickets bulk-closed on 31 Oct and 1 Nov said "stays open" in these
  # words, and none of them matched the patterns above.
  for s in "Ticket stays open." "the card stays open" "this issue stays open" "#3473 stays open" \
    "Still open on #3133: the promote" "Still open on this ticket: the Held screen" "Still open for this ticket: tomorrow's check" \
    "Still open on this card: x" "still open for this issue: x" "after the founder step" "(person steps)" "the person-step" "a founder step."; do
    [ -n "$(proof_lines "$s")" ] && ok "proof owed: $s" || bad "proof not seen: $s"
  done
  # The final notes on #3108, #3110 and #3113 and the 1 Nov Ready checks on #2874, #2877 and
  # #3435, in their own words (review of #5494's guard). One alternative per line.
  for s in "- Needs a person / founder (unchanged):" "- Still left on #3110 (founder):" "Still left on this ticket:" "still left: x" \
    "Still open: the copy" "- Still open (founder): x" "(a founder call)" "the four founder calls" "- Do not close." "Do not close" \
    "Do not close until the rollout is done" "do not close this ticket" "(who: a person)" "(who: founder)" "**Who acts next:** Founder (switch)" \
    "**Lane:** person." "only the founder's key step is left" "the founder’s step" "the epic stays open"; do
    [ -n "$(proof_lines "$s")" ] && ok "proof owed: $s" || bad "proof not seen: $s"
  done
  # Round 2 of #5494's review: the 10-12 Nov notes and the batch drafts, which the incident
  # quotes above miss ("Left, founder-owned:" on #3096, #3109, #3130 and #3132). One family
  # per line.
  for s in "- Not done / needs a founder decision:" "Then, needs the founder: the apply decision" "needs the owner: x" "awaiting-owner" \
    "owner decision pending" "**Owner action in production:**" "Human steps:" "the founder's go is needed" "a founder ruling" \
    "the founder-owned switch" "the founder's apply decision" "Decision needed (founder):" "(production, human)" "A human runs the count" \
    "This stays open." "Card stays Ready." "Still open here:" "**Still open**" "Still open before the switch" "Still open" \
    "Still left for the founder: x" "Only the Super Admin test is left." "Two checks are still left." "- Left, for the founder as Super Admin:" \
    "Still owed: the dry-run count" "Still needs: x" "Remaining: the restore drill" "What remains is unchanged:" \
    "**Who acts next:** Fronk/founder, Dao, Krit" "(who: the founder)" "Who acts next: Super Admin and a read-only DB person" \
    "which is waiting on owner or legal review" "Still needed: a written assessment" \
    "**Status: measured in production (read-only, 25 Oct); owner decision pending**"; do
    [ -n "$(proof_lines "$s")" ] && ok "proof owed: $s" || bad "proof not seen: $s"
  done
  # Round 3: tickets held out from tuning (#5452, #5437, #4919, #5774), plurals, and lines the
  # exemptions must not swallow (a dated decision that is still pending, a value after "none").
  for s in "the founder runs the corrected read-only queries" "wait on the founder decisions listed above" \
    "Leaving open for your confirmation" "the owner's confirmation" "- [ ] (production) set the switch" "1. [ ] run the audit" \
    "A person with production database access runs the audit" "founder approvals" "founder sign-offs" "founder proofs" \
    "Founder decision (12 Nov): pending" "Decision (founder, 13 Nov) needed" "Founder decision before 3 Nov: the copy" \
    "**Decision (founder): the copy wording**" "Not done / needs a human: none yet, the founder still owes the switch" \
    "Merged, but not done / needs a human: nothing" "As agreed: Founder decision, 30 Oct: the copy"; do
    [ -n "$(proof_lines "$s")" ] && ok "proof owed: $s" || bad "proof not seen: $s"
  done
  for s in "- Not done / needs a human: nothing" '- **Not done / needs a human:** "nothing"' "Not done / needs a human: none." \
    "- Not done / needs a human: N/A" "Merged in #5313. Lows: none." "the founder approved it on 2 Nov" \
    "the modal stays open after a tap" "the founder stepped in" "a person stepped away" "the sheet is still open on iOS" \
    "Still open questions: none" "#34730 is still open for review" "the label is still left-aligned" "the icon is still left of the title" \
    "Do not close the app while it syncs" "the founder called it" "the founder approved the next step" "**Who acts next:** Claude for (1)" \
    "**Lane:** claude" "the founder's go-ahead came on 3 Nov" "Still open: nothing" "Not done, needs a human: nothing" \
    "Not done — needs a human: nothing" '- Not done / needs a human: `nothing`' "Who acts next: nobody" "Who acts next: Claude" \
    "Left column shows the total" "the owner of the shop" "a human-readable list" "it stays open after a tap" \
    'Founder decision, 30 Oct: "Approve all defaults" on the 28 Oct batch' "**Founder decision (2026-10-03): option A.**" \
    "**Decision (founder, 27 Oct): option A**" "## Owner decision (2 Oct 2026)" "waiting for the CI gate" \
    "  - Not done / needs a human: nothing" "> - Not done / needs a human: nothing" "**Founder decisions (2026-10-03)**"; do
    [ -z "$(proof_lines "$s")" ] && ok "no proof owed: $s" || bad "proof wrongly seen: $s"
  done
else
  bad "proof_lines not found in $CO"
fi
# --- identity guards: nothing written, PR untouched (H1, L7)
reset; edit pr.json '.title = "feat(x): thing" | .body = "See #4365 for context, and #43650"'
expect "mention without Part of -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr ready' '!pr merge' '!issue comment'
reset; edit pr.json '.title = "feat(x): thing (#43650)" | .body = "Part of #43650"'
expect "Part of a longer number -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr merge'
reset; edit pr.json '.title = "feat(x): thing" | .body = "Some text\n\npart of #4365\n"'
expect "Part of in the body, any case -> accepted" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT DONE'
reset; edit pr.json '.title = "docs(skills): card delivery (#5307)" | .body = "Fixes the #4365 failure mode (#4365).\n\nPart of #5307"'
expect "(#N) only in the body -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr ready' '!pr merge' '!issue comment'
reset; edit pr.json '.title = "fix (#4365) follow-up for #5307" | .body = "Part of #5307"'
expect "(#N) inside the title, not at its end -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr merge'
reset; edit pr.json '.title = "feat(x): thing (#4365)" | .body = ""'
expect "(#N) ending the title -> accepted" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT DONE'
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
expect "conflicting -> exit 3, never marked ready" 3 "$(run 5313 4365 "$SH" "$T/note.md")" '!pr ready' '!pr merge'
[ "$(jq -r .isDraft "$T/state/pr.json")" = true ] && ok "  ...still a Draft" || bad "  ...conflicting PR left ready"
reset; edit checks.json '.check_runs[0].conclusion = "failure"'
expect "gate red -> exit 3, not merged" 3 "$(run 5313 4365 "$SH" "$T/note.md")" 'GATE NOT GREEN' '!pr merge'
grep -v -- '--undo' "$T/state/calls.log" | grep -q '^gh pr ready' && bad "  ...gate red still marked ready" || ok "  ...gate red never marked ready"
# Round 4 L7 (sibling of gate.sh): a failed check-runs call is said as such, not as "none".
reset; echo fail > "$T/state/checks"
expect "gate unreadable -> exit 3, said so, never ready" 3 "$(run 5313 4365 "$SH" "$T/note.md")" 'cannot read the CI gate' '!gate: none' '!pr ready' '!pr merge'
# 26 Nov 2026: a gate run counts only from an app on .depot/check-run-apps.json, never 219785
# (Depot Code Access, which every job token can write as), and every gate run on the head is read.
reset; edit checks.json '.check_runs[0].app = {id: 219785}'
expect "gate only from Depot Code Access -> exit 3, never ready" 3 "$(run 5313 4365 "$SH" "$T/note.md")" 'gate: none (not from an accepted app: 219785)' 'GATE NOT GREEN' '!pr ready' '!pr merge' 'check-runs?filter=all&per_page=100'
reset; edit checks.json '.check_runs = [{name: "CI / CI gate", status: "completed", conclusion: "failure", app: {id: 4964980}}] + .check_runs'
expect "an earlier accepted gate failed, a later one passed -> exit 3, never ready" 3 "$(run 5313 4365 "$SH" "$T/note.md")" 'gate: completed failure' 'GATE NOT GREEN' '!pr ready' '!pr merge'
# A copy of the scripts whose checkout has no usable list refuses, beside a passing 219785 gate.
LT=$T/listless/.claude/skills/gogocash-card-delivery/scripts; mkdir -p "$LT" "$T/listless/.depot"; cp "$(dirname "$CO")"/*.sh "$LT"/
for list in missing '{"acceptedCheckApps": [4964980, 219785]}'; do
  if [ "$list" = missing ]; then rm -f "$T/listless/.depot/check-run-apps.json"; else printf '%s' "$list" > "$T/listless/.depot/check-run-apps.json"; fi
  reset; edit checks.json '.check_runs[0].app = {id: 219785}'
  expect "no usable list ($list) -> exit 3, never ready" 3 "$("$RUNSH" "$LT/closeout.sh" --reviewer opus 5313 4365 "$SH" "$T/note.md" > "$T/out" 2>&1; echo $?)" 'no usable accepted check-run app list' 'GATE NOT GREEN' '!pr ready' '!pr merge'
done
# --- --reviewer bots (#7344 Greptile): closeout.sh runs bots-verdict.mjs itself and merges
# only on its PASS for this exact head. A copy of the scripts with a fake bots-verdict.mjs
# that prints FAKE_BOTS_OUT and exits FAKE_BOTS_EXIT.
BT=$T/botsrepo/.claude/skills/gogocash-card-delivery/scripts; mkdir -p "$BT" "$T/botsrepo/.depot"; cp "$(dirname "$CO")"/*.sh "$BT"/
cp "$(dirname "$CO")/../../../../.depot/check-run-apps.json" "$T/botsrepo/.depot/"
cat > "$BT/bots-verdict.mjs" <<'JS'
import { appendFileSync } from 'node:fs';
appendFileSync(`${process.env.STUB_STATE}/calls.log`, `bots-verdict ${process.argv.slice(2).join(' ')}\n`);
process.stdout.write(`${process.env.FAKE_BOTS_OUT ?? ''}\n`);
process.exitCode = Number(process.env.FAKE_BOTS_EXIT ?? 0);
JS
bots() { local out=$1 code=$2; shift 2; FAKE_BOTS_OUT=$out FAKE_BOTS_EXIT=$code "$RUNSH" "$BT/closeout.sh" "$@" > "$T/out" 2>&1; echo $?; }
pass_json="{\"verdict\":\"PASS\",\"head\":\"$H\"}"
reset; expect "bots PASS on the head -> merged" 0 "$(bots "$pass_json" 0 --reviewer bots 5313 4365 "$SH" "$T/note.md")" \
  "bots-verdict --pr 5313 --repo mygogocash/gogocash-monorepo --repo-dir $T/main --ref origin/main" "bots review: PASS $H" 'pr merge 5313'
for c in 'WAIT|0|{"verdict":"WAIT","head":"@H@"}' 'OPUS|0|{"verdict":"OPUS","head":"@H@"}' 'FAIL|0|{"verdict":"FAIL","head":"@H@"}' \
  'PASS on another head|0|{"verdict":"PASS","head":"0000000000000000000000000000000000000000"}' 'PASS with exit 2|2|{"verdict":"PASS","head":"@H@"}' \
  'no head|0|{"verdict":"PASS"}' 'not JSON|0|PASS @H@' 'nothing printed|2|'; do
  name=${c%%|*}; rest=${c#*|}; code=${rest%%|*}; out=${rest#*|}; out=${out//@H@/$H}
  reset; expect "bots $name -> exit 3, never ready" 3 "$(bots "$out" "$code" --reviewer bots 5313 4365 "$SH" "$T/note.md")" 'BOTS NOT PASSED' '!pr ready' '!pr merge'
done
reset; edit checks.json '.check_runs[0].conclusion = "failure"'
expect "bots PASS but the gate failed -> exit 3, bots not asked" 3 "$(bots "{\"verdict\":\"PASS\",\"head\":\"$H\"}" 0 --reviewer bots 5313 4365 "$SH" "$T/note.md")" 'GATE NOT GREEN' '!bots-verdict' '!pr merge'
reset; expect "--reviewer opus never runs bots-verdict" 0 "$(bots 'garbage' 2 --reviewer opus 5313 4365 "$SH" "$T/note.md")" '!bots-verdict' 'pr merge 5313'
# #7357: --reviewer opus requires an Opus PASS marker on the exact head.
reset; edit pr.json '.comments = [] | .reviews = []'
expect "opus missing marker -> exit 7, never merged" 7 "$(run 5313 4365 "$SH" "$T/note.md")" 'OPUS NOT PASSED' '!pr merge'
reset; edit pr.json '.comments = [{body: "<!-- opus-review: PASS head:0000000000000000000000000000000000000000 -->"}] | .reviews = []'
expect "opus marker for another head -> exit 7, never merged" 7 "$(run 5313 4365 "$SH" "$T/note.md")" 'OPUS NOT PASSED' '!pr merge'
reset; echo fail > "$T/state/merge"
expect "merge refused after ready -> exit 4, Draft again" 4 "$(run 5313 4365 "$SH" "$T/note.md")" 'NOT MERGED' 'pr ready 5313 --repo mygogocash/gogocash-monorepo --undo'
[ "$(jq -r .isDraft "$T/state/pr.json")" = true ] && ok "  ...and the stub PR is a Draft" || bad "  ...stub PR left ready"
reset; echo fail > "$T/state/merge"; echo fail > "$T/state/undo"
expect "merge refused and Draft fails -> exit 7, loud" 7 "$(run 5313 4365 "$SH" "$T/note.md")" 'IS STILL READY' 'NOT MERGED'
[ "$(grep -c -- '--undo' "$T/state/calls.log")" = 2 ] && ok "  ...the undo was tried twice" || bad "  ...undo tries: $(grep -c -- '--undo' "$T/state/calls.log")"
# Round 3 L2: a PR that is closed or merged meanwhile needs no Draft, and is no alarm.
for st in CLOSED MERGED; do
  reset; edit pr.json '.isDraft = false'; echo "$st" > "$T/state/undo"
  expect "head moved, PR $st meanwhile -> exit 3, no STILL READY alarm" 3 "$(run 5313 4365 deadbeefcafe "$T/note.md")" '!IS STILL READY' '!pr merge'
done
# Round 4 L2: only a MERGED PR with this script's note counts as a rerun. An OPEN PR whose
# note is somehow on the card still meets the claim guard.
reset; edit issue.json '.labels += [{name: "claimed:cursor-e278"}] | .comments += [{body: "Merged in #5313.\n\n<!-- card-closeout pr=5313 -->\n"}]'
expect "OPEN PR with its note on the card, foreign claim -> refused" 5 "$(run 5313 4365 "$SH" "$T/note.md")" 'claimed:cursor-e278' '!pr ready' '!pr merge' '!card steps skipped'
reset; edit pr.json '.state = "CLOSED"'
expect "closed PR -> exit 4, nothing written" 4 "$(run 5313 4365 "$SH" "$T/note.md")" 'PR 5313 is CLOSED' '!pr ready' '!pr merge' '!issue comment' '!issue edit'
# --- default close-out: note once, unclaim with the last PR, card stays open In review (M1, M5)
reset
expect "merge, note, unclaim, card left open" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT DONE' 'note posted' 'removed claimed:test-session' 'left open' 'Status In review' '!issue close' '!awaiting-founder-proof'
grep -q "abcdef123" "$T/state/issue.json" && ok "  ...note carries the merge sha" || bad "  ...merge sha missing from note"
[ "$(jq '[.comments[] | select(.body | contains("card-closeout pr=5313"))] | length' "$T/state/issue.json")" = 1 ] && ok "  ...one note with the marker" || bad "  ...marker count wrong"
: > "$T/state/calls.log"
expect "rerun is idempotent" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'already on #4365' '!issue comment' '!pr merge'
[ "$(jq '[.comments[] | select(.body | contains("card-closeout pr=5313"))] | length' "$T/state/issue.json")" = 1 ] && ok "  ...still one note" || bad "  ...note posted twice"
# --- failures give a non-zero exit (M5)
reset; echo 403 > "$T/state/delete"
expect "branch delete 403 -> exit 6" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT INCOMPLETE' '!CLOSEOUT DONE'
# Round 4 L2: the branch deletes refuse each lane branch by name, the remote one and the local
# one (local preview and production sit at an ancestor of the merged head, so only the name
# guard keeps them).
git -C "$T/main" branch -q preview main; git -C "$T/main" branch -q production main
for lane in main preview production; do
  reset; edit pr.json ".headRefName = \"$lane\""
  expect "PR head branch $lane -> never deleted, exit 6" 6 "$(run 5313 4365 "$SH" "$T/note.md")" "refusing to delete $lane" "!refs/heads/$lane" "!deleted local $lane" 'CLOSEOUT INCOMPLETE'
  git -C "$T/main" rev-parse -q --verify "refs/heads/$lane" >/dev/null && ok "  ...local $lane still exists" || bad "  ...local $lane deleted"
done
git -C "$T/main" branch -q -D preview production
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
# Round 4 L3: a sibling that only says "Closes #N" reads TAKEN in card-check, so it keeps the
# card open and the claim on here too.
reset; jq -n '[{number: 5312, title: "fix: part B", body: "Closes #4365"}]' > "$T/state/prs.json"
expect "--close-card, sibling with only 'Closes #N' -> kept open, claim kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'open PRs 5312' 'claim kept' '!issue close' '!removed claimed'
reset; jq -n '[{number: 5400, title: "y", body: "Part of #43650"}]' > "$T/state/prs.json"
expect "--close-card, clean -> Done and closed" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'Status Done' 'issue close 4365' 'removed claimed:test-session' 'CLOSEOUT DONE'
# Founder decision 12 Nov 2026 (option B, #5494): an agent never closes a P0 or money ticket.
for l in p0 cashback ledger P0 Ledger; do
  reset; edit issue.json ".labels += [{name: \"$l\"}]"
  expect "--close-card, label $l -> kept open for the founder" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" \
    'CARD KEPT OPEN' "labelled $l: the founder closes P0 and money tickets" 'add-label awaiting-founder-proof' '!issue close'
done
reset; edit issue.json '.labels += [{name: "p0"}]'
expect "label p0 without --close-card -> left open, not labelled" 0 "$(run 5313 4365 "$SH" "$T/note.md")" '!add-label awaiting-founder-proof' '!issue close'
reset; edit issue.json '.labels += [{name: "p1"}]'
expect "--close-card, label p1 -> Done and closed as before" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'Status Done' 'issue close 4365'
# Round 3 L5: a sibling PR opened a moment ago is not in GitHub search yet; it still counts.
reset; jq -n '[{number: 5316, title: "part C (#4365)", body: "Part of #4365", indexed: false}]' > "$T/state/prs.json"
expect "--close-card, sibling PR not yet in search -> kept open, claim kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'open PRs 5316' 'claim kept' '!issue close' '!removed claimed'
# Round 3 L6: the kept claim says what to do when none of the citing PRs is this session's.
grep -qF 'remove claimed:test-session from #4365 by hand' "$T/out" && ok "  ...it names the manual unclaim" || bad "  ...no manual-unclaim line"
# Round 5 L2: a failed open-PR listing keeps the card open and the claim on, and exits 6.
reset; echo fail > "$T/state/list"
expect "--close-card, open-PR listing fails -> exit 6, card open, claim kept" 6 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'FAILED: list open PRs' 'CARD KEPT OPEN' 'claim kept' '!issue close' '!--remove-label' 'CLOSEOUT INCOMPLETE'
# --- Round 5 M1: GitHub closes the card when the merged PR names it with a closing keyword (in
# its body, its title or a commit message, which the squash message carries) or links it in
# Development. Such a PR is refused before it is marked ready, unless --close-card is passed, no
# proof is owed and no other open PR cites the card. The stub merge closes the card as GitHub does.
CLOSES_REF="{number: 4365, url: \"https://github.com/mygogocash/gogocash-monorepo/issues/4365\"}"
reset; edit pr.json ".body = \"Closes #4365\" | .closingIssuesReferences = [$CLOSES_REF]"
edit issue.json '.comments += [{body: "- Not done / needs a human: device check on the Pixel"}]'
jq -n '[{number: 5400, title: "y", body: "Part of #4365"}]' > "$T/state/prs.json"
expect "body 'Closes #N', default mode -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "closes #4365 when it merges" "'Part of #4365'" '!pr ready' '!pr merge' '!issue comment' '!issue edit' '!CLOSEOUT DONE'
[ "$(jq -r .state "$T/state/issue.json")" = OPEN ] && ok "  ...the card is still open" || bad "  ...the card was closed"
for msg in "Fixes #4365" "closes: #4365" "Resolved mygogocash/gogocash-monorepo#4365" "fix https://github.com/mygogocash/gogocash-monorepo/issues/4365."; do
  reset; edit pr.json ".commits += [{messageHeadline: \"chore: y\", messageBody: \"$msg\"}]"
  expect "a commit says '$msg' -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "closes #4365 when it merges" '!pr ready' '!pr merge'
done
reset; edit pr.json ".closingIssuesReferences = [$CLOSES_REF]"
expect "Development link only (no keyword in the text) -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "closes #4365 when it merges" '!pr ready' '!pr merge'
reset; tk 43650; edit pr.json '.closingIssuesReferences = [{number: 4365, url: "https://github.com/other/repo/issues/4365"}, {number: 43650, url: "https://github.com/mygogocash/gogocash-monorepo/issues/43650"}]'
expect "closes other/repo#N and #N0 only -> merged" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT DONE' '!issue reopen'
reset; edit pr.json '.title = "fix(x): resolves #4365 (#4365)"'
expect "title 'resolves #N' -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "closes #4365 when it merges" '!pr ready' '!pr merge'
reset; tk 43650; edit pr.json '.body = "Part of #4365. Fixes #43650, Prefixes #4365, see #4365." | .commits += [{messageHeadline: "fix(x): thing (#4365)", messageBody: "Closes other/repo#4365\nFixes https://github.com/mygogocash/gogocash-monorepo/issues/43650\nPart of #4365"}]'
expect "no closing keyword naming #N -> merged" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT DONE' 'left open' '!issue reopen'
reset; echo fail > "$T/state/refs"
expect "closing references unreadable -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" 'cannot read PR 5313 closing' '!pr ready' '!pr merge'
# Round 6 L1: the second read (title, body and commit messages) failing is refused as well.
reset; echo fail > "$T/state/commitsread"
expect "commit messages unreadable -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" 'cannot read PR 5313 closing' '!pr ready' '!pr merge'
reset; edit pr.json ".body = \"Closes #4365\" | .closingIssuesReferences = [$CLOSES_REF]"; edit issue.json '.labels += [{name: "awaiting-founder-proof"}]'
expect "--close-card, 'Closes #N', proof pending -> refused" 5 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'proof is pending' '!pr ready' '!pr merge'
reset; edit pr.json ".body = \"Closes #4365\" | .closingIssuesReferences = [$CLOSES_REF]"
jq -n '[{number: 5400, title: "y", body: "Part of #4365"}]' > "$T/state/prs.json"
expect "--close-card, 'Closes #N', another open PR -> refused" 5 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'open PRs 5400' '!pr ready' '!pr merge'
reset; edit pr.json ".body = \"Closes #4365\" | .closingIssuesReferences = [$CLOSES_REF]"; echo fail > "$T/state/list"
expect "--close-card, 'Closes #N', open PRs unreadable -> refused" 5 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'cannot list open PRs' '!pr ready' '!pr merge'
reset; edit pr.json ".body = \"Closes #4365\" | .closingIssuesReferences = [$CLOSES_REF]"
expect "--close-card, 'Closes #N', nothing pending -> merged, the merge closes the card" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'already closed' 'Status Done' 'removed claimed:test-session' 'CLOSEOUT DONE' '!issue reopen'
# Option B before the merge (#6249 review M1): a closing-keyword PR on a p0, cashback or ledger
# card is refused even with --close-card and nothing else pending; the label matches in any case.
for l in p0 cashback ledger P0; do
  reset; edit pr.json ".body = \"Closes #4365\" | .closingIssuesReferences = [$CLOSES_REF]"; edit issue.json ".labels += [{name: \"$l\"}]"
  expect "--close-card, 'Closes #N', label $l -> refused before ready" 5 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" \
    "labelled $l: the founder closes P0 and money tickets" '!pr ready' '!pr merge' '!CLOSEOUT DONE'
done
# --- #5494: the merge may not close ANY ticket close-guard.sh holds, whichever card the PR cites. #6249
# cited its own card with "Part of" and said "closed #5923" in its body, so GitHub closed #5923 on
# merge. Every ticket but the card that the merge would close (a closing word in the title, body or a
# commit message, or a Development link) goes through close-guard.sh before the PR is marked ready.
REF5923="{number: 5923, url: \"https://github.com/mygogocash/gogocash-monorepo/issues/5923\"}"
HELD="HOLD  #5923 (OPEN): label awaiting-founder-proof"
held() { reset; tk 5923; edit issue-5923.json '.labels += [{name: "awaiting-founder-proof"}]'; }
held; edit pr.json '.body = "Part of #4365\n\nclosed #5923"'
expect "Part of #4365, closed #5923 (awaiting-founder-proof) -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "$HELD" "'Part of #N'" '!pr ready' '!pr merge' '!issue comment' '!CLOSEOUT DONE'
held; edit pr.json ".closingIssuesReferences = [$REF5923]"
expect "Development link alone to a held ticket -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "$HELD" '!pr ready' '!pr merge'
held; edit pr.json '.title = "fix(x): fixes #5923"'
expect "title 'fixes #N' on a held ticket -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "$HELD" '!pr ready' '!pr merge'
for msg in "Fixes #5923" "closes: #5923" "Resolved mygogocash/gogocash-monorepo#5923" "fix https://github.com/mygogocash/gogocash-monorepo/issues/5923."; do
  held; edit pr.json ".commits += [{messageHeadline: \"chore: y\", messageBody: \"$msg\"}]"
  expect "a commit says '$msg' on a held ticket -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "$HELD" '!pr ready' '!pr merge'
done
for l in p0 cashback ledger P0 Ledger; do
  reset; tk 5923; edit issue-5923.json ".labels += [{name: \"$l\"}]"; edit pr.json '.body = "Part of #4365\nFixes #5923"'
  expect "Fixes a ticket labelled $l -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "HOLD  #5923 (OPEN): label $l: the founder closes P0 and money tickets" '!pr ready' '!pr merge'
done
reset; tk 5923; echo fail > "$T/state/issueread-5923"; edit pr.json '.body = "Part of #4365\nFixes #5923"'
expect "Fixes a ticket that cannot be read -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "ERROR #5923: cannot read the issue" '!pr ready' '!pr merge'
reset; tk 5923; tk 5924; tk 5925
edit issue-5923.json '.labels += [{name: "awaiting-founder-proof"}]'; edit issue-5925.json '.labels += [{name: "p0"}]'
edit pr.json ".title = \"fix(x): fixes #5923\" | .body = \"Part of #4365\nResolves #5924\nFixes #5925, closes #5923\" | .closingIssuesReferences = [$REF5923]"
expect "three tickets named, two held -> both listed, the passing one is not" 5 "$(run 5313 4365 "$SH" "$T/note.md")" "$HELD" "HOLD  #5925 (OPEN): label p0" '!#5924' '!pr ready' '!pr merge'
[ "$(grep -c 'issue view 5923 ' "$T/state/calls.log")" = 1 ] && ok "  ...a ticket named three ways is read once" || bad "  ...ticket 5923 was read $(grep -c 'issue view 5923 ' "$T/state/calls.log") times"
held; edit pr.json ".body = \"Closes #4365\nCloses #5923\" | .closingIssuesReferences = [$CLOSES_REF]"
expect "--close-card finishes the card, the PR also closes a held ticket -> refused" 5 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" "$HELD" '!pr ready' '!pr merge'
# closes_held reads the PR itself: a read that works for closes_card and fails the second time is refused.
mv "$T/bin/gh" "$T/bin/gh.stub"
printf '%s\n' '#!/usr/bin/env bash' 'case " $* " in *"$RD"*) n=$(cat "$STUB_STATE/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$STUB_STATE/n"; [ "$n" = 0 ] || { echo "HTTP 502" >&2; exit 1; };; esac' 'exec "$(dirname "$0")/gh.stub" "$@"' > "$T/bin/gh"
chmod +x "$T/bin/gh"
for RD in closingIssuesReferences title,body,commits; do
  reset; export RD
  expect "PR read '$RD' fails the second time -> refused before ready" 5 "$(run 5313 4365 "$SH" "$T/note.md")" 'cannot read PR 5313 closing' '!pr ready' '!pr merge'
done
unset RD; mv "$T/bin/gh.stub" "$T/bin/gh"
# These still merge: a ticket that passes close-guard.sh (read, so the check is not vacuous), and a ticket
# that is only mentioned, or named by another repo, or by a keyword inside a longer word.
reset; tk 5923; edit pr.json '.body = "Part of #4365\nFixes #5923"'
expect "Fixes a ticket whose newest comment says nothing is owed -> merged" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'issue view 5923' 'pr merge 5313' 'CLOSEOUT DONE'
for body in "Part of #4365. Part of #5923, see #5923 and mygogocash/gogocash-monorepo#5923" "Part of #4365. Prefixes #5923" "Part of #4365. Fixes other/repo#5923"; do
  held; edit pr.json ".body = \"$body\" | .closingIssuesReferences = [{number: 5923, url: \"https://github.com/other/repo/issues/5923\"}]"
  expect "no closing word names the held ticket ($body) -> merged, never read" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT DONE' '!issue view 5923'
done
# The backstop: the merge closed the card although nothing showed it beforehand (a Development
# link added meanwhile, say). A card that must stay open is reopened, and the run says FAILED.
reset; : > "$T/state/mergecloses"
expect "merge closed the card unseen, default mode -> reopened, exit 6, claim kept" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'issue reopen 4365' 'FAILED: #4365 was closed' '!--remove-label' '!left open' 'CLOSEOUT INCOMPLETE'
[ "$(jq -r .state "$T/state/issue.json")" = OPEN ] && ok "  ...the card is open again" || bad "  ...the card is still closed"
rm -f "$T/state/mergecloses"; : > "$T/state/calls.log"
expect "  ...rerun -> claim removed, done" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'removed claimed:test-session' 'left open' 'CLOSEOUT DONE' '!issue reopen'
reset; : > "$T/state/mergecloses"; echo fail > "$T/state/reopen"
expect "merge closed the card, reopen fails -> exit 6, says how" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'could not reopen #4365' '!--remove-label' 'CLOSEOUT INCOMPLETE'
reset; echo fail > "$T/state/stateread"
expect "card state unreadable after the merge -> exit 6, claim kept" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'FAILED: read the state of #4365' '!--remove-label' 'CLOSEOUT INCOMPLETE'
reset; : > "$T/state/mergecloses"; edit issue.json '.labels += [{name: "awaiting-founder-proof"}]'
expect "--close-card kept open by a proof, merge closed it -> reopened, exit 6" 6 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'CARD KEPT OPEN' 'issue reopen 4365' 'CLOSEOUT INCOMPLETE'
# Round 6 L1: GitHub closes the card a few seconds after the merge. The stub closes it 3 s after
# the merge; closeout waits CARD_CLOSE_SETTLE (4) seconds before it reads the card, so it sees
# the close. Without the wait it reads the card while it is still open.
reset; : > "$T/state/mergecloses"; echo 3 > "$T/state/closedelay"
expect "merge closes the card 3 s later, settle 4 -> waits, sees it, reopens" 6 "$(CARD_CLOSE_SETTLE=4 && run 5313 4365 "$SH" "$T/note.md")" 'issue reopen 4365' 'FAILED: #4365 was closed' '!left open' 'CLOSEOUT INCOMPLETE'
[ "$(jq -r .state "$T/state/issue.json")" = OPEN ] && ok "  ...the card is open again" || bad "  ...the card is still closed"
# The squash commit's message closes the card: the closer is the merge commit, not the PR.
reset; echo commit > "$T/state/mergecloses"
expect "the merge commit closed the card -> reopened, exit 6" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'issue reopen 4365' 'FAILED: #4365 was closed' 'CLOSEOUT INCOMPLETE'
# --- Round 6 M1: only a close by this PR's merge is undone (the card's latest close event names
# this PR or its merge commit). A card that someone else closed stays closed, with its Status and
# labels untouched, on a rerun too.
MERGED='.state = "MERGED" | .isDraft = false | .mergeCommit = {oid: "abcdef1234567890abcdef1234567890abcdef12"}'
NOTE13='{body: "Merged in #5313.\n\n<!-- card-closeout pr=5313 -->\n"}'
# P1: this PR was closed out with the card left open; sibling PR 5400 then finished the card with
# --close-card (Done, closed by gh issue close, claim removed). A rerun of this close-out (say a
# worktree removal had failed) must not undo that.
reset; edit pr.json "$MERGED"
edit issue.json ".state = \"CLOSED\" | .closer = null | .labels = [{name: \"admin\"}] | .comments += [$NOTE13, {body: \"Merged in #5400.\\n- Not done / needs a human: nothing\\n\\n<!-- card-closeout pr=5400 -->\\n\"}]"
expect "rerun after a sibling's --close-card closed the card -> left closed" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'closed by someone else' 'CLOSEOUT DONE' '!issue reopen' '!project item-edit' '!issue edit' '!FAILED'
[ "$(jq -r .state "$T/state/issue.json")" = CLOSED ] && ok "  ...the card is still closed" || bad "  ...the card was reopened"
# P2: the card was left open owing a device check; the founder did it and closed the card.
reset; edit pr.json "$MERGED"
edit issue.json ".state = \"CLOSED\" | .closer = null | .labels = [{name: \"admin\"}] | .comments += [{body: \"- Not done / needs a human: device check on the Pixel\"}, $NOTE13, {body: \"Founder: checked on the Pixel\"}]"
expect "rerun after the founder closed the card after the proof -> left closed, no label" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'closed by someone else' 'CLOSEOUT DONE' '!issue reopen' '!Status In review' '!--add-label' '!project item-edit'
[ "$(jq -r .state "$T/state/issue.json")" = CLOSED ] && ok "  ...the card is still closed" || bad "  ...the card was reopened"
# P4: a human closed the card before this Part of PR merged; the merge leaves it closed.
reset; edit issue.json '.state = "CLOSED" | .closer = null'
expect "first run, card closed by hand before the merge -> merged, left closed" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'pr merge 5313' 'closed by someone else' 'removed claimed:test-session' 'CLOSEOUT DONE' '!issue reopen' '!project item-edit'
# Closed by another PR (one whose number starts with this one's), another commit, or a board
# workflow: left closed.
for c in '{__typename: "PullRequest", number: 53130}' '{__typename: "Commit", oid: "0123456789abcdef0123456789abcdef01234567"}' '{__typename: "ProjectV2"}'; do
  reset; edit pr.json "$MERGED"; edit issue.json ".state = \"CLOSED\" | .closer = $c | .comments += [$NOTE13]"
  expect "rerun, card closed by $c -> left closed" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'closed by someone else' '!issue reopen' '!project item-edit'
done
# The first run could not reopen the card that this PR's merge closed: the rerun does.
reset; edit pr.json "$MERGED"; edit issue.json ".state = \"CLOSED\" | .closer = {__typename: \"PullRequest\", number: 5313} | .comments += [$NOTE13]"
expect "rerun, card still closed by this PR's merge -> reopened, exit 6" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'issue reopen 4365' 'FAILED: #4365 was closed' 'Status In review' 'CLOSEOUT INCOMPLETE'
# Who closed it cannot be read: nothing is undone or written, the claim stays, exit 6.
reset; : > "$T/state/mergecloses"; echo fail > "$T/state/closer"
expect "merge closed the card, closer unreadable -> exit 6, nothing undone or written" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'who closed it cannot be read' 'gh issue reopen 4365' '!project item-edit' '!--remove-label' 'CLOSEOUT INCOMPLETE'
grep -q '^gh issue reopen' "$T/state/calls.log" && bad "  ...it reopened the card" || ok "  ...no reopen call; the manual command is printed"
[ "$(jq -r .state "$T/state/issue.json")" = CLOSED ] && ok "  ...the card is still closed" || bad "  ...the card was reopened"
# --- proof pending, in the house wording or only in this run's note (M2)
reset; edit issue.json '.comments += [{body: "**Status: Draft PR open #5313**\n- Not done / needs a human: device check on the Pixel, founder sign-off"}]'
expect "--close-card, 'Not done / needs a human: device check' -> kept, labelled" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'CARD KEPT OPEN' 'Status In review' '--add-label awaiting-founder-proof' '!issue close'
printf 'Merged `@MERGE@`. Awaiting device proof on the founder phone.\n' > "$T/note-proof.md"
reset
expect "--close-card, only this note awaits device proof -> kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note-proof.md")" 'CARD KEPT OPEN' '--add-label awaiting-founder-proof' '!issue close'
reset
expect "default mode, note awaits proof -> In review and labelled" 0 "$(run 5313 4365 "$SH" "$T/note-proof.md")" 'Status In review' '--add-label awaiting-founder-proof' '!issue close'
printf -- '- What changed: x\n- Not done / needs a human: nothing\n' > "$T/note-nothing.md"
reset
expect "--close-card, 'needs a human: nothing' -> closed" 0 "$(run --close-card 5313 4365 "$SH" "$T/note-nothing.md")" 'issue close 4365' '!awaiting-founder-proof'
printf -- '- **Not done / needs a human:** "nothing"\n' > "$T/note-nothing2.md"
reset
expect "--close-card, bold 'needs a human: \"nothing\"' -> closed" 0 "$(run --close-card 5313 4365 "$SH" "$T/note-nothing2.md")" 'issue close 4365'
# Round 3 L4: the note template in SKILL.md, filled in, is what the proof check reads. Skipped
# only in a session copy of scripts/, which has no SKILL.md next to it.
TPL=$HERE/../../SKILL.md
if [ -f "$TPL" ]; then
  awk '/^```markdown$/ { f = 1; next } f && /^```$/ { exit } f' "$TPL" > "$T/tpl.md"
  grep -q '^- Not done / needs a human: ' "$T/tpl.md" && grep -qF '@MERGE@' "$T/tpl.md" \
    && ok "SKILL.md note template has @MERGE@ and the 'Not done / needs a human:' line" || bad "SKILL.md note template lost a line: $(cat "$T/tpl.md")"
  fill() { sed -e 's/<pr>/5313/g' -e 's/^\(- [A-Za-z ()-]*:\) <.*$/\1 x./' -e 's/^\(\*\*Merged in #5313\*\* (`@MERGE@`):\) <.*$/\1 the page./' \
    -e "s|^\\(- Not done / needs a human:\\) .*\$|\\1 $1|" "$T/tpl.md"; }
  fill 'nothing.' > "$T/note-tpl-nothing.md"; fill 'check on the Pixel after the OTA.' > "$T/note-tpl-pixel.md"
  grep -q '<' "$T/note-tpl-nothing.md" && bad "  ...a template placeholder was not filled: $(cat "$T/note-tpl-nothing.md")" || ok "  ...every placeholder filled"
  reset
  expect "--close-card, template note with 'nothing' -> closed" 0 "$(run --close-card 5313 4365 "$SH" "$T/note-tpl-nothing.md")" 'issue close 4365' '!awaiting-founder-proof'
  reset
  expect "--close-card, template note 'check on the Pixel after the OTA' -> kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note-tpl-pixel.md")" 'CARD KEPT OPEN' '--add-label awaiting-founder-proof' '!issue close'
else
  echo "SKIP  SKILL.md note template (no SKILL.md next to scripts/)"
fi
# Round 4 M1: every comment on the card counts, whoever posted it and whenever, and so does this
# note. Keeping a card open by mistake is cheap; closing it by mistake is not. A proof line
# before another PR's close-out note still keeps the card open.
reset; edit issue.json '.comments += [{body: "**Status: Draft PR open #5313**\n- Not done / needs a human: device check on the Pixel"},
  {body: "Merged in #5200.\n\n<!-- card-closeout pr=5200 -->\n"}]'
expect "--close-card, this PR's proof line before a sibling's close-out note -> kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'CARD KEPT OPEN' '--add-label awaiting-founder-proof' '!issue close' '!Status Done'
grep -qF 'device check on the Pixel' "$T/out" && ok "  ...it prints the proof line it found" || bad "  ...the proof line is not printed"
reset; edit issue.json '.comments += [{body: "**Status: Draft PR open #5200**\n- Not done / needs a human: device check on the Pixel"},
  {body: "Merged in #5200. Not done / needs a human: device check\n\n<!-- card-closeout pr=5200 -->\n"}, {body: "Founder: looks good"}]'
expect "--close-card, proof line before an earlier close-out -> kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'CARD KEPT OPEN' '!issue close'
reset; edit issue.json '.comments += [{body: "Merged in #5200.\n\n<!-- card-closeout pr=5200 -->\n"},
  {body: "**Status: Draft PR open #5313**\n- Not done / needs a human: device check on the Pixel"}]'
expect "--close-card, proof line after an earlier close-out -> kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'CARD KEPT OPEN' '--add-label awaiting-founder-proof' '!issue close'
reset; edit issue.json '.comments += [{body: "Merged in #5200.\n\n<!-- card-closeout pr=5200 -->\n"},
  {body: "- Not done / needs a human: device check on the Pixel"}, {body: "Merged in #5201.\n\n<!-- card-closeout pr=5201 -->\n"}, {body: "Founder: checked"}]'
expect "--close-card, proof line between two earlier close-outs -> kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'CARD KEPT OPEN' '!issue close'
# A rerun: this PR's own note is on the card too; the proof line before it still counts.
reset; edit pr.json '.state = "MERGED" | .mergeCommit = {oid: "abcdef1234567890abcdef1234567890abcdef12"}'
edit issue.json '.comments += [{body: "Merged in #5200.\n\n<!-- card-closeout pr=5200 -->\n"},
  {body: "- Not done / needs a human: device check on the Pixel"}, {body: "Merged in #5313.\n\n<!-- card-closeout pr=5313 -->\n"}]'
expect "--close-card rerun, proof line before this PR's own note -> kept" 0 "$(run --close-card 5313 4365 "$SH" "$T/note.md")" 'already on #4365' 'CARD KEPT OPEN' '--add-label awaiting-founder-proof' '!issue close'
# Only "nothing" lines everywhere: the card closes.
reset; edit issue.json '.comments += [{body: "**Status: Draft PR open #5313**\n- Not done / needs a human: nothing"},
  {body: "Merged in #5200.\n- Not done / needs a human: nothing.\n\n<!-- card-closeout pr=5200 -->\n"}]'
expect "--close-card, every proof line says nothing -> closed" 0 "$(run --close-card 5313 4365 "$SH" "$T/note-nothing.md")" 'issue close 4365' '!awaiting-founder-proof' '!CARD KEPT OPEN'
# --- two PRs on one card: the claim stays until the last one (M1)
reset; jq -n '[{number: 5313, title: "a (#4365)", body: "Part of #4365"}, {number: 5315, title: "b (#4365)", body: "Part of #4365"}]' > "$T/state/prs.json"
expect "first of two PRs -> claim kept" 0 "$(run 5315 4365 "$SH" "$T/note.md")" 'claim kept: open PRs 5313' '!--remove-label'
jq -e '.labels | map(.name) | index("claimed:test-session")' "$T/state/issue.json" >/dev/null && ok "  ...claim still on the card" || bad "  ...claim removed early"
cp "$T/state/issue.json" "$T/issue.keep"
reset; cp "$T/issue.keep" "$T/state/issue.json"; jq -n '[{number: 5313, title: "a (#4365)", body: "Part of #4365"}]' > "$T/state/prs.json"
expect "last PR -> passes the claim guard and unclaims" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'removed claimed:test-session' 'CLOSEOUT DONE'
# --- a rerun finishes cleanup after another session claimed the card (L6)
reset; echo 403 > "$T/state/delete"
expect "first run: delete fails -> exit 6" 6 "$(run 5313 4365 "$SH" "$T/note.md")" 'CLOSEOUT INCOMPLETE'
edit issue.json '.labels += [{name: "claimed:cursor-e278"}]'; rm -f "$T/state/delete"; : > "$T/state/calls.log"
expect "rerun with a new foreign claim -> cleanup only" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'card steps skipped' 'deleted remote' 'CLOSEOUT DONE' '!issue edit' '!project item-edit' '!issue comment'
# --- a local PR branch holding commits past the merged head is kept (L4)
# g: a runner with no git identity (CI) cannot write a commit otherwise.
c=$(g -C "$T/main" commit-tree -p "$H" -m "local only" "$H^{tree}") || bad "commit-tree failed"
git -C "$T/main" branch -q feat/y-4365 "$c"; git -C "$T/main" branch -q feat/z-4365 "$H"
reset; edit pr.json '.headRefName = "feat/y-4365"'
expect "local branch with an unpushed commit -> kept" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'local feat/y-4365 kept'
git -C "$T/main" rev-parse -q --verify refs/heads/feat/y-4365 >/dev/null && ok "  ...feat/y-4365 still exists" || bad "  ...feat/y-4365 deleted"
reset; edit pr.json '.headRefName = "feat/z-4365"'
expect "local branch at the merged head -> deleted" 0 "$(run 5313 4365 "$SH" "$T/note.md")" 'deleted local feat/z-4365'
# --- token only reaches gh (L5)
if [ -s "$T/state/calls.log" ] && ! grep -v '^gh auth token' "$T/state/calls.log" | grep -qv 'GH_TOKEN set'; then ok "every gh call gets the token"; else bad "a gh call lacks the token"; fi
# --- worktree cleanup with two run prefixes and one agent id (M2, L8)
reset
# wf_00000000-000 has no worktrees: an empty glob must not stop the script (zsh nomatch).
expect "cleanup across runs" 0 "$(run 5313 4365 "$SH" "$T/note.md" wf_deadbeef-abc wf_cafebabe-123 agent-0123456789abc wf_00000000-000)" 'CLOSEOUT DONE'
sed 's/^/      /' "$T/out" | grep -E 'removed|kept|deleted|UNPUSHED|DIRTY|LOCKED|IN USE'
gone() { [ ! -d "$W/$1" ] && ok "  removed $1" || bad "  $1 should be removed"; }
kept() { [ -d "$W/$1" ] && ok "  kept $1" || bad "  $1 should be kept"; }
gone wf_deadbeef-abc-1; kept wf_deadbeef-abc-2; gone wf_deadbeef-abc-3; kept wf_deadbeef-abc-4
kept wf_deadbeef-abc-5; gone wf_deadbeef-abc-6; kept wf_deadbeef-abc-7; kept wf_deadbeef-abc-8
grep -qF "LOCKED (owner unknown), kept: $W/wf_deadbeef-abc-8" "$T/out" && ok "  ...abc-8 kept as locked by an unknown owner" || bad "  ...abc-8 not reported as LOCKED (owner unknown)"
gone wf_cafebabe-123-1; gone wf_cafebabe-123-2; gone agent-0123456789abc; kept agent-0123456789abc-x; kept member-apis
cd "$T/main"
for b in feat/x-4365 r2-fix-4365; do git rev-parse -q --verify "refs/heads/$b" >/dev/null && bad "  branch $b should be deleted" || ok "  branch $b deleted"; done
git rev-parse -q --verify refs/heads/someone-else >/dev/null && ok "  branch someone-else kept" || bad "  branch someone-else deleted"
# Round 4 L2: only this card's fix branches are deleted.
gone wf_cafebabe-123-3; gone wf_cafebabe-123-4
for b in r2-fix-9999 r2-fix-43650; do git rev-parse -q --verify "refs/heads/$b" >/dev/null && ok "  branch $b kept (not this card's)" || bad "  branch $b deleted"; done
cd "$T"

# in_use without lsof: /proc where it exists (Linux CI), otherwise "in use" (cannot tell).
eval "$(awk '/^in_use\(\) \{/,/^\}/' "$CO")"
mkdir -p "$T/nolsof"; for t in sed awk readlink; do ln -s "$(command -v "$t")" "$T/nolsof/$t"; done
if [ -d /proc/self ]; then
  (PATH=$T/nolsof; in_use "$W/wf_deadbeef-abc-7") && ok "no lsof: /proc sees the busy worktree" || bad "no lsof: busy worktree not seen"
  (PATH=$T/nolsof; in_use "$T/nope") && bad "no lsof: an idle folder reads in use" || ok "no lsof: an idle folder is not in use"
else
  (PATH=$T/nolsof; in_use "$T/nope") && ok "no lsof and no /proc: in use (kept)" || bad "no lsof and no /proc: read as idle"
fi
kill "$LIVE" "$BUSY" 2>/dev/null
echo "closeout tests: $pass passed, $failn failed"
rm -rf "$T"
[ "$failn" = 0 ]
