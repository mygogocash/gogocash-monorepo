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

Asia platform inventory (Involve / Optimise / Accesstrade / Impact, env names
only): [affiliate-networks](./affiliate-networks.md).

## Related code

- `apps/api/src/impact/impact.provider.ts`
- `apps/api/src/affiliate/affiliate.module.ts` (registry registration)
- `OfferSource` / `NetworkSource` enums include `impact`

## Catalog ingest (ops)

Portal My Brands CSV (`docs/ops/exports/impact-my-brands-2026-09-06.csv`)
seeds Offers via:

```
npm run ingest:impact-active -w gogocash-api -- --write-seed
MONGO_URI=… npm run ingest:impact-active:dry -w gogocash-api
MONGO_URI=… npm run ingest:impact-active:apply -w gogocash-api
```

Inserts are `pending_review` + `disabled: true`. Customer Live still needs
admin approve + Live toggle. Do not set `IMPACT_ACTIVE_CONTRACT_GATE=1`
until credentials are on API+worker **and** at least one row is approved.

Rates (#3112): each row stores the partner's percent as the partner's terms
(`commissions`, for example `[{ "Commission": "35% - 45%" }]`) and a member
rate (`commission_store`) of the low end of the first percent (or range) the
payout text states, x (1 - Fee Structure system fee), cut to 2 decimals
(`memberCeiling` in `apps/api/src/offer/member-rate-rule.ts`). A payout that
states a later percent below that first one seeds no member rate, because one
of its events pays less than the first percent. Six rows today: 12258, 48395,
48402, 48404, 48791 and 55878. A payout that states an amount first and a
percent later is read by the percent: 24422 (Preply, `$50.00` subscription and
`70%` new trials) seeds 49% from the trial line, while its main event pays a
fixed amount, so an admin checks it against the Impact terms before approval. A
member rate that cuts to 0, or a payout with no percent (fixed amounts), seeds
no member rate. Where no member rate is seeded, an admin sets one before
go-live. Rates are written on insert only: a re-run never replaces a rate an
admin has reviewed. The dry run and `--write-seed` read no database and use the
30% default fee; `--apply` reads Fee Structure first and logs the fee it used.

## Not this skeleton

SKU sync, weekly digest, and Event Notification postback — blocked on Phase 2
eng. Dogfood mint waits on the Active-contract gate **and** an admin-Live row.
