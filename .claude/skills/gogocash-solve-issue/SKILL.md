---
name: gogocash-solve-issue
description: >
  Work a GitHub issue on mygogocash/gogocash-monorepo from reading to a closed
  ticket. Use when the founder says "review and solve <issue URL or #N>", asks
  to sweep or work through ticket issues, asks to close tickets that are
  already solved, or asks whether ticket status was updated. Claim the card
  before starting; stop if it is already claimed or has an open Part of PR.
---

# Solve an issue and close the loop on GitHub

Filing and labels: `gogocash-issue-style`. Shipping: `gogocash-ship-pr`. Claim
lock: `docs/agents/claim-lock.md` and `knowledge/practice/card-claim-lock.md`.
A code fix is not done until the ticket says so. The founder had to ask for the
status update nine times.

## 1. Claim the card. This step is required first.

Do this before reading for scope, branching, or editing. A card is one issue.

```bash
export GH_TOKEN="$(gh auth token --user KunanonJ)"
gh pr list --repo mygogocash/gogocash-monorepo --state open --search "Part of #<n> in:body" --json number,title,url
gh issue view <n> --repo mygogocash/gogocash-monorepo --json labels --jq '[.labels[].name | select(startswith("claimed:"))]'
```

Also treat an open PR whose title references `(#<n>)` for this card as a lock.
Match the whole issue number (`#501` is not `#5011`).

- If an open `Part of #<n>` PR or any `claimed:` label exists, **stop and
  report** that PR and/or label. Do not start.
- If neither exists, create your label on first use and add it:

```bash
gh label create "claimed:<agent-or-session>" --repo mygogocash/gogocash-monorepo \
  --color FBCA04 \
  --description "Card claim lock. Remove when the PR merges or the claim is abandoned." \
  --force
gh issue edit <n> --repo mygogocash/gogocash-monorepo --add-label "claimed:<agent-or-session>"
```

The suffix is a lowercase session id (`[a-z0-9._-]`, full name ≤ 50
characters). Re-read labels and open PRs. If another session's claim or
`Part of #<n>` PR appeared, remove only your label and stop.

## 2. Read the whole ticket

```bash
export GH_TOKEN="$(gh auth token --user KunanonJ)"
gh issue view <n> --repo mygogocash/gogocash-monorepo --comments
```

Real scope often sits in a comment that contradicts the description. Stop and
ask only when the ticket or a comment says an **owner decision** is pending, or
when the issue is labelled `solve: human`. An explicit "solve" is otherwise the
go-ahead.

## 3. Check it is not already solved

```bash
git fetch origin main
git log origin/main --oneline --grep="#<n>\b"
gh pr list --repo mygogocash/gogocash-monorepo --state all --search "<n>"
git log origin/main --oneline -S '<key constant, merchant id or function>'
```

Parallel sessions ship the same problem under other ticket numbers the same
day. On 27 Oct, #4156 fixed Lotus's order lines under #3093 while #3708 was
being worked, and a second, worse fix was approved before anyone looked. So
also read the file you are about to change on `origin/main`, not in an old
checkout.

If main already fixes it, verify the fix still holds, then skip to step 6 and
close the ticket with that evidence. Remove your `claimed:` label in that same
update.

## 4. Distrust the ticket's "what exists today"

Trace each claim through the code path: call site to callee, provider to writer,
and `git log -S <constant>` for when a value stopped being the policy. Do not
just grep the name. A constant that survived a refactor as a fallback still
greps "alive". Claims that make the work **smaller** need the most scrutiny. If
a claim is wrong, post the corrected table as a comment.

## 5. Fix test-first, then ship only as far as authorised

Reproduce RED, fix, GREEN (`gogocash-app-testing` / `gogocash-api-testing`).

| Request | Ship how far |
| --- | --- |
| "review and solve #N" | Stop at a verified local fix. Report the receipts and ask "commit+pr?" |
| …plus "commit+pr" / "if ci pass merge it" | Ship with `gogocash-ship-pr`, as far as those words go |

The commit and PR say `Part of #<n>`. The house style never uses `Closes`, so
**nothing closes the ticket automatically**.

Do not open a new PR stacked on another open PR for this card. Wait until that
PR merges, then branch from `main`. See `knowledge/delivery/stacked-prs.md`.

## 6. Update the ticket. This step is required.

Post the update as soon as a PR exists: when it is merged, or when it is opened
if no merge was authorised. Do not wait to be asked.

```bash
gh issue comment <n> --repo mygogocash/gogocash-monorepo --body-file /tmp/issue-<n>-status.md
```

Status comment shape:

```markdown
**Status: fixed in #<pr>** (merged `<short-sha>`; ships by OTA | needs native build | live on API after promote)

- What changed: <one line per surface, plain language>
- Verified: <test/command> PASS <count>; <RED-before-GREEN evidence>
- Proof: verify-gogocash artifacts attached on #<pr> (`.verify-evidence/` is gitignored — attach, never commit)
- Not done / needs a human: <dashboard step, device check, promote> or "nothing"
```

Before marking a PR ready for review, run `.cursor/skills/verify-gogocash/`
(doctor → drive → attach). A status comment that says Verified without PR-attached
proof is incomplete when the change has a user-visible path.

Then set the state:

| Outcome | Action |
| --- | --- |
| Fully solved and merged | `gh issue close <n> --reason completed` |
| Merged, but needs device or founder proof | Leave open, add `awaiting-founder-proof` |
| PR open, not merged | Leave open; the comment links the PR |
| Not reproducible or already fixed elsewhere | Comment with evidence, then `gh issue close <n> --reason "not planned"` |

Remove your `claimed:<agent-or-session>` label when the PR merges, when you
close the ticket as already fixed or not planned, or when you abandon the card
(no PR, or the PR is closed without merging). Keep it while your PR for this
card is still open. Never remove another session's `claimed:` label.

```bash
gh issue edit <n> --repo mygogocash/gogocash-monorepo --remove-label "claimed:<agent-or-session>"
```

## Batch ticket updates ("post batch N")

GitHub writes based on your own evidence (comments, closes, new issues) go out
in batches with one founder OK each.

1. One folder of drafts per batch (outside the repo), one file per ticket, plus
   an index: closes, comments, issues to file, decisions still open.
2. Show the founder the list and ask once: "post batch N".
3. Before posting, re-read each draft against everything learned since it was
   written. A draft that has gone stale gets corrected first, and you say so.
4. Fill placeholders at post time (`#PR_NUMBER`, a new issue's number), then
   post with a script: comments first, then closes.
5. Read back each ticket's last comment and state. A posted correction beats a
   wrong claim left on the ticket.

## Sweeps ("solve the tickets one by one")

Work **newest to oldest**, one issue at a time. Each issue gets its full loop
(fix, ship, status comment, state) before you open the next. At the end, report
a table: `issue | PR | merged SHA | ticket state`.

## Common mistakes

- Telling the founder "fixed" while the ticket still reads open with no comment.
- Closing with "done" and no PR, SHA, or verification.
- Building on the ticket's baseline without tracing it. #2608's premise cost a
  merged PR plus a correction.
- Starting a card that already has an open `Part of #<n>` PR or a `claimed:`
  label. #5017 repeated #5005 on #3885; #5011 followed a merged #4993 on #3668.
- Opening a new PR stacked on an open PR for the same card.
