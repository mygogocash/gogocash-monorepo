---
type: Policy
title: Stacked PRs
description: Do not stack a new PR on an open PR for the same card; wait until it merges, then branch from main. Other splits stay stacked and verifiable, with stack order in the body. CI stays main-base only until the founder opens Depot cost.
tags: [audience:internal, delivery, agents]
timestamp: 2026-11-01T00:00:00Z
---

# Stacked PRs

Prefer several small, reviewable PRs over one giant diff. Median merged PRs here
sit near ~370 LOC; once counted lines (see
[`scripts/pr-size.mjs`](../../scripts/pr-size.mjs)) cross ~400, split.

## Same card: do not stack on an open PR

A card is one GitHub issue. If an open PR already references that card
(`Part of #<n>` in the body, or `(#<n>)` in the title), do **not** open a new
PR whose base is that open PR, or any other open PR, for the same card. Wait
until the base PR merges, then branch the next change from `main`.

A stack is for separate verifiable units that are not a second open PR on one
card. Two open layers must not both say `Part of #<n>` for the same `n`.
Claiming the card first is [card claim lock](../practice/card-claim-lock.md).

This does not change the size advisory, the stack-order body block below, or
the rule that CI on non-`main` bases stays off until the founder decides.

## What "stacked" means

A stack is an ordered chain of PRs where each PR's **base** is the previous PR's
**head branch** (not always `main`):

```
main
  └─ pr-1 (base: main)        ← merges first
       └─ pr-2 (base: pr-1)   ← merges second
            └─ pr-3 (base: pr-2)
```

Each layer must be a **verifiable unit**: its own test-first evidence, its own
blast radius, and independently reviewable without the later layers.

## How to open a stack

1. Branch the first unit from up-to-date `main`. Open PR #N with `--base main`.
2. Branch the next unit from the previous head (not from `main`). Open PR #N+1
   with `--base <previous-branch>`. Skip this step when the next unit is the
   same card as an open PR: wait for that merge, then branch from `main`.
3. Repeat. Keep each counted diff under the advisory warn threshold when
   practical (`node scripts/pr-size.mjs --base <base> --head HEAD`).
4. Rebase / restack from the bottom when `main` or a lower layer moves.

With `gh`. Every PR opens as a Draft, because cursor[bot] merges a green PR
that is ready (`.claude/skills/gogocash-ship-pr/SKILL.md`):

```bash
gh pr create --draft --base main --head <branch-1> --title "…" --body-file …
gh pr create --draft --base <branch-1> --head <branch-2> --title "…" --body-file …
```

## Stack order in the PR body

Every PR in a stack must say where it sits. Put this block near the top of the
body (also useful for non-stacked small PRs as `Stack: single`):

```markdown
## Stack

- Order: 2 of 3
- Base branch: `cursor/feat-foo-part1`
- Depends on: #1234 (must merge first)
- Unlocks: #1236
- Merge order: #1234 → **this** → #1236
```

Rules:
- Lowest layer targets `main` and lists every dependent PR above it.
- Middle / top layers name the exact base branch and the PR they depend on.
- Do not claim "CI green on this stack layer" unless this PR's base is `main`
  (see below).

## Size advisory

`node scripts/pr-size.mjs` reports counted LOC excluding lockfiles and generated
paths. It **warns** at ≥400 and **flags** at ≥1,000. The script is advisory: it
always exits 0 on size findings and must not be wired into `ci-gate`.

## CI on stacked bases — founder decision (not enabled)

Today `.depot/workflows/ci.yml` and `.depot/workflows/devsecops.yml` trigger
`pull_request` only for base **`main`**. A stacked PR whose base is another
feature branch **does not get Depot CI**.

Widening `pull_request: branches` to every base would run CI on each stack
layer and burn Depot minutes on every synchronize. **That change is a founder
call about Depot cost.** Agents document the option; they do **not** enable it.

Until that decision:

- Land the bottom of the stack (base `main`) first so CI runs there.
- Treat upper layers as review + local/`pre-push` proof until they retarget
  `main` after lower layers merge, or until the founder enables non-main bases.
- Keep `automerge.yml` main-only regardless.

## Out of scope here

- Closing stale giant PRs (founder-only).
- Bugbot / machine review layers.
- Auto-merge or auto-label wiring.
