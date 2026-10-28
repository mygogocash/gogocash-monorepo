---
type: Policy
title: Rejection reason types
description: Every rejected order stores one of six reason types; members get the type, never the partner's note.
tags: [audience:public, cashback, money-path]
timestamp: 2026-10-28T00:00:00Z
---

# Rejection reason types

[#3131](https://github.com/mygogocash/gogocash-monorepo/issues/3131) /
[#3127](https://github.com/mygogocash/gogocash-monorepo/issues/3127) D4.

Every rejected conversion stores a **reason type**, so the member can be told
why in their own language and the team can count why orders fail. The
partner's own note stays on `affiliate_remarks` and is for the admin only.

The type is bookkeeping. It never changes a status, an amount or a payout, and
the lifecycle payload hash does not read it.

## Types

| Type | Meaning |
| --- | --- |
| `cancelled_or_returned` | Order cancelled or returned |
| `another_link` | Bought through another link, or not tracked to us |
| `item_no_earn` | The item does not earn cashback |
| `shop_cant_find` | The shop cannot find the order (Involve "Not match with advertiser report") |
| `repeat` | Repeat order |
| `other` | Nothing else fits |

The list lives in `packages/contracts/src/conversion-rejection-reason.ts`
(read by the app) and `apps/api/src/common/conversion-rejection-reason.ts`; a
parity spec keeps them equal. A client treats a value it does not know as
`other`.

## How a note gets a type

At ingest (`RejectionReasonService.stampAndQueue`, called from
`ConversionIngestService.upsertConversion`), on rejected orders only, never on
a payout GoGoCash minted:

1. A team mapping (`rejection_reason_note_maps`).
2. An Optimise rejection code that names a type (see below).
3. A built-in exact note.
4. Narrow keyword rules.
5. Otherwise `other`, and the note goes on the HQ team list
   (`unmapped_rejection_notes`).

An empty note, or a remark that is a merchant order code, gets the status
fallback and is never queued: first the partner's own status word (Optimise
`cancelled`, AccessTrade `cancel`), then `cancelled` / `reversed`, all meaning
`cancelled_or_returned`. A feed can never set the type: ingest strips it from
provider payloads.

## Optimise and AccessTrade

Both networks fold their own status into `rejected`. Their own payload stays
on the order's `raw`, and the rules read the code and the status word from it
(the key `partnerReceiptOf` reads).

- **Optimise** sends `rejectionCode` and `rejectionReason`
  ([Optimise API reference](https://docs.optimisemedia.com/docs/tools/apireference),
  "Rejection Codes" and "Legacy Rejection Reasons"). A code that names one
  type sorts the order: 202, 205, 320 and 321 are `cancelled_or_returned`;
  204, 208 and 310 are `another_link`; 216 and 313 are `shop_cant_find`; 234
  and 331 are `item_no_earn`; 226 and 350 are `repeat`. Any other code (fraud,
  test orders, limits, terms, payment issues) sorts by the note and the
  status, as above. The `rejectionReason` of a rejected order is stored as
  `affiliate_remarks`, like every partner note: admin-only while the order is a
  typed refusal, and on the team list when the rules cannot sort it. An open or
  approved order stores an empty note, so a later validation clears the note of
  an earlier rejection. A held Optimise rejection (`quarantined`, with the
  rejected status in `raw.original_conversion_status`) is not stamped at ingest,
  and the member read path types it from its note and that original status
  only, so its rejection code is never read.
- **AccessTrade** documents no reason field in its conversion report or its
  postback, so the status word is all it sends: `cancel` is
  `cancelled_or_returned`, and `rejected` or `failed` is `other`. AccessTrade's
  public docs give a numeric postback status (0/1/2), so the `cancel` word rule
  may never fire until #3111 checks the live API.

## Member API

`POST /withdraw/list-check` (and `POST /involve/conversion-all`) return, per
conversion:

- `rejection_reason_type`: one of the types on an ended purchase (a refusal
  status, or a hold whose network status was a refusal), else `null`.
- `rejection_brand`: the shop name with programme text stripped, else `null`.

A stored type wins; a row stored before #3131 is typed from its note on read.
On these member routes a typed row also loses `affiliate_remarks`
(`withoutPartnerRejectionNote`), unless the remark is a merchant order code,
which the app shows as the Order ID. Admin routes keep the full row.
The app's wallet maps the type to en/th/vi copy in
`apps/app/src/api/walletTransactions.ts` (the #3052 reason line), and falls
back to the #3052 note mapping when the API sends no type.

The "\<Brand\> notice: \<reason\>" screen wording is still being designed with
the owner; this does not redesign any screen.

## Team list (admin API, HQ-only)

- `GET /admin/rejection-reasons/unmapped` (`viewer`): open notes, newest first.
- `POST /admin/rejection-reasons/map` (`approver` + `conversion:manage`):
  `{ note, type }`. Types orders ingested from then on and is written to the
  admin activity log. Stored orders are re-typed only by the backfill.

## Operations

- Indexes: `npm run migrate:rejection-reason-indexes -w gogocash-api`
  (dry-run default; `--apply --confirm-target=<hosts>/<db>`).
- Backfill of stored rejected orders:
  `npm run backfill:rejection-reason-types -w gogocash-api` (dry-run default;
  `--include-other` re-types `other` rows after team mappings; `--apply
  --confirm-target=<hosts>/<db>` writes `rejection_reason_type` only). It reads
  the Optimise code and the partner status word from `raw`, as ingest does. It
  does not read the reason text: orders stored before #3131 S1 never saved it as
  a note, so stored Optimise and AccessTrade orders are typed by their code and
  status word only.

## Related

- [#3052](https://github.com/mygogocash/gogocash-monorepo/issues/3052) — the
  wallet shows a plain reason, never the partner's note
- [#3107](https://github.com/mygogocash/gogocash-monorepo/issues/3107) — the
  server decides member status words
