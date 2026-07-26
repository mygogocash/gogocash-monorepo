---
type: Index
title: GoGoTrack
description: Merchant matching, detection events, and cashback activation.
tags: [audience:public, gototrack]
timestamp: 2026-07-26T00:00:00Z
---

# GoGoTrack

Detect which brand a user is shopping, activate affiliate tracking, and return a
deeplink. This is the money path — read [activation-policy](./activation-policy.md)
before calling anything that writes.

**Ordering rule:** `match_merchant` must run before `activate_cashback`. The
activation call takes four correlated ids that only a match response can produce.

## Concepts

- [merchant](./merchant.md) — the Merchant entity and its collection naming
- [detection-event](./detection-event.md) — the id that must survive into activation
- [activation](./activation.md) — the activation flow and its deeplink contract
- [activation-policy](./activation-policy.md) — when to activate, when to refuse
- [rate-limit-budget](./rate-limit-budget.md) — the shared budget across both activate routes
- [platform-support](./platform-support.md) — what Android/iOS/web can actually detect
- [device-acceptance](./device-acceptance.md) — preflight on a real Android, and its human steps
- [customer-entry](./customer-entry.md) — how users reach GoGoTrack, and the fixed agentic copy
