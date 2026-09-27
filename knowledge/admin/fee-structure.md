---
type: Entity
title: Fee Structure
description: Admin FeeRate knobs — system cashback fee percent, withdraw mins/fees, and global Max cap fallback.
tags: [audience:internal, admin, money-path]
timestamp: 2026-07-27T00:00:00Z
---

# Fee Structure

Admin → **Fee** → **Fee Structure** edits the singleton `FeeRate` document
(`feerates` collection). Surface: `apps/admin/src/components/fee/FeeForm.tsx`.
API: `getFeeRate` / update fee-rate on the admin controller.

## Cashback transaction fee (`system`)

Platform share of affiliate `payout`, as a percent.

| `system` | User keeps | GoGoCash |
| -------- | ---------- | -------- |
| `30`     | 70%        | 30%      |
| `0`      | 100%       | 0%       |

This is the knob for the founder’s “70/30 from real payout” split. It applies
on **every** non-quest conversion net (see
[conversion-net](../ledger/conversion-net.md)). No separate “grandfather fee”
field — pre-Max-cap-disclosure rows use this same percent with **no Max cap**.

Missing `feerates` → wallet / withdraw fail loudly (“could not load wallet” /
withdrawals unavailable).

## Global Max cap (`max_cap` and related)

`fee.max_cap` is the **fallback** ceiling when an offer has no `max_cap`, or
its `max_cap` is 0 or less (0 means Off — #2837).
Per-offer caps live on the catalog Offer (and active `upsize_max_cap` for shop
display — #955). Enforcement vs fee-only grandfathering is in
[conversion-net](../ledger/conversion-net.md), not in this form alone.

Region withdraw rules (`withdraw_regions`), referral bonus percent, and
withdraw min/fee fields are also on `FeeRate` — edit them here; do not hardcode
in the customer app. USD-lane markets (VN, PH, LA, ID, SG, MY, MM) share one
stablecoin intake: **USD 1 fee / USD 5 minimum**. Boot inserts that row when a
country has no USD region rule yet; an HQ-authored row is not overwritten.
Admin → Markets → Availability will not resume withdrawals for a non-home
market until a USD `withdraw_regions` row exists. Pausing and opening the
market still work without one. Resume is still an operator switch — seed does
not flip `withdrawals_enabled`.

## Related

[conversion-net](../ledger/conversion-net.md), [wallet-state](../ledger/wallet-state.md),
[mock-mode](./mock-mode.md)
