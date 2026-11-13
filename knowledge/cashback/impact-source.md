---
type: Entity
title: Impact source (skeleton)
description: OfferSource impact dual-rail — admin Live gate; mint/postback locked until ≥1 Active Impact contract.
tags: [audience:internal, cashback]
timestamp: 2026-09-06T00:00:00Z
---

# Impact source (skeleton)

Affiliate network id / `Offer.source` value: **`impact`**.

## Production gate (non-negotiable)

Do **not** enable production mint or postback until **≥1 Impact contract is
Active** in the Impact portal for GOGO HOLDING.

| Env | Role |
| --- | --- |
| `IMPACT_ACCOUNT_SID` | Partner API Account SID (credentials) |
| `IMPACT_AUTH_TOKEN` | Partner API auth token (credentials) |
| `IMPACT_ACTIVE_CONTRACT_GATE` | Must be exactly `1` after portal proof of an Active contract |

`ImpactAffiliateProvider.isEnabled()` requires credentials **and** the Active
gate. Until then the shared sync cron logs `impact skipped (disabled)` and
other networks keep running. The skeleton never invents commission rates. With
`ENABLE_IMPACT_CONVERSION_INGESTION=true` the nightly worker does call the live
Partner API: it reads Impact Actions month by month and page by page (see
Order intake below).

## Admin Live gate

No catalogue sync adds an Impact programme (founder, 28 Oct 2026): an admin
adds each one, and the CSV seed below enters rows as `pending_review` +
`disabled: true`. Customer-facing Live uses the same admin approve + Live
toggle as Optimise / Accesstrade.

Asia platform inventory (Involve / Optimise / Accesstrade / Impact, env names
only): [affiliate-networks](./affiliate-networks.md).

## Related code

- `apps/api/src/impact/impact.provider.ts`
- `apps/api/src/impact/impact.service.ts` (the Partner API order read)
- `apps/api/src/impact/impact.mappers.ts` (Action to conversion mapping)
- `apps/api/src/affiliate/affiliate.module.ts` (registry registration)
- `OfferSource` / `NetworkSource` enums include `impact`

## Catalog ingest (ops)

Any portal My Brands CSV seeds Offers. Its path is the one required argument,
so a new export needs no code change. The 6 Sep export
(`docs/ops/exports/impact-my-brands-2026-09-06.csv`, 160 rows) stays committed
as the pinned test reference. Use an absolute path: a relative one resolves
from the current directory, and `npm -w` runs the script in `apps/api`.

```
npm run ingest:impact-active:dry -w gogocash-api -- /abs/path/export.csv
npm run ingest:impact-active -w gogocash-api -- --write-seed /abs/path/export.csv
MONGO_URI=… npm run ingest:impact-active:apply -w gogocash-api -- /abs/path/export.csv
```

The dry run reads no database, so it needs no `MONGO_URI`. `--write-seed` writes
`<export name>.seed.json` next to the export, never over the committed 6 Sep seed.

Inserts are `pending_review` + `disabled: true`. Customer Live still needs
admin approve + Live toggle. Do not set `IMPACT_ACTIVE_CONTRACT_GATE=1`
until credentials are on API+worker **and** at least one row is approved.

Columns are read by header name (case and padding ignored, extra columns
ignored). Required: `Advertiser URL`, `Advertiser Category`, `Program ID`,
`Program Name`, `Contract Status`, `Tracking Link`, `Allows Deep Linking` and
`Payout`. A file with no header, a missing column or a column named twice stops
the run with a message naming it and the headers found. Only `Active` rows are
seeded. A row whose cell count differs from the header's is refused rather than
read with shifted columns, and of two Active rows for one Program ID the first
wins.

Currency: a programme's currency comes from the file's `Currency` column. A
blank cell, or a file with no such column, falls back to `USD`: the dry-run
summary lists every row that would use the fallback, or says once that the file
has no currency column. A cell that is not a three-letter code refuses its row,
because a re-run never corrects a stored currency. The portal's own name for
this column is not confirmed (the 6 Sep export has none), so check the
summary's `currency.column` on the first run of a new export.

Rates (#3112): each row stores the partner's percent as the partner's terms
(`commissions`, for example `[{ "Commission": "35% - 45%" }]`) and a member
rate (`commission_store`) of the low end of the first percent (or range) the
payout text states, x (1 - Fee Structure system fee), cut to 2 decimals
(`memberCeiling` in `apps/api/src/offer/member-rate-rule.ts`). Two kinds of
payout seed no member rate, because the first percent is not the rate for
every event:

- a later percent below the first one, so one of its events pays less: six
  rows today, 12258, 48395, 48402, 48404, 48791 and 55878;
- a non-zero fixed amount before the first percent: 24422 (Preply, a
  `$50.00` subscription, then `70%` new trials) and 48219 (myebikes.com,
  `EUR30.00` before `5%-8%`). 49352 (GoMining) also states amounts first, but
  its first percent is 0%, so it never had a member rate.

A member rate that cuts to 0, or a payout with no percent (fixed amounts),
seeds no member rate either. Of the 160 seeded rows, 153 carry a partner rate
and 139 a member rate. Where no member rate is seeded, an admin sets one from
the Impact terms before go-live. Rates are written on insert only: a re-run
never replaces a rate an admin has reviewed. A re-run does set
`sync_mode: 'managed'` on every programme it lists, including one an admin
attached by hand as manual sync, which brings that row into the catalogue
refresh below. The dry run and `--write-seed` read no database and use the
30% default fee; `--apply` reads Fee Structure first and logs the fee it used.

## Catalogue refresh (#3111)

The Impact catalogue sync refreshes stored programmes only (founder, 28 Oct
2026), behind `IMPACT_CATALOGUE_REFRESH_ENABLED` (`1` writes, `dry-run` only
logs). It reads the account's ACTIVE contracts
(`GET /Mediapartners/{AccountSID}/Contracts`) and, for each Impact programme
already stored, rewrites only the partner's terms (`commissions`) and the sync
stamps. It never inserts a programme, never writes the member rate
(`commission_store`) and never changes the live switches, links or names.
Terms are rebuilt only from one ACTIVE contract whose events are each a plain
percent from 1 to 100 or a plain amount; anything else keeps the stored terms
and is counted in the `impact_catalogue_refresh` log line. Run it in dry-run
first: Impact does not document whether a rate reads `5` or `0.05`.

Before setting `1`, and after any later seed apply, run the read-only count with
`railway ssh --environment production --service gogocash-worker -- 'node -r ./scripts/register-swc-runtime.cjs scripts/count-impact-refresh-admin-rows.ts --confirm-target=<hosts>/<database>'`
(npm is removed from that image; the container starts in `/app/apps/api`; production migrations used `mongodb.railway.internal:27017/gogocash`, see `docs/mongo-index-baseline.md`). On a local checkout: `npm run audit:impact-refresh-admin-rows -w gogocash-api -- --confirm-target=<hosts>/<database>`.
`admin_attached` counts the rows an admin attached from a pasted Impact click
URL (`commission_tracking: 'impact'`, born manual sync) that a seed apply has
since set to managed: the refresh would replace any partner terms already stored on them.
It must be 0 (see the `IMPACT_CATALOGUE_REFRESH_ENABLED` row in
[kill-switches](../delivery/kill-switches.md)).

## Order intake (#3111)

The nightly re-read reads `GET /Mediapartners/{AccountSID}/Actions` by last
update, one month at a time (a month can take up to 20 page requests), and
passes each order to the authoritative ingest. Paging follows the page count
Impact declares (`@numpages`). An Action with no `Currency` is not ingested,
and a month where every Action lacks one fails. Each such Action is logged as
a count (`impact_actions_dropped_no_currency`) and kept as `dropped_no_currency`
on the run's `partner_reread_health` record. A mint writes a `deeplinks` receipt (`source: 'impact'`) and requires
a member id, so an order counts only when it came through a member's own
link. Switches: `ENABLE_IMPACT_CONVERSION_INGESTION=true` and
`PARTNER_REREAD_OTHER_NETWORKS_ENABLED=1` on the worker, plus the credentials
and `IMPACT_ACTIVE_CONTRACT_GATE=1`. The notice route is `GET`/`POST /impact/postback` on `gogocash-api` (#3111 slice 2). Impact's Event Notification URL carries `token=<IMPACT_POSTBACK_SECRET>` and the Actions field names (`Id`, `CampaignId`, `State`, `Payout`, `Amount`, `Currency`, `EventDate`, `SubId1`). It is open only with `ENABLE_IMPACT_CONVERSION_INGESTION=true`, the credentials and `IMPACT_ACTIVE_CONTRACT_GATE=1` on that service. A notice never approves (D36): APPROVED is stored as pending, REVERSED rejects, and a notice with no event date, id, currency, positive programme id or member tag in our link form (24 hex, with or without `user_id:`) is skipped. A notice whose member/offer/merchant has no Impact mint receipt is also skipped (`impact_notice_without_mint`) and does not insert a conversion id — the nightly pull may still store unmatched rows. Each notice is logged in `partner_order_notices` like Optimise's and AccessTrade's.

## Not this skeleton

SKU sync and the weekly digest (#3111, later slices): blocked on Phase 2 eng. Dogfood mint waits on the Active-contract gate **and** an admin-Live row.
