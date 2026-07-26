---
type: Entity
title: Offer
description: A cashback deal on a brand, identified by ids that only the API may issue.
resource: https://api.gogocash.co/agent/v1/gototrack/merchants/search
tags: [audience:public, cashback, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Offer

A cashback deal attached to a brand. An agent obtains offers by searching, never
by construction.

## Identifying fields

| Field | Notes |
| --- | --- |
| `offerId` | Numeric. Issued by the API. |
| `networkMerchantId` | Numeric. The affiliate network's id, distinct from `merchantId`. |
| `commissions` | An object, not a string — see [commission-parsing](./commission-parsing.md). |

`offerId` and `networkMerchantId` are **different id spaces** and are not
interchangeable. Both are required to activate.

## Hard rule

An agent MUST NOT invent, guess, increment, or carry these ids across sessions.
They are only valid as returned by a single match response. See
[activation-policy](../gototrack/activation-policy.md).

## Source

`GET /agent/v1/gototrack/merchants/search` — `apps/api/src/gototrack/gototrack-agent.controller.ts`
