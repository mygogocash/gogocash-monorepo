---
type: Runbook
title: E2E harness
description: Containerised Playwright suite across api, admin, and the customer app.
tags: [audience:internal, testing]
timestamp: 2026-07-26T00:00:00Z
---

# E2E harness

```
npm run e2e
```

Composes `e2e:up` → `e2e:seed` → `e2e:stack` → wait → run. Backed by
`docker-compose.e2e.yml`, seeded into `.e2e/seed.json`, driven by Playwright
across cross-system, admin, and customer journeys.

## Infrastructure

| Piece | Value |
| --- | --- |
| Mongo container | `gogocash-mongo-e2e` |
| Database | `gogocash-e2e` |
| Replica set | `rs0` |

**The replica set is not optional.** Withdraw and money tests need transactions;
a standalone Mongo fails them. `scripts/e2e-init-mongo-rs.sh` initialises it.

## Auth

Customer E2E uses a **seeded backend JWT** — no Firebase OTP in the loop. See
[token-precedence](../identity/token-precedence.md).

## Rate limiting

`E2E_DISABLE_RATE_LIMIT=1` is honoured **only when `NODE_ENV !== 'production'`**.
It cannot weaken a production deployment.

## Fixed hazard, worth knowing

The policy-category-integrity QA spec used to leak the ambient `GIT_DIR` into
its fixture git calls, flipping **`core.bare`** from `false` to `true` in the
real repository's `.git/config` — which breaks git and the pre-push hook.

Fixed in `3e5396f7` by a `gitSafeEnv()` helper in
`apps/api/src/policy/policy-category-integrity-qa.spec.ts`, which strips the
entire `GIT_*` namespace before every fixture git call.

Recorded because the failure mode is bewildering if it ever regresses: git
starts misbehaving after a test run, and nothing in the test output points at
`.git/config`. Check `core.bare` first.
