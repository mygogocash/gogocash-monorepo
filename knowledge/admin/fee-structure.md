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

`fee.max_cap` is the **fallback** ceiling when an offer has no `max_cap`.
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

## Withdrawal processing time

`withdraw_processing_days_min` and `withdraw_processing_days_max` set the
member-facing withdrawal processing time, in business days. The defaults are
three and five. Both are required together: `min` is a whole number from 1 to
30, `max` is a whole number from 2 to 30 (the floor of 2 keeps "business days"
plural), and `min` must not be more than `max`. The admin form and
`PATCH /admin/update-fee-rate/:id` refuse anything else. Members see the range
on the withdraw screens as "within 3-5 business days" once the member app
renders it.

The internal SLA is separate and unchanged: 3 Thai bank working days
(`THAI_BANK_WITHDRAW_SLA_WORKING_DAYS` in
`apps/api/src/ops-alert/thai-bank-calendar.ts`) drives the ops overdue alerts
to superadmin and accountant. Changing this setting does not change those
alerts.

## Change history

Every save of `PATCH /admin/update-fee-rate/:id` that moves a value appends one
`fee_rate.updated` row to the admin activity log (`admin_activity_events`):
the acting admin (id, name, role), the time, and each changed value with its
old and new value and unit (`metadata.changes`). The row and the fee write share
one Mongo transaction, so a save whose row cannot be written fails and changes
nothing. A save that moves nothing writes no row. `GET /admin/fee-rate-history`
(`page`, `limit` up to 50, viewer and up like `get-fee-rate`) serves the rows
newest first; Platform Activity shows them too (#3962).

## Related

[conversion-net](../ledger/conversion-net.md), [wallet-state](../ledger/wallet-state.md),
[mock-mode](./mock-mode.md)
