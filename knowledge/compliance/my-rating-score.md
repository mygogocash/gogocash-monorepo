---
type: Entity
title: My Rating Score
description: First-party loyalty rating — not credit — and how consent and disclosure work.
tags: [audience:internal, compliance, gototrack]
timestamp: 2026-07-27T00:00:00Z
---

# My Rating Score

Customer-facing **loyalty / engagement rating** (display name: My Rating Score).
Issue [#959](https://github.com/mygogocash/gogocash-monorepo/issues/959) chose
**Option A**: not a creditworthiness product.

## What it is

- Scale **0–1000**, tiers **Bronze → Silver → Gold → Platinum** (same bands as
  API `CreditScoreConfig` defaults).
- Signals: conversion count, total spend, referral count, account age (weighted).
- Verification / monthly-spend rows on the UI are progress tips; they do **not**
  include `id_card`, `passport`, `wallet_frozen`, or withdrawal-failure signals.
- Persisted on the user as `credit_score` / `credit_tier` (legacy field names;
  display copy says “rating”).
- Customer read path: authenticated `GET /user/rating` recomputes and persists
  on read (no second in-process cron). While the newest audit row is an admin's
  `manual_override` of the stored score, the read returns that score and tier
  and writes nothing; the override stands until an admin changes it (#4070).
  The read's write is a compare-and-set on the score and tier it loaded: it
  writes only while both are still stored as loaded, so an override that
  changes either after the read loads and before it writes is kept (#4070).
  **OD1 (founder, 31 Oct 2026):** while that override holds and the tier bands
  change so the stored score would map to a different ladder name, keep the
  **stored tier name** — do not recompute from the new bands (#4070).
  **OD2 (founder, 31 Oct 2026):** the remaining narrow race windows are
  accepted for now (score is display-only). Closing them needs override state
  on the user record. Known windows: an override that lands between the read's
  write and the read's audit row; two approvers overriding the same member at
  once; an override that sets the score and tier the member already holds; an
  override whose audit row lands after the read has looked for it. In those
  cases the next read can replace the override.

## What it is not

- Not a credit-bureau product (no NCB / TransUnion / Experian integration).
- Not gated by an “AI credit scoring” consent toggle — that inert privacy-centre
  card was removed under Option A.
- Not advertised as micro-credit or credit limits.

## Surfaces

| Surface | Flag / gate |
| --- | --- |
| Customer app | `EXPO_PUBLIC_ENABLE_CREDIT_SCORE` (fail-open; **launched** #959 Phase 4 — only `"0"` hides) |
| Admin | `NEXT_PUBLIC_ENABLE_CREDIT_SCORE` + `admin/credit-scores` |
| PDPA export | `credit_score` / `credit_tier` included via gather allowlist |

## Related

[data-rights](./data-rights.md), [fail-open-feature-flags](./fail-open-feature-flags.md)
