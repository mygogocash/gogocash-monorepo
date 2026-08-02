---
type: Policy
title: Cost budget
description: Pillar 5 — lean compute, Depot subscription maximize, preserved EAS quota, cached third-party calls.
tags: [audience:internal, practice, cost]
timestamp: 2026-07-28T00:00:00Z
---

# Cost budget

Runway is an engineering constraint, not a finance problem. Max runway, lean
compute.

## Infra & DB optimization

Design queries, caches, and indexes to minimise CPU and RAM across Railway and
managed databases. Staging Atlas is **M0 / 512 MB** — it cannot hold a
production dataset.

## Build & pipeline quota preservation

Prefer hot updates / dynamic deployment strategies where appropriate — ship
JS-only fixes over the air (Expo OTA) to conserve native EAS build quota. The
rules for what OTA can and cannot carry are in
[ota-vs-native](../delivery/ota-vs-native.md).

EAS free-tier Android quota can block cloud builds entirely; OTA keeps shipping
while it is exhausted, which is exactly why the distinction is a cost concern
and not just a mechanics one.

**Depot is subscribed** — the private repo runs **native Depot CI only**
(`.depot/workflows/*`); active GitHub Actions workflows are retired so we do not
burn private-repo Actions minutes. Maximize Depot runners, bake/cache, and GHCR
publish. Local git hooks remain load-bearing; see
[ci-workflows](../delivery/ci-workflows.md).

## Third-party API caching

Cache external service calls — affiliate networks, SMS/auth providers, AI token
calls — to prevent pay-per-call billing spikes.

## Precedent: GitHub Actions

CI was **deleted for cost** on 2026-07-25, lean-reintroduced on Depot runners,
then cut over to **native Depot CI** for the private repo. That pressure is why
we maximize the Depot subscription and keep hooks as the always-on gate. See
[deploy-lanes](../delivery/deploy-lanes.md).
