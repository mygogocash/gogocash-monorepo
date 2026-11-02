---
name: gogocash-card-delivery
description: >
  Deliver many Project 17 cards on mygogocash/gogocash-monorepo in parallel:
  live check, claim, build as a Draft PR, fresh review, fix rounds, merge only
  on a passing review plus a green CI gate on the exact head, then close the
  card. Bundles the workflow templates and shell scripts that delivered about
  30 cards on 1 and 2 Nov 2026. Use when the founder says "work through the
  board", "develop the cards in view N", "parallel development", "merge when
  reviews pass", "credit reset" or "resume the agents", or when many card
  agents must be launched, recovered after a usage limit or reboot, or closed out.
---

# Card delivery: many cards in parallel

This skill is the pipeline around the per-card loop. It does not repeat it:

- claim lock, ticket status comment, `Part of #N`: `gogocash-solve-issue`;
- commit, push, PR body, merge on green, cleanup: `gogocash-ship-pr`;
- what is yours to decide, and how to batch questions: `gogocash-founder-decisions`;
- filing follow-up tickets: `gogocash-issue-style`.

Scripts and their usage lines: `scripts/README.md`. Evidence: 41 PRs and about
120 fresh reviews on 2 Nov 2026 (#5307).

## 0. Durable session folder

A reboot wipes `/private/tmp`, and with it the run map and any script a
resumable run needs. Work from a durable folder:

```bash
export CARD_CLAIM_LABEL="claimed:claude-<session>"     # [a-z0-9._-], 50 chars max
export CARD_SCRATCH="$HOME/gogocash-pipeline/<session>"
mkdir -p "$CARD_SCRATCH" && cp -R .claude/skills/gogocash-card-delivery/scripts/. "$CARD_SCRATCH/"
printf 'card\tkind\ttask\trun\tpr\tnote\n' > "$CARD_SCRATCH/card-runs.tsv"   # the run map
```

Launch workflows from the copy (`$CARD_SCRATCH/workflows/card-build.js`), never
from the checkout, where a pull changes the bytes under a resumable run. Add a
row to the run map for every launch: card, script version and mode (`build-v1`,
`fix-v2 resume`), task id, workflow run id, PR, note.

Cards in view N: read the view's filter, then list its Ready items.

```bash
gh api graphql -F o=mygogocash -F p=17 -F v=<N> --jq .data.organization.projectV2.view \
  -f query='query($o:String!,$p:Int!,$v:Int!){organization(login:$o){projectV2(number:$p){view(number:$v){name filter}}}}'
gh project item-list 17 --owner mygogocash --limit 200 --format json --query '<filter> status:Ready' \
  --jq '.items[] | [.content.number, .status, .content.title] | @tsv'
```

## 1. Card lifecycle

| Step | Who | How |
| --- | --- | --- |
| Live check | main session | `python3 card-check.py <n>...`. A board export from earlier is stale; check right before claiming |
| Claim | main session | the claim label plus Status In progress (below), then check again |
| Build | `card-build.js` | live check again, test-first build, Draft PR, status comment, Status In review |
| Fresh review | workflow | rubric in section 3; report in `$CARD_SCRATCH/cards/<n>/` |
| Fix rounds | workflow | up to 2 in `card-build.js`; more with `card-fix.js` |
| Merge | main session only | `closeout.sh`: PASS on the head, plus `CI / CI gate` `completed success` on that head, merged with `--match-head-commit` |
| Close out | `closeout.sh` | card note, unclaim, Done, close, delete the branch and the run's clean worktrees |

Start a card only when its Status is Ready (or Backlog with a refined spec),
with no other `claimed:*` label, no assignee, no open PR naming it, and no
recent "working on it" comment. Otherwise skip it and say why.

```bash
R=mygogocash/gogocash-monorepo
gh label create "$CARD_CLAIM_LABEL" --repo $R --color FBCA04 --force \
  --description "Card claim lock. Remove when the PR merges or the claim is abandoned."
gh issue edit <n> --repo $R --add-label "$CARD_CLAIM_LABEL"
gh project item-edit 17 --owner mygogocash --url https://github.com/$R/issues/<n> --field Status --value "In progress"
python3 "$CARD_SCRATCH/card-check.py" <n>   # another claim appeared: remove only yours, skip
```

Launch, with absolute paths and `main` set to the primary checkout:
`Workflow({scriptPath: "<CARD_SCRATCH>/workflows/card-build.js", args: {card, title, main, sp: "<CARD_SCRATCH>", claimLabel}})`.
Merge only under the founder's words for this run ("merge when reviews pass")
or the standing P0/P1 rule in `gogocash-founder-decisions`; otherwise stop at
PASS and report. Write the card note (what merged as `@MERGE@`, when it goes
live, the Lows left as follow-ups), then
`closeout.sh <pr> <card> <run-prefix> <note> <reviewedHead>`. The workflow
returns `reviewedHead`; a head that moved after the PASS needs another review.
The run prefix is the workflow's worktree prefix, such as `wf_124b419f-dde`.

## 2. Every PR is a Draft

cursor[bot] merges any green ready PR within minutes. On 1 Nov #5138 merged at
11:23Z, two minutes after its CI went green and before its fresh review came
back FAIL with 2 High findings; #5149 had to carry the fixes. So every card PR
opens with `gh pr create --draft`, small ones included. Only `closeout.sh` marks
it ready, right before `gh pr merge --squash --match-head-commit <head>`. Bot
merge symptoms: the head stops updating after a push, and closing fails with
"already merged".

## 3. Fresh-review rubric

A separate agent that has not seen the build's reasoning, read-only for code.
It writes `review-r<k>.md`, posts one PR comment "Fresh-context review,
round k: PASS/FAIL (counts), head <sha>", and returns the verdict.

- **Severity.** PASS means no Critical, High or Medium finding. Lows do not
  block; they are recorded on the card at close-out.
- **Live regression first** on protected or shared paths (withdraw, rewards,
  referral, auto-pick, sign-in, anything every request runs): what changes for
  a user who never touches the feature? #5196 added an unindexed `$or`/`$expr`
  scan to every account-deletion cancel; on #5139 a crafted 6 MiB body
  blocked the event loop for 200 ms.
- **Mutants.** Break each key guard and see a test go red; compare test counts
  with a clean run. Unpinned tests were the top finding (33 of 41 PRs).
- **TZ=UTC.** Run the touched test folders under `TZ=UTC`: CI runs in UTC and
  the Macs in Bangkok. #5186 and #5284 went red in CI this way.
- **CI gate on the head** (`gate.sh <pr>`). Red for a reason in the PR, or no
  run at all because the PR conflicts with main (#5189), is High.
- **Two lenses for sign-in and money PRs**: pass `lenses: ["auth", "money"]`.
  Each round then runs one reviewer per lens, and PASS needs every lens.
- **Sibling sites.** Most extra rounds came from fixing the one site named
  while its sibling failed next round. Fixers grep for the whole class.

The prompts also attack the other recurring classes from the 2 Nov analysis:
stale cached data, races, mocks that do not match the API, money rounded
instead of cut, country-scoped roles treated as global, and lost focus.
Per-page prevention lives in `gogocash-admin-redesign-page` (#5311).

## 4. Parallelism and load

- Keep about **12 to 16 chains** on the 18-core machine (one chain is one
  card's build, review and fix agents). A workflow caps itself at
  min(16, CPUs - 2) agents. The 3-agent limit in `gogocash-founder-decisions`
  is for the 8 GB Mac; do not run this pipeline there.
- **Never wait for load below half the cores.** With a dozen chains it never
  drops, and agents that waited for it deadlocked. The rule is written into
  every workflow prompt.
- **Retry a failed pre-push gate at most 3 times**, 2 minutes apart, only when
  it fails on timeouts or flaky tests that pass alone. Then the agent returns
  `pushed: false` with its commit sha, and the main session pushes it
  (`ship.sh <card> <worktree> <branch>` with no paths).
- **Push coordinator.** If agents sit in a load-wait loop anyway, run
  `push-coord.sh` in the background. It releases each agent whose push already
  landed and pushes the rest one at a time.

## 5. Recovery

- **Usage limit ("credit reset", "resume the agents").** Resume one agent first
  and confirm it runs (a tool call lands, not another limit message), then the
  rest. Each resumed agent reads its own `git diff` before acting.
- **Reboot.** Re-read the run map in `$CARD_SCRATCH`. A build that died with
  work in its worktree: `card-finish.js` with `worktree`, `branch` and a `state`
  paragraph from `git log`. A worktree with nothing in it: claim stays, launch
  `card-build.js` again.
- **`resumeFromRunId`** replays only with the byte-identical script and args.
  Never edit a script that a resumable run still uses: copy it to
  `card-build-v2.js`, change the copy, and record the version in the run map.
- **Workflow agents cannot be messaged.** To change one's course, stop the
  workflow and relaunch (resume, `card-fix.js` or `card-finish.js`).
- **Stuck in a load wait after its push landed** (`gate.sh` shows the new
  head): stop the workflow and run `card-fix.js` with `startWithReview: true`
  and `round` set to the next review round.

## 6. Conflicts

- The fix round merges `origin/main` when `gh pr view <pr> --json mergeable`
  says CONFLICTING (CI never runs on a conflicting PR), keeping both sides'
  intent. The prompts say so; do it by hand for a PR outside a workflow.
- Route-inventory counts: `apps/api/src/audit/api-route-inventory.spec.ts` pins
  route counts, so parallel server PRs conflict there. Set the count to main's
  number plus this PR's delta and re-run the spec; git can auto-merge the wrong
  number.

## 7. Cross-session rules

- Never remove or reuse another session's `claimed:*` label. `card-check.py`
  prints TAKEN for it; skip the card.
- Find live peer sessions with ListAgents and coordinate with SendMessage.
  For sessions that are not listed, leave a dated note at the top of
  `~/gogocash-pipeline/queue.md`.
- A merge sweep (even under a blanket "if ci pass merge it") skips every Draft
  whose card carries another session's claim, and tells the owner instead. On
  2 Nov a sweep merged #5204 while its owner's review loop was still open; the
  next review found a Medium test gap, and #5271 had to follow.
- Merges stay in the main session. Workflow agents never merge or mark ready.

## 8. Follow-ups

- Record each passing review's Lows on the card in the close-out note, as
  follow-ups. File tickets for them only when the founder asks.
- Collect founder questions in one file (`$CARD_SCRATCH/founder-questions-pending.md`)
  and send them as one numbered batch with a recommended default per item, in
  the shape from `gogocash-founder-decisions`. After his answer, record each
  decision on its card first, then file any tickets, then build the follow-up
  PRs.
