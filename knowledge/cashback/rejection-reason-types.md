---
type: Policy
title: Rejection reason types
description: Six typed reasons on rejected conversions; Involve map at ingest; member Brand notice; HQ unmapped list.
tags: [audience:public, cashback, money-path, involve]
timestamp: 2026-10-07T00:00:00Z
---

# Rejection reason types

[#3131](https://github.com/mygogocash/gogocash-monorepo/issues/3131) /
[#3127](https://github.com/mygogocash/gogocash-monorepo/issues/3127) D4.

Every rejected order carries a **reason type**. The partner's raw note stays on
`affiliate_remarks`; members never see that jargon as the product line
([#3052](https://github.com/mygogocash/gogocash-monorepo/issues/3052)).

## The six types

| Type | Member phrase (en) |
| --- | --- |
| `cancelled_or_returned` | cancelled or returned |
| `another_link` | bought through another link |
| `item_no_earn` | item doesn't earn cashback |
| `shop_cant_find` | shop can't find the order |
| `repeat` | repeat order |
| `other` | the store did not confirm this order |

Declared in `packages/contracts` (`rejection-reason-types.ts`) with a runtime
copy in `apps/api/src/rejection-reason/rejection-reason.types.ts`. Parity is
fenced by `rejection-reason.contract-parity.spec.ts`.

## Involve map (stamp at ingest)

`RejectionReasonService.stampAndQueue` runs inside
`ConversionIngestService.upsertConversion` after pricing and before persist:

1. Admin override table `rejection_reason_note_maps` (note key → type)
2. Exact Involve note `"Not match with advertiser report"` → `shop_cant_find`
3. Keyword rules (duplicate / another link / not eligible / not found / cancelled…)
4. Empty note on a cancelled/reversed/rejected status → `cancelled_or_returned`
5. Otherwise → `other` and upsert `unmapped_rejection_notes` for the team list

The original note is never overwritten.

## Member API

`POST /withdraw/list-check` and `POST /involve/conversion-all` add:

- `rejection_reason_type`
- `rejection_notice` — `"<Brand> notice: <reason>"` in `User.locale` (`en` /
  `th` / `vi`)

When the stamped field is absent (historical rows), the read path classifies
from the note. No customer or admin screen change in this ticket — wording is
still being designed with the owner.

## HQ unmapped list (API only)

- `GET /admin/rejection-reasons/unmapped` — HQ viewer+
- `POST /admin/rejection-reasons/map` `{ note, reason_type }` — HQ approver+

No admin UI yet. Mapping writes `rejection_reason_note_maps` and marks the
unmapped row.

## Forbidden

- Do not show raw `affiliate_remarks` as the member's failure reason.
- Do not redesign wallet or admin screens from this ticket.
- Do not backfill historical rows in this ticket — the read path covers them.
