---
type: Policy
title: Guard ordering
description: Authentication runs before rate limiting, deliberately.
tags: [audience:internal, identity, money-path]
timestamp: 2026-07-26T00:00:00Z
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

## Public routes

`GET /agent/v1/gototrack/merchants/search` is public and carries
`RateLimitGuard` alone, at 60 requests per 60 seconds.

## Source

`apps/api/src/gototrack/gototrack-agent.controller.ts`
