---
type: Entity
title: Impact source (skeleton)
description: OfferSource impact dual-rail — admin Live gate; mint/postback locked until ≥1 Active Impact contract.
tags: [audience:internal, cashback]
timestamp: 2026-09-06T00:00:00Z
---

# Impact source (skeleton)

Affiliate network id / `Offer.source` value: **`impact`**.

## Production gate (non-negotiable)

Do **not** enable production mint or postback until **≥1 Impact contract is
Active** in the Impact portal for GOGO HOLDING.

| Env | Role |
| --- | --- |
| `IMPACT_ACCOUNT_SID` | Partner API Account SID (credentials) |
| `IMPACT_AUTH_TOKEN` | Partner API auth token (credentials) |
| `IMPACT_ACTIVE_CONTRACT_GATE` | Must be exactly `1` after portal proof of an Active contract |

`ImpactAffiliateProvider.isEnabled()` requires credentials **and** the Active
gate. Until then the shared sync cron logs `impact skipped (disabled)` and
other networks keep running. The skeleton never invents commission rates and
never calls live Impact APIs.

## Admin Live gate

Synced Impact rows (when Phase 2 sync lands) enter as `pending_review` +
`disabled: true`. Customer-facing Live uses the same admin approve + Live
toggle as Optimise / Accesstrade.

## Related code

- `apps/api/src/impact/impact.provider.ts`
- `apps/api/src/affiliate/affiliate.module.ts` (registry registration)
- `OfferSource` / `NetworkSource` enums include `impact`

## Not this skeleton

Dogfood mint, SKU sync, weekly digest, and Event Notification postback —
blocked on Active contracts and Phase 2 eng.
