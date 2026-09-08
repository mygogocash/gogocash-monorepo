---
type: Surface
title: GoGoSpend
description: Personal spend diary. Second ledger, never withdraw. CSV/XLS migrate-in, PromptPay slip QR, autolog from cashback.
tags: [audience:internal, product, spend]
timestamp: 2026-08-27T00:00:00Z
---

# GoGoSpend

A personal spend diary at `/spend`. It is **not** the cashback wallet. `/wallet`
stays payouts. Spend writes never touch withdraw collections.

Ticket: GitHub #2121 / Linear GGC-292.

## What ships

- Empty state is a migrate-in hub: MeowJot, Spendee, Money Lover, add by hand.
- Native in-app picker (`expo-document-picker`) for CSV, XLSX, and PromptPay
  slip photos. Needs an EAS rebuild (app version 1.0.4).
- XLSX via exceljs. Legacy `.xls` fails closed (`XLS_UNREADABLE`).
- PromptPay slip: QR first, then Tesseract text OCR (`tha`+`eng`) when the
  image is ≥400px wide and `SPEND_OCR_ENABLED` is not `"0"`. Tiny/no-QR
  images stay `SLIP_NO_QR`; unreadable text is `SLIP_OCR_EMPTY`.
- Salt Edge / bank Open API is honest-unavailable until paid
  `SALT_EDGE_APP_ID` + `SALT_EDGE_SECRET` exist. We never store bank
  passwords (`store_credentials: false`) and never fake a bank session.
- Autolog is **income-only on approved** cashback (`payoutNew` / `payout` /
  `base_payout` satang). Never pending. Never GMV `sale_amount` as an expense.
  Skip when an imported row already has the same merchant + day + amount.
- Missed-cashback CTA when a merchant matches an approved offer.
- Compare tag on travel-like rows. CTA opens `/compare` only when Compare
  is enabled.
- LINE pie share uses the OS share sheet and stays locked until the member has
  20 successful import jobs (`successful_import_count` on `/spend/summary`).
- Original files are not stored on R2. The import job holds the bytes in Mongo
  until parse, then `$unset`s `payload`.
- Upload cap 12 MiB (Mongo BSON 16 MiB).
- Integer satang. `occurred_on` is a Bangkok calendar date.
- Transfers stay out of the pie sum.
- Golden-sum fail-closed: parsed total must equal the file total.

## Flags and chrome

| Layer | Default | Meaning |
| --- | --- | --- |
| `EXPO_PUBLIC_ENABLE_SPEND` | launched fail-open | Hosted bake is `"1"`. Literal `"0"` hides the JS. |
| `feature.spend` chrome | compiled **hidden** | Admin Markets cell. Country gate. Absent rows mean Off. |
| Admin product-access | Off / Allowlist / Everyone | Empty allowlist = nobody. Set Who on Markets App menu or `/product-access`. Env `SPEND_ALLOWLIST_USER_IDS` seeds grants once. |

Entry points: Profile menu row `GoGoSpend` → `/spend`, Home strip next to the
MyCashback setup banner. Home, Wallet, Profile tabs never move. No 6th tab.

`/spend/all` ("View all") pins the month / direction / totals block above the
list on phone via `AccountPageShell` `stickyHeader` (#2526). Desktop keeps the
block inside the rail card, where it still scrolls.

## Honest migrate-in limits

- **MeowJot (เหมียวจด):** Human menu → Saved items → Export data. Thai headers.
  Buddhist year ≥ 2400 minus 543. Signed จำนวน. รายจ่าย / รายรับ. Export in
  12-month chunks; we stitch uploads.
- **Spendee:** More → Export → CSV or XLSX, emailed. Free plan last 365 days.
  Paid Kasikorn / BAY history that is already in the export comes along. We
  never ask for a bank login. Legacy `.xls` is not parsed.
- **Money Lover:** Settings → Export CSV or Excel. `Exclude Report` rows skip.
- **PromptPay slip:** QR first, then printed-amount OCR. Not a MeowJot clone.

## Isolation

`apps/api/src/spend/` must not import withdraw models or `/withdraw` routes.
Worker drain is `@Cron('*/15 * * * * *')` behind `isLegacyCronEnabled`
(`CRON_ENABLED=true` only on `gogocash-worker`).

PDPA gather/export includes spend wallets, categories, and txs. Account
deletion purges spend jobs (payload unset first), txs, wallets, categories,
and bank-link rows.

Salt Edge imports only **posted THB** rows, pages transactions, and verifies
the connection with GET before write. Pending/duplicated/foreign-currency
rows skip.

## Related

Salt Edge Connect is keys-gated (`SALT_EDGE_APP_ID` + `SALT_EDGE_SECRET`).
Slip photos try PromptPay QR then Tesseract text OCR. GoGoCompare is a
separate `/compare` surface.

Spendee migrate-in study-case (internal, unpublished):
[spendee-migrate-in](./spendee-migrate-in.md). Do not ship, publish, or
message Spendee users.
