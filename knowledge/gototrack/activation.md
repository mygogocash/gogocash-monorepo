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

## Id provenance — and what the server actually trusts

`AgentActivateCashbackDto` requires four values, all from the match response:

| Field | Used for |
| --- | --- |
| `detectionEventId` | ✅ forwarded to the mint |
| `merchantId` | ✅ forwarded to the mint — **the server derives mint identity from this alone** |
| `offerId` | ⚠️ `@deprecated` — builds the local `gogocash://` link only |
| `networkMerchantId` | ⚠️ `@deprecated` — builds the local `gogocash://` link only |

`GototrackService.resolveMintIdentity` **re-derives** `offer_id` and
`network_merchant_id` from the merchant record, ignoring whatever the caller
sent. The code comment states the reason: *"The mint identity is OURS, not the
caller's"* — otherwise any authenticated caller could mint an arbitrary
offer/merchant pair against the paid provider.

**Still send what match returned** — the DTO requires the fields and the app
deeplink uses them. Just understand the server is authoritative for money.

> **Correction, 2026-07-26.** This concept originally claimed all four ids feed
> the activation and that mismatched ids break attribution. False: the server
> never trusted them. The instruction was right; the rationale was not.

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
