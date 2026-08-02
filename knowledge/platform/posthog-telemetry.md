---
type: Policy
title: PostHog telemetry
description: Analytics-only PostHog rules — consent enforce, distinct preview project, replay/tracing/logs gates, startup-grant maximize.
tags: [audience:internal, platform, analytics]
timestamp: 2026-07-28T00:00:00Z
---

# PostHog telemetry

PostHog is **analytics-only**. Mongo/API remain authoritative for money,
consent, and audit records. Do not treat PostHog as a source of truth for
wallet balances, withdrawals, or PDPA audit trails.

Ops detail lives under `docs/posthog-*.md` (environments, phase-0 soak,
tracing, logs, replay, held surfaces, operating system).

## Hard constraints

- Production `SERVER_ANALYTICS_CONSENT_GATE` must stay **`enforce`**. Never roll
  production back to `shadow`.
- Preview/staging must use a **distinct PostHog project/key** — do not reuse
  the production project for soaks or resets.
- Feature flags are allowed only for **reversible UI** behavior — never money-path
  branching via flags.
- Web session replay stays at sample rate **`0` in production** until an
  explicit founder raise after a clean soak; preview may soak first at a low
  rate (e.g. `0.05`).
- API OTLP tracing to PostHog is kill-switched via `POSTHOG_TRACING_ENABLED`
  (sample via `POSTHOG_TRACING_SAMPLE_RATE`). API OTLP logs dual-write Nest
  Logger when `POSTHOG_LOGS_ENABLED=true` (see `docs/posthog-logs.md`). Web may
  set `logs` identity with `captureConsoleLogs: false`. Admin/native OTLP and
  AI Observability remain out of scope unless explicitly greenlit.
- Autonomous MCP mutations against PostHog stay disabled; prefer plan/apply from
  the declarative manifest when a personal API key is available.

## Startup grant

GoGoCash has a PostHog **startup program grant**. Prefer burning it on
high-leverage product surfaces already designed in-repo (flags, experiments,
surveys, controlled replay soak, web heatmaps, kill-switched API logs,
dashboards via declarative apply) — not only on platform scaffolding.

## Related

[scale-baseline](../practice/scale-baseline.md),
[fail-open-feature-flags](../compliance/fail-open-feature-flags.md),
[ci-workflows](../delivery/ci-workflows.md)
