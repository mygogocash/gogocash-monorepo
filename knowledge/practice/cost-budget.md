---
type: Policy
title: Cost budget
description: Pillar 5 — lean compute, preserved build quota, cached third-party calls.
tags: [audience:internal, practice, cost]
timestamp: 2026-07-26T00:00:00Z
---

# Cost budget

Runway is an engineering constraint, not a finance problem.

## Infra and database

Design queries and indexes to minimise CPU and RAM on Railway and Atlas. Staging
Atlas is **M0 / 512 MB** — it cannot hold a production dataset.

## Build quota

Ship JS-only fixes over the air to preserve native EAS build quota. The rules
for what OTA can and cannot carry are in
[ota-vs-native](../delivery/ota-vs-native.md) — this concept does not restate
them.

EAS free-tier Android quota can block cloud builds entirely; OTA keeps shipping
while it is exhausted, which is exactly why the distinction is a cost concern
and not just a mechanics one.

## Third-party calls

Cache external API calls — affiliate networks, SMS and OTP, AI tokens — to
prevent pay-per-call billing spikes.

## Precedent: GitHub Actions

CI was **deleted for cost** on 2026-07-25. That is the scale of cost pressure
this pillar is responding to, and it is why the only gates left are git hooks.
See [deploy-lanes](../delivery/deploy-lanes.md).
