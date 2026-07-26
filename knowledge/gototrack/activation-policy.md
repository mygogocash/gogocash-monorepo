---
type: Policy
title: Activation policy
description: When an agent may activate cashback, and when it must refuse.
resource: https://api.gogocash.co/agent/v1/gototrack/activate-cashback
tags: [audience:public, gototrack, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Activation policy

## Id provenance (settled)

Send `detectionEventId`, `merchantId`, `offerId`, and `networkMerchantId` from a
single `match_merchant` response. Do not construct, guess, or carry them across
sessions.

**`merchantId` is the one that matters.** The server derives mint identity from
it alone and ignores the caller's `offerId` / `networkMerchantId` — see
[activation](./activation.md). A wrong `merchantId` mints against the wrong
brand; wrong values in the two deprecated fields only corrupt the local
`gogocash://` link.

An agent MUST NOT compose a deeplink — only surface the one `activate_cashback`
returns.

## Decision rules

<!-- TODO(founder): fill before phase 3 exposes this publicly. Three questions:
     1. Multiple offers match one merchant — highest rate, or longest cookie window?
     2. When must an agent REFUSE to activate rather than proceed?
     3. Is re-activating an already-active session safe, or does it break attribution?
-->

## Related

[activation](./activation.md), [rate-limit-budget](./rate-limit-budget.md)
