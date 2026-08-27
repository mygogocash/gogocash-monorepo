---
type: Surface
title: GoGoSpend
description: Personal spend diary. Second ledger, never withdraw. CSV migrate-in from MeowJot and Spendee.
tags: [audience:internal, product, spend]
timestamp: 2026-08-27T00:00:00Z
---

# GoGoSpend

A personal spend diary at `/spend`. It is **not** the cashback wallet. `/wallet`
stays payouts. Spend writes never touch withdraw collections.

Ticket: GitHub #2121 / Linear GGC-292.

## What ships in P0

- Empty state is a migrate-in hub: MeowJot, Spendee, add by hand.
- CSV only. No OCR, no bank Open API, no Salt Edge, no XLS.
- Original files are not stored on R2. The import job holds the bytes in Mongo
  until parse, then `$unset`s `payload`.
- Upload cap 12 MiB (Mongo BSON 16 MiB).
- Integer satang. `occurred_on` is a Bangkok calendar date.
- Transfers stay out of the pie sum.
- Golden-sum fail-closed: parsed total must equal the file total.

## Flags and chrome

| Layer | Default | Meaning |
| --- | --- | --- |
| `EXPO_PUBLIC_ENABLE_SPEND` | `"0"` on hosted/store pins | Fail-open if omitted (`unset` = on). Pins live in `eas.json`, Dockerfiles, bake, OTA validator. |
| `feature.spend` chrome | compiled **hidden** | Admin Markets cell. Unlike GoGoPass, absent rows mean Off. |
| `SPEND_ALLOWLIST_USER_IDS` | empty = nobody | Server 404 on `/spend/*` unless the Firebase `sub` is a 24-hex id in the list. This is the real gate if someone flips EXPO. |

Entry points: Profile menu row `GoGoSpend` → `/spend`, Home strip next to the
MyCashback setup banner. Home, Wallet, Profile tabs never move. No 6th tab.

## Honest migrate-in limits

- **MeowJot (เหมียวจด):** Human menu → Saved items → Export data. Thai headers.
  Buddhist year ≥ 2400 minus 543. Signed จำนวน. รายจ่าย / รายรับ. Export in
  12-month chunks; we stitch uploads.
- **Spendee:** More → Export → CSV (not XLS), emailed. Free plan last 365 days.
  Paid Kasikorn / BAY history that is already in the export comes along. We
  never ask for a bank login.

## Isolation

`apps/api/src/spend/` must not import withdraw models or `/withdraw` routes.
Worker drain is `@Cron('*/15 * * * * *')` behind `isLegacyCronEnabled`
(`CRON_ENABLED=true` only on `gogocash-worker`).

PDPA gather/export includes spend wallets, categories, and txs. Account
deletion purges spend jobs (payload unset first), txs, wallets, categories.

## Not P0

LINE pie, autolog, Money Lover, Compare tag, missed-cashback CTA, OCR, XLS,
Salt Edge, bank Open API.
