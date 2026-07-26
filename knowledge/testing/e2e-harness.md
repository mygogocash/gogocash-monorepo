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

## ⚠️ Known hazard

The API policy QA spec has been observed writing `core.worktree` into the real
repository's `.git/config`, which breaks git and the pre-push hook. If git
behaves strangely after an API test run, inspect `.git/config` before anything
else.
