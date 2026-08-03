---
type: Flow
title: Postback pipeline
description: How an affiliate confirmation becomes spendable wallet balance.
tags: [audience:internal, ledger, involve, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Postback pipeline

The ordered path from purchase to balance. Trace it in this order — do not guess
at intermediate state.

1. User opens the tracked deeplink from [activation](../gototrack/activation.md)
2. User checks out on the brand's own site or app
3. Brand confirms the order to the affiliate network
4. The network fires a **postback**, or the authoritative reconciliation pull
   discovers the conversion
5. The `point` pipeline credits the user
6. Balance surfaces in the wallet via `POST /withdraw/check`

Step 6 amounts are **not** raw affiliate `payout`. Display and withdrawable
balance apply [conversion-net](./conversion-net.md) (system fee; Max cap only
after disclosure).

## Ingest integrity (after attribution)

Every network ingest runs receipt attribution before lifecycle persistence:

- Involve postbacks use `upsertFromPostback`.
- Optimise/Accesstrade postbacks use `upsertFromNetworkPostback`.
- Involve/Optimise/Accesstrade scheduled pulls use
  `upsertFromAuthoritativePull`.

The receipt must match `(source, user_id, offer_id, merchant_id)`. Legacy
Involve receipt rows may omit `source`; Xtra click receipts use
`involve_xtra_click`. A missing or mismatched receipt stores the conversion as
`quarantined`, never payable. After attribution,
`applyPostbackIntegrityQuarantine` also checks:

- `amount_out_of_range` — mapper soft-flag alone is not enough; matched mints
  still quarantine so absurd payouts never stay `approved`.
- `offer_name === reward_conversion_quest` — reserved for admin/quest writers
  with `quest_synthetic_reward: true`. Postback query strings cannot mint a
  fee-exempt quest reward.

Already-quarantined attribution rows keep their primary reason.

## Where it breaks

Steps 3–4 are outside our control and are the usual failure point. A user who
"did everything right" but has no cashback is almost always waiting on a
postback that never arrived, not a bug in steps 5–6.

## Postback URL format

The Involve Asia postback URL must be a **plain HTTPS URL with `{macros}`**.
Never paste a `curl` command or shell syntax into the postback field.

## Related

[conversion-net](./conversion-net.md), [wallet-state](./wallet-state.md),
[reconciliation](./reconciliation.md)
