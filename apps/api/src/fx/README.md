# FX rates

Last-good snapshots live in Mongo `fx_rate_snapshots` (#3097). Involve ingest
calls `convertToUSD` in `utils/helper.ts`; a missing USD rate leaves a SEA row
Pending (`conversions.ingest_fx_pending`) until a later pull or postback
succeeds.

## Providers

Order is `FX_RATE_PROVIDERS` (comma-separated). Default: `bot,exchangerate-api`.

1. **Bank of Thailand** daily average (`GET /DAILY_AVG_EXG_RATE/`). Uses
   `mid_rate` as exact decimals (not `Number`/`parseFloat`). THB per 1 unit of
   foreign currency after any per-100 / per-1,000 quote in `currency_name_eng`.
   USD for PHP, VND, LAK, KHR, MYR, IDR and SGD is the THB cross; THB/USD is
   the USD mid_rate inverted. BOT publishes business days only — the snapshot
   `period` is the published calendar day actually used (latest row on or
   before the Bangkok day, within a 10-calendar-day lookback).
2. **exchangerate-api.com** v4 (free, no key). Used when the BOT key is unset,
   BOT errors, or the base is outside that SEA/THB/USD set.

Every snapshot stores `source`. BOT snapshots also store `period`.

## Secrets

`BOT_FX_API_KEY` is the raw token in the `Authorization` header (no `Bearer `
prefix). Unset skips BOT. Never commit a value, never log it. The founder sets
it on Railway `gogocash-api` and `gogocash-worker` (HTTP ingest and cron pulls).
