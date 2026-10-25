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
| `bodySubject: { field, maxPerClient }` | Before auth, budget each (client, hashed normalized `body[field]`) pair at `max`, plus a per-client ceiling across subjects. A missing or non-string value fails safe to the per-client `max` bucket. Used by `POST /admin/login` (`email`). |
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

The admin server reaches the API over Railway's private network, so it never
carries the edge header. When `ADMIN_FORWARDER_SECRET` is set on both services,
the admin server sends it as `x-admin-forwarder` together with
`x-admin-client-ip` (Railway's `X-Real-IP`, which callers cannot set), and the
guard buckets by that IP (IPv6 grouped by /64). A matching secret without a
valid IP shares one `forwarded-unknown` bucket; a wrong or missing secret gets
no trust. The admin BFF strips both headers from browser requests before adding
its own, and the server-side login call refuses redirects so the secret cannot
follow one. `rateLimitClientKey()` is exported so other code can key on the same
client identity.

## Admin login (FE-1)

`POST /admin/login`, `/admin/accept-invite`, `/admin/forgot-password` and
`/admin/reset-password` are public routes with four layers. Layer 0 decides
whether the caller is the admin server at all. It runs before the others, so a
refused call never reaches the Mongo-backed budget:

0. `AdminForwarderGuard` (decision 05): the request must present
   `x-admin-forwarder` equal to `ADMIN_FORWARDER_SECRET`, or it gets
   `403 ADMIN_FORWARDER_REQUIRED`. An unset secret refuses on Railway and in
   production, and is accepted only outside both.
1. Client identity from the forwarder secret above (not `edge-unverified`).
2. `@RateLimit({ max: 5, bodySubject: { field: 'email', maxPerClient: 20 } })`:
   5/min per (client, email), 20/min per client across emails.
3. `AdminLoginLockout` (collection `admin_login_failures`, hashed keys only,
   unknown emails included). Every attempt is reserved before bcrypt, on two
   streaks:
   - (account, client): 5 attempts, then 1 min doubling to 15 min. One client's
     failures back off that client only.
   - account: each client's first 5 attempts also count; at 100 the whole
     account backs off the same way (logged as a warning). Reaching it takes
     at least 20 distinct clients.

   A success clears that client's streak and the account streak; a successful
   password reset clears every streak on the account; a quiet streak expires
   after 24 h. Locked attempts get `429 ADMIN_LOGIN_LOCKED` with `Retry-After`
   and are not counted. The admin sign-in form shows a wait-and-retry message
   for any 429.

Accepted trade-off: about 20 distinct clients that know an admin's email can
keep that one account backed off for everyone.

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

`apps/api/src/admin/user-admin/admin-login-lockout.ts`,
`apps/admin/src/lib/adminForwarder.ts`,
`apps/api/src/gototrack/gototrack-agent.controller.ts`,
`apps/api/src/involve/involve.controller.ts` (`CREATE_AFFILIATE_*`),
`apps/api/src/auth/rate-limit.guard.ts`
