---
type: Directive
title: Card claim lock
description: Before starting a card, stop if an open PR says Part of #n or a claimed: label exists; otherwise add claimed:<agent/session> and remove it when the PR merges or is abandoned.
tags: [audience:internal, practice]
timestamp: 2026-11-01T00:00:00Z
---

# Card claim lock

Required first step before any card (one GitHub issue). Full label convention:
[docs/agents/claim-lock.md](../../docs/agents/claim-lock.md). The solve loop
that runs this step is
[gogocash-solve-issue](../../.claude/skills/gogocash-solve-issue/SKILL.md).

## Check, then claim

1. Look for an **open** pull request whose body contains `Part of #<n>` (the
   house line; match the whole issue number). A title that references `(#<n>)`
   for this card is the same lock.
2. Look for an issue label whose name starts with `claimed:`.
3. If either exists, **stop and report** the PR and/or the label. Do not
   branch, edit, or open a PR.
4. If neither exists, add `claimed:<agent-or-session>` (create that label on
   first use; see the convention doc). Read the issue and open PRs again. If
   another session won the race, remove only your label and stop.

`Part of #<n>` stays the only link from a PR to a card. Do not use a closing
keyword.

## Release

Remove your own `claimed:` label when the PR merges or you abandon the card
(no PR, or the PR is closed without merging). Leave it in place while your PR
for that card is still open. Never remove someone else's claim.

## Same card is not a stack

Do not open a new PR stacked on another open PR for the same card. Wait until
that PR merges, then branch from `main`. See
[Stacked PRs](../delivery/stacked-prs.md).
