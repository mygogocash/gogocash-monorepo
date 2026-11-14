---
type: Index
title: Platform
description: Toolchain and datastore facts that bite regardless of which app you are in.
tags: [audience:internal, platform]
timestamp: 2026-07-28T00:00:00Z
---

# Platform

Cross-cutting engineering facts — the monorepo toolchain and the database
underneath everything.

## Concepts

- [mongo-ops](./mongo-ops.md) — the kernel/glibc trap that crashes Railway Mongo
- [workspaces](./workspaces.md) — npm hoisting and module-resolution failures
- [typescript](./typescript.md) — TypeScript versions differ per workspace; swc makes every declared DTO field an own property, so test values, never presence
- [neon](./neon.md) — the database will move to Neon Postgres in Singapore; nothing has moved; the rules for the Neon project
- [backups](./backups.md) — what each backup layer covers, and the offsite gap
- [posthog-telemetry](./posthog-telemetry.md) — analytics-only PostHog rules, consent/replay/tracing gates, startup-grant maximize
- [ga4-telemetry](./ga4-telemetry.md) — consent-gated GA4 gtag on customer web, initial page_view race
