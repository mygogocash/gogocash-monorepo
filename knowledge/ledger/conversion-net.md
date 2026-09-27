---
type: Policy
title: Conversion net (fee + Max cap)
description: Non-quest wallet and withdraw nets use FeeRate.system first; Max cap only after customer-app disclosure.
tags: [audience:internal, ledger, money-path]
timestamp: 2026-07-27T00:00:00Z
---

# Conversion net (fee + Max cap)

Single source of truth:
`apps/api/src/withdraw/withdraw-conversion-cap.ts`.

Both **Wallet / admin list** (`listCheckWithdrawNew` → `payoutNew`) and the
**withdraw balance gate** (`checkWithdraw`) must use this formula. Drift between
display and withdrawable balance is a money bug (F7).

## Formula

For non-quest conversions:

1. **System fee** — always apply `FeeRate.system` % of affiliate `payout`.
   - Admin: Fee → Fee Structure → **Cashback transaction fee**
   - Example: `system = 30` → user keeps **70%**, GoGoCash **30%**
2. **Max cap** — apply only when `datetime_conversion` is **on or after**
   the disclosure cutoff:
   - Env: `MAX_CAP_ENFORCE_FROM` (ISO UTC)
   - Default: `2026-07-26T16:02:40.000Z` (#955 — Max cap first shown on
     customer shop detail)
   - Cap value: `offer.max_cap` when it is above 0, else `fee.max_cap`.
     An offer cap of 0 (or less) means Off, not a 0 THB ceiling (#2837).
   - Pre-cutoff (or missing/invalid `datetime_conversion`): **fee only**,
     ignore Max cap even if admin has caps set

Net after fee and optional cap:

```
net = min(payout - payout * system/100, effectiveMaxCap)
```

where `effectiveMaxCap` is `Infinity` (no cap) before cutoff.

## Quest rewards

`offer_name === 'reward_conversion_quest'`: **fee-exempt and uncapped**.
Handled by the caller, not `cappedConversionNet`.

## Why the cutoff exists (#998)

Before #955, customers often saw **no Max cap** on brand pages even when admin
had a value. Enforcing Max cap at read time on those historical purchases was
retroactive. Grandfather: fee split only until Max cap was disclosed on the
customer app.

## Ops

- Set Fee Structure `system` to the intended platform share (e.g. `30` for 70/30).
- Override `MAX_CAP_ENFORCE_FROM` on Railway only if the official announcement
  time differs from the default.
- Do **not** bulk-rewrite conversion documents to “fix” nets — formula is
  read-path / gate only.

## Related

[wallet-state](./wallet-state.md), [postback-pipeline](./postback-pipeline.md),
[fee-structure](../admin/fee-structure.md), [offer](../cashback/offer.md)
