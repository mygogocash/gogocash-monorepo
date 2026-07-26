---
type: Flow
title: Cashback activation
description: Turn on affiliate tracking and return a deeplink the user opens before checkout.
resource: https://api.gogocash.co/agent/v1/gototrack/activate-cashback
tags: [audience:public, gototrack, involve, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Cashback activation

## Required order

1. `search_merchants` — browse, optional
2. `match_merchant` — **mandatory**, returns the correlated id set
3. `activate_cashback` — consumes those ids verbatim
4. Surface the returned deeplink; the user opens it **before** checkout

## Id provenance

`activate_cashback` requires four values:

| Field | Origin |
| --- | --- |
| `detectionEventId` | match response |
| `merchantId` | match response |
| `offerId` | match response |
| `networkMerchantId` | match response |

**All four come from one match response.** They are not independently
discoverable and must not be assembled from separate calls. See
[activation-policy](./activation-policy.md).

## Deeplink rule

Activation returns an Involve affiliate deeplink plus a `gogocash://` app link.
An agent surfaces what it receives. **An agent never composes a deeplink** — a
hand-built URL carries no tracking parameters, so the purchase earns nothing.

## Auth

Customer JWT required. Unauthenticated calls are rejected before reaching
Involve — see [guard-ordering](../identity/guard-ordering.md).

## Source

`apps/api/src/gototrack/gototrack-agent.controller.ts`,
`packages/gototrack-mcp/README.md`
