---
type: Policy
title: Shared activation rate-limit budget
description: Both activate routes share one budget so they cannot drift apart.
tags: [audience:internal, gototrack, money-path]
timestamp: 2026-07-28T00:00:00Z
---

# Shared activation rate-limit budget

Two routes reach the same affiliate provider call:

- `POST /gototrack/activate` (app)
- `POST /agent/v1/gototrack/activate-cashback` (agent)

Both delegate to `GototrackService.activate` and **share one rate-limit budget**
(`ACTIVATE_RATE_LIMIT`). This is deliberate. Splitting them would let an agent
and the app independently exhaust mint-handler capacity against Involve.

## Sharing is the explicit `key`, not the constant alone

`RateLimitGuard` defaults to `req.route.path`. These controllers sit on
different Express paths, so importing the same options object without
`key: 'gototrack:activate-mint'` would still give each route its own 10/min
bucket (20/min combined to Involve). The constant pins both to one bucket:

```ts
export const ACTIVATE_RATE_LIMIT = {
  windowMs: 60_000,
  max: 10,
  key: 'gototrack:activate-mint',
} as const;
```

## Detect writes share the same pattern

Two routes reach `GototrackService.detect` (Mongo write + full-catalogue match):

- `POST /gototrack/detect` (app / native monitor)
- `POST /agent/v1/gototrack/match-merchant` (agent / MCP)

Both share `DETECT_RATE_LIMIT` (`key: 'gototrack:detect-write'`, 30/min). The
agent route previously carried auth alone, which reopened the #972.2 unbounded
write after the detect surface was hardened.

## Rule

If you add a third route to the same provider call, it joins the existing
budget (same `key`). Do not give it its own.

Merchant search carries a separate, looser limit: 60 requests per 60 seconds.

Product mint (`POST /involve/create-affiliate`) uses a related but distinct
budget with principal + per-client ceilings — see
[guard-ordering](../identity/guard-ordering.md).

## Source

`apps/api/src/gototrack/gototrack-rate-limit.ts`,
`apps/api/src/gototrack/gototrack-agent.controller.ts`,
`apps/api/src/gototrack/gototrack.controller.ts`
