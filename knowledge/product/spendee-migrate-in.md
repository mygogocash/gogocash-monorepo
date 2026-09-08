---
type: Policy
title: Spendee migrate-in study-case
description: Internal Spendee export study so GoGoSpend migrate-in stays easy. Do not ship, publish, or message Spendee users.
tags: [audience:internal, product, spend, content]
timestamp: 2026-09-08T00:00:00Z
---

# Spendee migrate-in study-case

GitHub [#2514](https://github.com/mygogocash/gogocash-monorepo/issues/2514)
(Linear GGC-299 / GGC-307). Internal draft only.

**Do not ship, publish, or message Spendee users.** No outbound campaign, no
partner email, no scraped user list, no fake Spendee endorsement. The
migrate-in content epic may be drafted here; founder owns any later publish.

GoGoSpend P0 (GGC-292 / #2121) and Compare P0 (GGC-293) are done. This file
does not reopen those epics.

## What Spendee actually exports

Evidence is our mapper and fixture, not a Spendee press kit.

- Path the member sees **inside Spendee** (leave in English): More → Export.
- File arrives by email. Formats we parse: CSV and XLSX.
- Legacy `.xls` is `XLS_UNREADABLE`. Never tell the member to pick XLS.
- Free Spendee only goes back 365 days. That is their limit, not ours.
- Paid Kasikorn / BAY history that is **already in the export** comes along.
  We never ask for a bank login and never store bank passwords.
- Fixture headers: `Date, Wallet, Type, Category, Amount, Note`
  (`apps/api/src/spend/fixtures/spendee-th-sample.csv`).

## How GoGoSpend already adapted

- Sniff is Date + Amount + Category (English or Thai). Extra columns are
  ignored. Transfers (`transfer` / `โอน`) stay out of the pie sum. Golden-sum
  fail-closed.
- Empty state is one migrate-in hub: shelf of apps, one picker, steps for the
  chosen app, one Upload. Not three repeated cards.
- Spendee menu paths stay English so Thai/VI members hunt the real Spendee
  chrome. The 365-day caveat is a **note**, never a numbered step.
- Native picker (`expo-document-picker`) for CSV / XLSX / slip photos.
- Original files are not stored on R2. Job payload is `$unset` after parse.

## Easy-migrate rule from this study

In-app Spendee copy must say **CSV or XLSX**, matching the parser. Saying
"XLS" sends a member into `XLS_UNREADABLE`.

## Content epic (unpublished)

Draft only. Do not put this on LINE OA, Threads, the homepage, or email.

If the founder later says publish, the piece is a **how-to for GoGoCash
members** who already have a Spendee export sitting in their inbox:

1. Open Spendee → More → Export → CSV or XLSX, longest period offered.
2. Open the email, save the file.
3. GoGoCash → GoGoSpend → pick Spendee → Upload your file.

Never: harvest Spendee users, name-and-shame Spendee, claim a partnership,
or scrape Spendee.

## Forbidden

- Do not ship, publish, or message Spendee users.
- Do not scrape Spendee. Do not mint Spendee URLs.
- Do not ask for a Spendee or bank password.
- Do not rebuild MyCashback linking. Do not add a 6th tab.
- Do not store the original export on R2.

## Source

`apps/api/src/spend/mappers/parse-spend-file.ts`,
`apps/app/src/spend/spendImportApps.ts`,
[gogospend](./gogospend.md)
