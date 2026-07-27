---
type: Concept
title: Fail-open feature flags (postmortem class)
description: EXPO_PUBLIC_* flags treat unset as enabled — the repeating leak class.
tags: [audience:internal, compliance, delivery]
timestamp: 2026-07-27T00:00:00Z
---

# Fail-open feature flags

## Root cause (repeating)

Customer `EXPO_PUBLIC_ENABLE_*` flags resolve as **enabled unless the literal
string `"0"`** is present (`apps/app/src/config/featureFlags.ts`). Metro inlines
`process.env.EXPO_PUBLIC_*` at build time.

If a Docker `ARG` or EAS `env` entry is **omitted**, the value is `undefined` →
**enabled**. That is fail-open.

## Incidents

| When | Leak | Fix |
| --- | --- | --- |
| GoGoPass | PR #410 / `2e532f08` | Pin `"0"` + Dockerfile ARG default |
| Credit-score / My Rating | PR #859 / `0e3f2566` (2026-07-25) beta web | Dockerfile `ARG …=0` |
| My Rating production trap | #959 Phase 0a | Pin `"0"` on EAS `production` / `preview` / `closedtest` (+ beta already) |
| My Rating launch | #959 Phase 4 | Removed fail-closed Dockerfile `=0` default + EAS `"0"` pins |

## Hardening checklist (every new customer flag)

1. Document in `apps/app/.env.example`.
2. Add `ARG EXPO_PUBLIC_ENABLE_FOO=0` in `Dockerfile.web.railway` **with default 0**.
3. Pin `"0"` on every unlaunched EAS profile in `eas.json`.
4. Source-pin regression test (see `credit-score-flag.test.ts`).
5. Row in `docs/railway-env-matrix.md`.

## Related

[my-rating-score](./my-rating-score.md), [deploy-lanes](../delivery/deploy-lanes.md)
