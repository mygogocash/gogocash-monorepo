---
type: Directive
title: Working with the founder
description: How feedback arrives, how wide a diff should be, which browser and env to prefer, and maximize Depot + PostHog grant.
tags: [audience:internal, practice]
timestamp: 2026-07-28T00:00:00Z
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

## Drive browser work through Aside

When a task needs a real browser — production admin, Play Console, App Store
Connect, provider dashboards — use the **Aside browser**, not a Chrome session
launched inside Chrome and not the IDE preview tab. The founder has corrected
this more than once and restates it as a standing lock in session handovers,
because Aside is where the signed-in operator profiles live.

## Prefer dev over staging for mobile

For mobile, Android, and GoGoTrack work, prefer **Railway dev**
(`api-staging.gogocash.co`) over staging. Preflight already defaults there — see
[device-acceptance](../gototrack/device-acceptance.md).

## Maximize paid platform credits

We **subscribe to Depot** — prefer Depot runners, Depot CI, and Depot container
builds / bake cache over GitHub-hosted Actions. Do not leave subscription capacity
idle when a Depot path exists. Cutting Railway deploys over to Depot-built images
is still an explicit founder yes (deploy-path R1). See
[ci-workflows](../delivery/ci-workflows.md).

We also have a PostHog **startup program grant** — maximize high-leverage product
surfaces (flags, experiments, surveys, controlled replay soak, declarative
dashboards), not scaffolding alone. See
[posthog-telemetry](../platform/posthog-telemetry.md).

## Related

[role](./role.md), [alternative-mining](./alternative-mining.md),
[cost-budget](./cost-budget.md)
