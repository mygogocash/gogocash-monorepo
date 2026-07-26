---
type: Policy
title: Shared activation rate-limit budget
description: Both activate routes share one budget so they cannot drift apart.
tags: [audience:internal, gototrack, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Shared activation rate-limit budget

Two routes reach the same affiliate provider call:

- `POST /gototrack/activate` (app)
- `POST /agent/v1/gototrack/activate-cashback` (agent)

Both delegate to `GototrackService.activate` and **share one rate-limit budget**
(`ACTIVATE_RATE_LIMIT`). This is deliberate. Splitting them would let an agent
and the app independently exhaust mint-handler capacity against Involve.

## Rule

If you add a third route to the same provider call, it joins the existing
budget. Do not give it its own.

Merchant search carries a separate, looser limit: 60 requests per 60 seconds.

## Source

`apps/api/src/gototrack/gototrack-agent.controller.ts` — see the comment above
`activate-cashback`, and `gototrack-rate-limit.ts`.
