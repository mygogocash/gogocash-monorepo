---
name: gogocash-ship-pr
description: >
  Commit, push and open a PR on mygogocash/gogocash-monorepo, and optionally
  merge it and clean up. Use when the founder says "commit+pr", "commit+pr to
  main", "if ci pass merge it", "cleanup worktree and branch", "combine into 1
  pr", or asks whether finished work has been committed yet.
---

# Ship a PR: commit → push → PR → (merge) → (cleanup)

Merge and promote rules: `gogocash-promote`. Red CI: `gogocash-depot-ci`.

## What the words authorise

| Founder says | Do | Do not |
| --- | --- | --- |
| `commit+pr` | Commit, push, and open a **ready** PR (not a draft) | Merge |
| `… if ci pass merge it` | Also merge once `CI / CI gate` succeeds. **Do not ask again.** | Merge while the gate is red, queued, or missing |
| `… cleanup worktree and branch` | Also delete the remote and local branch, the worktree, and this session's leftovers | Leave "that one too" for them to point out |
| a bare "yes" to a multi-option question | Only the reversible option | Push, merge, or restart anything |

Promotion to preview or production is a separate instruction.

## 1. Scope and account

- List everything finished but not yet in a PR: `git status --short` and
  `git log origin/main..HEAD --oneline`. Ship it in **one PR** unless told
  otherwise. Separate commits inside it are fine. Stage explicit paths only.
- The `gh` account flips back to `kunanon-ui`, which cannot see the repo:

```bash
gh auth switch --user KunanonJ && gh auth setup-git
export GH_TOKEN="$(gh auth token --user KunanonJ)"
gh api repos/mygogocash/gogocash-monorepo --jq .permissions.push   # true
```

## 2. Commit and push

- **Branch:** `git switch -c <type>/<area>-<slug> --no-track`. A branch that
  tracks `origin/main` makes a plain push die with "upstream branch does not
  match".
- **Subject:** `type(scope): outcome`. The body is prose:
  1. the problem;
  2. the fix per surface (API / App / Admin);
  3. scope negations ("No new route, no payout change");
  4. the pinning test;
  5. `JS-only, OTA` or `needs a native build`;
  6. the flag posture;
  7. `Part of #N`.
- **Push:** `git push -u origin <branch>` in the background. The pre-push gate
  takes 7-13 minutes for `apps/app` and tests the *working tree*, so do not edit
  while it runs. If a different workspace fails on each try, the machine is
  overloaded: wait for `uptime` load below half the core count. No
  `--no-verify` unless the founder says so.
- **Confirm it landed.** Exit codes lie here:
  `git fetch origin <branch> && test "$(git rev-parse HEAD)" = "$(git rev-parse origin/<branch>)"`

## 3. Open the PR

```bash
gh pr create --repo mygogocash/gogocash-monorepo --base main --head <branch> \
  --title "<commit subject>" --body-file /tmp/pr-<branch>.md
```

Body:
- `## What`: the change per surface, OTA or native, and the flag posture.
- `## Verification`: each command with its PASS/FAIL count, plus RED-before-GREEN
  evidence.
- The attribution line.

Link the PR to the T3 thread when `link_pull_request` exists.

## 4. Merge on green

A new PR's rollup starts **empty** and reads as all-green. `gh pr checks
--watch` has the same flaw. Poll the gate by name:

```bash
gh api "repos/mygogocash/gogocash-monorepo/commits/<head-sha>/check-runs?filter=latest&per_page=100" \
  --jq '.check_runs[] | select(.name=="CI / CI gate") | "\(.status) \(.conclusion)"'
```

Keep polling until it prints `completed success`. No output means the gate has
not started. If it fails, fix it, push, and poll again. Then merge, bound to the
SHA you checked:
`gh pr merge <n> --squash --match-head-commit <head-sha>`.

## 5. Cleanup

Do this only after `gh pr view <n> --json state` shows `MERGED`.

1. Delete the remote branch.
2. Delete the local branch with `-D`. A squash is not an ancestor, so `-d`
   refuses.
3. Delete what this session created: `/tmp` scratch, other merged session
   branches, recovered copies.
4. Last: `git -C <primary checkout> worktree remove <path>`.

Report each deletion.

## Handoff

- The PR URL, the merge SHA, and the gate result.
- **OTA, or an iOS/Android build needed?** (`gogocash-ota-vs-native`)
- Whether promote is still pending.
- What was cleaned up.
