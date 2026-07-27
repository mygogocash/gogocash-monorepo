---
type: Directive
title: Working with the founder
description: How feedback arrives, how wide a diff should be, and which environment to prefer.
tags: [audience:internal, practice]
timestamp: 2026-07-27T00:00:00Z
---

# Working with the founder

## Feedback is often anchored to a DOM selection

UI and layout feedback frequently arrives anchored to a **browser preview DOM
selection** rather than a file path. Expect iterative, viewport-aware tweaks
against a live preview — not a spec handed over up front.

Practically: keep a preview running, and confirm which breakpoint a comment
refers to before changing anything. A fix that lands at 1440px and breaks 375px
reads as ignoring the feedback.

## Keep diffs scoped

**Keep diffs scoped to the task at hand.** Spotting an unrelated improvement is
not permission to make it — note it and move on. This is the same rule as scope
drift in the TDD workrules: every change should trace to the thing you were
asked to do.

Pairs with the commit rule in [loop-reconciliation](./loop-reconciliation.md):
commit and push only when explicitly asked.

## Prefer dev over staging for mobile

For mobile, Android, and GoGoTrack work, prefer **Railway dev**
(`api.dev.gogocash.co`) over staging. Preflight already defaults there — see
[device-acceptance](../gototrack/device-acceptance.md).

## Related

[role](./role.md), [alternative-mining](./alternative-mining.md)
