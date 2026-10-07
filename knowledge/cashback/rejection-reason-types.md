---
type: Concept
title: Rejection reason types
description: Typed partner rejection reasons for members — six kinds, server notice, unmapped team list.
tags: [audience:public, cashback, money-path]
timestamp: 2026-10-07T00:00:00Z
---

# Rejection reason types

[#3131](https://github.com/mygogocash/gogocash-monorepo/issues/3131) / [#3127](https://github.com/mygogocash/gogocash-monorepo/issues/3127) D4.

Every rejected conversion stores a **reason type** so members see a localised
`<Brand> notice: <reason>` line and the team can count why orders fail. The
partner's original note stays on `affiliate_remarks`.

## Types

| Type | Meaning |
| --- | --- |
| `cancelled_or_returned` | Order cancelled or returned |
| `another_link` | Bought through another link / not tracked to us |
| `item_no_earn` | Item does not earn cashback |
| `shop_cant_find` | Shop cannot find the order |
| `repeat` | Repeat order |
| `other` | Fallback when nothing else fits |

Vocabulary is fenced in `packages/contracts` and
`apps/api/src/common/conversion-rejection-reason.ts`.

## Mapping

Involve notes are classified at ingest (`RejectionReasonService.stampAndQueue`):

1. Team override (`rejection_reason_note_maps`)
2. Built-in exact note map (e.g. "Not match with advertiser report" →
   `shop_cant_find`)
3. Conservative keyword rules
4. Else `other`; non-empty unknown notes are upserted into
   `unmapped_rejection_notes` for the HQ admin list

## Member API

`POST /withdraw/list-check` (and Involve conversion-all) return:

- `rejection_reason_type`
- `rejection_notice` — server-rendered in the member's `User.locale` (en/th/vi)

Do **not** redesign customer or admin screens from this ticket; screens are
still with the owner. Admin API only:
`GET /admin/rejection-reasons/unmapped`,
`POST /admin/rejection-reasons/map`.

## Related

- [#3052](https://github.com/mygogocash/gogocash-monorepo/issues/3052) — client
  hid raw partner notes (closed)
- [#3107](https://github.com/mygogocash/gogocash-monorepo/issues/3107) — server
  status words (same "server decides the words" pattern)
