---
type: Policy
title: Guard ordering
description: Authentication runs before rate limiting, deliberately.
tags: [audience:internal, identity, money-path]
timestamp: 2026-07-28T00:00:00Z
---

# Guard ordering

On `POST /agent/v1/gototrack/activate-cashback`:

```ts
@UseGuards(FirebaseAuthGuard, RateLimitGuard)
```

**Auth first. This order is load-bearing, not stylistic.**

## Why

If rate limiting ran first, unauthenticated traffic would consume mint-handler
capacity and could reach the external affiliate provider before being rejected.
Authenticating first means anonymous requests are dropped for free.

## Rule

Any new route that reaches Involve or the mint handler uses the same order, and
joins the existing shared budget — see
[rate-limit-budget](../gototrack/rate-limit-budget.md).

## `RateLimitGuard` options (load-bearing)

Source: `apps/api/src/auth/rate-limit.guard.ts`. Budgets are shared across API
replicas: `RateLimitSharedModule` (imported by `AppModule`) installs
`MongoRateLimitHitStore` (collection `rate_limit_hits`, TTL index) at module
init, so every replica counts against one budget (#2068). The in-memory store
remains only where that module is not installed (tests, `NODE_ENV=test`).
Guards look the store up per request; never cache it in a constructor.

| Option | Effect |
| --- | --- |
| `key` | Shared bucket across distinct Express paths. **Required** for a real shared ceiling — importing the same options object alone is not enough because the default key is `req.route.path`. |
| `authenticatedPrincipal.maxPerClient` | After auth, budget by `req.user.sub` at `max`, plus a second per-client ceiling. Missing principal fails safe to the per-client `max` bucket. |
| Defaults | `{ windowMs: 60_000, max: 20 }` when the decorator is omitted |

Examples:

- Activate mint share: `ACTIVATE_RATE_LIMIT.key = 'gototrack:activate-mint'`
- Product mint: `CREATE_AFFILIATE_RATE_LIMIT` uses `max: 10` +
  `authenticatedPrincipal: { maxPerClient: 100 }` so NAT-shared members do not
  starve each other while direct-origin abuse stays bounded
- `create-affiliate-ai` deliberately keeps a **separate** bucket (server-to-server
  shared API key) — do not merge with user mint traffic unless product wants
  one side to starve the other

Client IP trust: when `CF_EDGE_SECRET` is set, only requests carrying the matching
edge header may use `CF-Connecting-IP` / `X-Forwarded-For`. Direct-to-origin
traffic collapses into one shared per-route bucket.

`E2E_DISABLE_RATE_LIMIT=1` is honored **only when `NODE_ENV !== 'production'`**.

## Money routes: Play Integrity last

On the withdraw money routes `PlayIntegrityGuard` runs **after**
`FirebaseAuthGuard`, `TermsAcceptanceGuard` and any `RateLimitGuard`, so an
unauthenticated request never consumes a nonce or a Google decode — see
[play-integrity](./play-integrity.md).

## Authenticated catalogue search

`GET /agent/v1/gototrack/merchants/search` requires `FirebaseAuthGuard` before
`RateLimitGuard` (60/min). It used to be public; that was #972 defect 1, not a
product decision — see [rate-limit-budget](../gototrack/rate-limit-budget.md).

## Source

`apps/api/src/gototrack/gototrack-agent.controller.ts`,
`apps/api/src/involve/involve.controller.ts` (`CREATE_AFFILIATE_*`),
`apps/api/src/auth/rate-limit.guard.ts`
