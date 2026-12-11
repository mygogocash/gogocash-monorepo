---
type: Policy
title: Rejection reason types
description: Every rejected order stores one of seven reason types; members get the type, never the partner's note.
tags: [audience:internal, cashback, money-path]
timestamp: 2026-12-11T00:00:00Z
---

# Rejection reason types

[#3131](https://github.com/mygogocash/gogocash-monorepo/issues/3131) /
[#3127](https://github.com/mygogocash/gogocash-monorepo/issues/3127) D4 /
[#5455](https://github.com/mygogocash/gogocash-monorepo/issues/5455).

Every rejected conversion stores one of **seven reason types**, so the member
can be told why in their own language and the team can count why orders fail.
The partner's own note stays on `affiliate_remarks` and is for the admin only.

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
| `shop_decided` | The shop's own decision under its checks (partner fraud-check notes; member copy states only the shop's decision and never names fraud) |
| `other` | Nothing else fits |

The list lives in `packages/contracts/src/conversion-rejection-reason.ts`
(read by the app and admin) and
`apps/api/src/common/conversion-rejection-reason.ts`;
`conversion-rejection-reason.contract-parity.spec.ts` keeps them equal and in
the same order. A client treats a value it does not know as `other`.

## How a note gets a type

Before matching or queuing, `partnerNoteKey` normalises the note to its **first
line only** (before `\r\n` or `\n`, dropping Involve's appended product line
from `<reason>\r\n<product>`, #5455), lower-cased, single-spaced, trailing full
stops stripped, and capped at 500 characters (`MAX_PARTNER_NOTE_KEY_LENGTH`).

At ingest (`RejectionReasonService.stampAndQueue`, called from
`ConversionIngestService.upsertConversion`), on rejected orders only
(`rejected`, `failed`, `cancelled`, `declined`, `reversed`), never on a
`quarantined` hold or on a payout GoGoCash minted:

1. A team mapping (`rejection_reason_note_maps`).
2. An Optimise rejection code that names a type (see below).
3. A built-in exact note (`KNOWN_NOTE_TYPES`: `not match with advertiser report`
   → `shop_cant_find`, `not attributed to ia` → `another_link`).
4. Narrow keyword rules (`NOTE_KEYWORD_RULES`, first match wins):
   - `cancelled_or_returned`: canceled/cancelled, returned,
     refund/refunded/refunds, chargeback/charge-back, `appeal failed`
   - `another_link`: another/other/wrong link, not tracked, cookie, last click,
     `not attributed to ia`
   - `item_no_earn`: not eligible, ineligible, excluded, no commission, does not
     earn, non-commissionable, `did/does not meet (the) criteria`
   - `shop_cant_find`: not found, cannot/can't find, no match, advertiser report
   - `repeat`: duplicate, repeat, already claimed/filed/submitted,
     `tracked in the system`
   - `shop_decided`: `fraud` / `fraudulent` (evaluated after
     `cancelled_or_returned`, so `"Order cancelled/fraud"` stays
     `cancelled_or_returned`)
5. Otherwise `other`, and the note goes on the HQ team list
   (`unmapped_rejection_notes`), including product-only notes.

When no Optimise code matches, an empty note or a remark that is a merchant
order code (`looksLikeOrderCode`) gets the status fallback and is never queued:
first the partner's own status word (Optimise `cancelled`, AccessTrade
`cancel`), then `cancelled` / `reversed`, all meaning `cancelled_or_returned`;
otherwise `other`. A feed can never set the type: ingest strips
`rejection_reason_type` from provider payloads.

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
  test orders, limits, terms, payment issues) falls through to the note rules
  (e.g. a fraud note sorts as `shop_decided`, or `other` and queued if
  unmapped), or — when there is no note — to the status fallback, as above.
  The `rejectionReason` of a rejected order is stored as `affiliate_remarks`,
  like every partner note: admin-only while the order is a typed refusal, and
  on the team list when the rules cannot sort it. An open or approved order
  stores an empty note, so a later validation clears the note of an earlier
  rejection.
- **AccessTrade** documents no reason field in its conversion report or its
  postback, so the status word is all it sends: `cancel` is
  `cancelled_or_returned`, and `rejected` or `failed` is `other`. AccessTrade's
  public docs give a numeric postback status (0/1/2), so the `cancel` word rule
  may never fire until #3111 checks the live API.

## Member API and copy

`POST /withdraw/list-check` (and `POST /involve/conversion-all`) return, per
conversion:

- `rejection_reason_type`: one of the seven types on an ended purchase (a
  refusal status, or a `quarantined` hold whose projected
  `original_conversion_status` was a refusal), else `null`.
- `rejection_brand`: the shop name with programme text stripped, else `null`.

A stored type wins. When a row has no stored type — including any `quarantined`
hold, since `shouldStampRejectionReasonType` skips holds at ingest — the member
read path (`resolveMemberRejectionFields`) classifies it from
`affiliate_remarks` and the refusal status using built-in note rules and status
fallback only (skipping team mappings, Optimise rejection codes, and partner
status words from `raw`). `POST /withdraw/list-check` projects
`original_conversion_status` from `raw.original_conversion_status` so held
refusals receive a type; `POST /involve/conversion-all` currently does not
project `original_conversion_status` onto the row before
`resolveMemberRejectionFields`.

On these member routes a typed row also loses `affiliate_remarks`
(`withoutPartnerRejectionNote` / `withoutPartnerRejectionNotes`), unless the
remark is a merchant order code, which the app shows as the Order ID. Admin
routes keep the full row.

Member copy is finalised in en/th/vi (owner approvals 4 Nov #5487, 12 Nov #6271
for `shop_decided`, and Option A on 11 Dec 2026 under #3131):

- **Phone guide wallet** (`apps/app/src/screens/guide/wallet/walletBrandWords.ts`):
  shows `"{brand} rejected"` plus per-type title, detail and chat copy. For
  `shop_decided`, the wording states only the shop's decision and never names
  fraud.
- **Classic / fallback wallet** (`apps/app/src/api/walletTransactions.ts`):
  `FAILED_ORDER_REASON_BY_TYPE` maps all seven types to English `tc()` keys
  (translations live in `apps/app/src/messages/mobile-overlay.{en,th,vi}.json`).
  When the API sends no type, `resolveFailedOrderReason` falls back to
  `FAILED_ORDER_REASON_BY_NOTE` (#3052) or the generic fallback for non-empty
  non-order-code notes, and returns `null` when the remark is empty or looks
  like an order ID (`looksLikeOrderId`).
- **Partner reversal take-back lines** (#3107 D3-B): `"{brand} notice: {reason}"`
  is used on post-confirmation take-back lines (`TAKE_BACK_REASON_BY_TYPE` in
  `apps/api/src/withdraw/partner-reversal-line.ts` and `PARTNER_NOTICE_LINE` in
  `apps/app/src/api/walletTransactions.ts`).
- **Missing-order claims** (#6300): `claimReasonFromConversionTypes` (using
  `CONVERSION_TYPE_TO_CLAIM_REASON` in
  `apps/api/src/offer/missing-order-rejection-reason.ts`) maps a rejected
  order's stored `rejection_reason_type` to a claim rejection reason (`other`
  maps to `null`, leaving general claim wording).

## Team list (admin API and screen, HQ-only)

Admin screen: `/conversion/rejection-notes` (classic nav: **Conversion
Management → Rejection notes**, #3832; redesigned frame: **Conversions → To
check → Rejection notes**, #4204 / #5188). Labels live in
`apps/admin/src/lib/api/rejectionReasonsApi.ts` and the v2 API client
(including `/mapped`) lives in
`apps/admin/src/lib/api/adminV2ConversionsPartnersApi.ts`.

API (`apps/api/src/admin/rejection-reasons/rejection-reasons-admin.controller.ts`):

- `GET /admin/rejection-reasons/unmapped` (`viewer`): open notes, newest first.
- `GET /admin/rejection-reasons/mapped` (`viewer`): saved note → type mappings,
  newest save first (#4201 / #5087).
- `POST /admin/rejection-reasons/map` (`approver` + `conversion:manage`):
  `{ note, type }`. Saves the normalised mapping, closes open unmapped rows for
  that key, and writes `rejection_reason.note_mapped` to the admin activity
  log. Types orders ingested from then on; stored orders are re-typed only by
  backfill.

## Storage and operations

- **Live store (Neon PostgreSQL 19):** `RejectionReasonPort` is backed by
  `PostgresRejectionReasonAdapter` (#8326) using tables
  `unmapped_rejection_notes` and `rejection_reason_note_maps` with unique
  `note_key` indexes (`uniq_unmapped_rejection_note_key`,
  `uniq_rejection_reason_note_map_key`) and `unmapped_rejection_notes_open_recent`
  created by `0050_involve_offer_support_and_billing_gaps.sql`.
- **Legacy MongoDB CLI scripts (pre-Neon cutover):**
  - Indexes: `npm run migrate:rejection-reason-indexes -w gogocash-api`
    (dry-run default; `--apply --confirm-target=<hosts>/<db>`). Verified ready
    on production MongoDB on 13 Nov 2026.
  - Backfill of stored rejected orders:
    `npm run backfill:rejection-reason-types -w gogocash-api` (dry-run default;
    `--include-other` re-types `other` rows after rule or team-mapping updates;
    `--apply --confirm-target=<hosts>/<db>` writes `rejection_reason_type` only
    on `conversions` and queues unmapped notes into `unmapped_rejection_notes`).
    Reads `raw.rejectionCode` and the partner status word from `raw`, not
    `raw.rejectionReason`. Ran against production MongoDB on 13 Nov 2026
    (`--include-other`, 1,012 orders typed, 0 errors); Postgres script porting
    is tracked under #6423.

## Related

- [#3052](https://github.com/mygogocash/gogocash-monorepo/issues/3052) — the
  wallet shows a plain reason, never the partner's note
- [#3107](https://github.com/mygogocash/gogocash-monorepo/issues/3107) — the
  server decides member status words
- [#5455](https://github.com/mygogocash/gogocash-monorepo/issues/5455) —
  first-line note keying, Involve keyword rules, and `shop_decided`
