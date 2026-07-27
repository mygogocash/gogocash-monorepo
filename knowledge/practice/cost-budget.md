---
type: Policy
title: Cost budget
description: Pillar 5 — lean compute, preserved build quota, cached third-party calls.
tags: [audience:internal, practice, cost]
timestamp: 2026-07-27T00:00:00Z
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

When CI exists, cache runs effectively. Today the lean gate is git hooks — see
precedent below.

## Third-party API caching

Cache external service calls — affiliate networks, SMS/auth providers, AI token
calls — to prevent pay-per-call billing spikes.

## Precedent: GitHub Actions

CI was **deleted for cost** on 2026-07-25. That is the scale of cost pressure
this pillar is responding to, and it is why the only gates left are git hooks.
See [deploy-lanes](../delivery/deploy-lanes.md).
