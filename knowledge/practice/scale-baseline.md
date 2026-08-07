---
type: Policy
title: Scale baseline
description: Pillar 3 — decoupled domains, real telemetry, stateless where we actually can be.
tags: [audience:internal, practice, scale]
timestamp: 2026-07-27T00:00:00Z
---

# Scale baseline

## Decoupled architecture

Clean domain boundaries so services can scale horizontally. The API's **36
`*.module.ts` modules** across 37 top-level directories under `apps/api/src` are
the unit of that boundary — keep money-path modules (`point`, `withdraw`,
`involve`, `quest-task-engine`) from leaking into presentation concerns.

## Telemetry & monitoring

Structured error logging, metrics, and crash reporting wired in so production
issues are instantly traceable without a repro. PostHog carries product
telemetry — see [posthog-telemetry](../platform/posthog-telemetry.md) for
consent, replay, tracing, and analytics-only boundaries.

Sentry is installed in `apps/app` (`@sentry/react-native` ~7.11.0) and wired in
`src/observability/client.ts`, but stays **dormant by policy**: `Sentry.init()`
runs only when `EXPO_PUBLIC_SENTRY_DSN` resolves non-empty, and that DSN is unset
in every EAS and Railway profile. Treat crash reporting as *available but off*,
not as a live signal — nothing is captured today.

## ⚠️ Stateless — with a documented exception

The pillar says server instances stay stateless to facilitate dynamic cloud
auto-scaling. **Today they are not, and that is deliberate.**

The API runs its money cron **in-process**, which is why
[environments](../delivery/environments.md) pins API and admin to
**1 replica**. A second replica would double-run the cron against the money
path.

So the honest position is:

- Everything *except* the cron must be stateless.
- Horizontal scaling of the API is **blocked** until the cron is extracted to a
  scheduler or a leader-elected worker.
- Do not "fix" the replica count to satisfy this pillar. Extract the cron first.

This contradiction is recorded rather than resolved, because resolving it is a
real piece of work and not a config change.
