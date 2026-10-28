# Post-release partner sync check (#2877)

After a production release, prove the partner jobs actually ran. The crons run
on the **worker** only; the API has `CRON_ENABLED=false`. None of these jobs
writes a run log to the database, so the check reads the rows they touch and
the worker log.

The checks in this runbook are read-only. The one write is the #2833 apply in
step 1, a separate human step that is never part of the check itself.

## What is and is not on `main`

`main` was reset on 16 Oct 2026. Both the #2833 claims fix and the #2834
multi-link refresh have been ported back:

| #2877 item                                        | On `main`?  | What the check does                                                                                  |
| ------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------- |
| 1. Claims one-time fix (#2833)                    | Yes         | Counts the claims the fix still has to move. `PASS` at 0, `NOT_YET` while any is left.               |
| 2. Daily 05:00 Bangkok multi-link refresh (#2834) | Yes         | `PASS` / `FAIL` / `NOT_YET` for the links the job owns, with counts and error codes. Off by default. |
| 3. Monthly Optimise / AccessTrade catalogue sync  | Yes         | `PASS` / `FAIL` / `NOT_YET` with counts and error codes.                                             |
| 4. #2850 category-integrity latch                 | Yes         | `PASS` when the latch reads `ready` at the current migration version.                                |
| 4. #2844 Max cap back-pay                         | Yes (#4110) | The 0 = Off fix is on main. A read-only audit measures the back-pay it releases. See step 4.         |

## Before you start

- A **read-only** production Mongo user. Put the URI in your shell only, never
  in a ticket or chat: `read -rs MONGO_URI && export MONGO_URI`.
- The release time in UTC (the production promote). Call it `RELEASE`, for
  example `2026-10-21T00:00:00Z`.
- Access to the production worker service's logs on Railway.
- Run all commands from `apps/api`.

## 0. One command for the database evidence

```sh
npm run check:post-release-partner-syncs -- --since="$RELEASE"
npm run check:post-release-partner-syncs -- --since="$RELEASE" --json > post-release-check.json
```

Each section prints `PASS`, `FAIL`, `NOT_YET` or `NOT_ON_MAIN` with counts and
error codes. `NOT_YET` means the job has not run since `RELEASE`: re-run after
its scheduled time. The script refuses any write-looking flag (`--apply`,
`--write`, ...) and exits 2.

## 1. Claims one-time fix (#2833)

The section prints how many claims read "Submitted" but were never sent to a
partner, with the fix's own filter. On `main` only Submit sets "Submitted",
so once the fix is applied the count stays at 0 and the section reads `PASS`.

`NOT_YET` means the fix has not been applied to this database. Applying it is a
human step with a write-enabled user, never the read-only one above. From
`apps/api`:

```sh
npm run migrate:missing-orders-unsent-to-new:dry
npm run migrate:missing-orders-unsent-to-new -- --apply --confirm-target=<hosts>/<database>
```

The dry run only counts and prints the exact `--confirm-target` value. Keep the
apply output: its `affected` list (each id with its previous status) is the
rollback set. A second apply finds nothing. Then re-run step 0; the section
should read `PASS`.

## 2. Daily multi-link refresh (#2834)

The job runs at **05:00 Asia/Bangkok** on the worker, and only when both
`CRON_ENABLED` and `MULTI_LINK_RATE_REFRESH_ENABLED=1` are set there. It is
**off by default**: turning it on is an owner step, not part of the release.

It refreshes the links of grouped brands (`brand_id`) that have two or more
live partner links serving one country, the same choices the brand page offers
for the main link. Loose links and links with `cashback_allowed: false` are
left out. It writes rates and sync state only: never `partner_availability`,
`max_cap`, the brand's main links, or anything on conversions.

- **Database**, step 0 section `Daily multi-link refresh`, with `--since` set
  to just before a 05:00 Bangkok run (22:00 UTC the day before):
  - `pairs` and `links`: how many brand-country pairs and distinct links the
    job owns today. `pairs=0` means no grouped brand has two live partner
    links in a country yet; group brands first (#2875).
  - `NOT_YET` while the switch is off or the run has not happened.
  - `FAIL` lists the failure codes (`provider_not_configured`,
    `provider_no_confirmed_commercial_data`, `provider_request_failed`,
    `save_failed`).
- **Worker log** for the same run: one line
  `Multi-link rate refresh: pairs=... links=... succeeded=... failed=...`.
  The monthly catalogue sync writes the same sync fields, so this line is the
  proof that the daily job ran. While the switch is off, the worker logs
  `Multi-link rate refresh skipped` at 05:00 instead.

## 3. Monthly catalogue sync, 1st of the month, 12:00 server time

`CronExpression.EVERY_1ST_DAY_OF_MONTH_AT_NOON` in `offer/tasksService.ts` has
no time zone, so it runs at 12:00 in the worker's zone: **12:00 UTC = 19:00
Bangkok** if the worker runs on UTC. It runs only when the legacy cron gate is
on for the worker.

- **Worker log** around that time, one line per partner from
  `syncEnabledAffiliateProviders`. On 1 Sep 2026, Optimise failed with
  `OPTIMISE_CONTACT_ID is not configured` and AccessTrade never ran.
- **Optimise log lines (#3111)**. On 1 Oct 2026 Optimise refused the account
  (`403 ACCESS_DENIED`). How to read the lines now:
  - `affiliate sync: optimise failed: OPTIMISE_UPSTREAM_ERROR (upstream 403 ACCESS_DENIED)`
    (or 401): Optimise refused the key or account. It is never retried and
    no code change fixes it; the Optimise account or `OPTIMISE_API_KEY` must.
  - `Optimise catalogue page N failed (upstream 503), attempt 1 of 4; retrying in ... ms`:
    a timeout, 429 or 5xx on one page, tried again after a wait. Harmless
    when the run still ends with `affiliate sync: optimise upserted N`.
  - `Optimise catalogue read stopped at page N (...); returning ... as an incomplete list`:
    a later page never came back, or the read used its 30-minute budget.
    The brands read are saved, nothing is hidden, and the short-list guard
    line below (`feed_incomplete`) follows. The next run reads the full list.
  - `affiliate sync: optimise failed: OPTIMISE_UPSTREAM_ERROR (upstream 502)`
    with no `upserted` line: the first page failed four times.
- **Database**, step 0 section `Monthly catalogue sync`, with `--since` set to
  just before that run (for example `--since=2026-11-01T11:00:00Z`):
  - `optimise`: it had never had an offer row. After a good run expect
    `rows > 0` (new rows arrive as `pending_review` for admin to approve).
  - `accesstrade`: one live row was Lazada TH 520 (`Lazada TH 520
present=true`); `synced_since` should be at least 1.
  - `FAIL` lists the failure codes, for example `provider_request_failed`.
  - `live` already leaves out any programme flagged
    `cashback_allowed: false` (#2874).
- **Short-list guard (#3112)**. A worker line
  `Involve catalogue sync hid nothing: short-list guard refused (...)` (or the
  Optimise twin), with the "sent a short brand list" ops email, means the sync
  saved rates and new programmes but hid nothing. If the partner really lost
  those brands, a super admin accepts the list in admin (Brands › Tracking
  liveness, **Accept this list**); the next sync then hides them. Never delete
  a `partner_feed_baselines` document by hand. See
  [kill-switches](../../knowledge/delivery/kill-switches.md#catalogue-short-list-guard-accepting-a-smaller-partner-list-3112).

## 4. #2850 release checks and the #2844 back-pay count

- **Category-integrity latch**: step 0 section `#2850 category integrity` must
  be `PASS` (`status=ready` at the current `migration_version`).
- **R2 keys for logo saves** (not in the database): confirm the R2 variables
  the API expects are set on the production API service. Check names only,
  never print values.
- **`R2_TRUSTED_EXTRA_ORIGINS`**: must stay **unset** in production. Check it
  is absent from the service's variable list; do not read other values.
- **Max cap 0 = Off back-pay (#2844)**. The fix that reads a shop Max cap of 0
  or below as "Off" is on main (#2837 / D1, #4110): such a purchase is now
  capped at the global safety limit `feerates.max_cap`, or at 0 when that
  limit is not readable. Before the fix, a cap of 0 capped it at 0 and a
  negative cap at its own value. The founder approved the back-pay this
  releases (#2844, 26 Oct 2026). This read-only audit measures that release
  against the old rule. It pays nothing.

  ```sh
  npm run audit:max-cap-zero-backpay
  npm run audit:max-cap-zero-backpay -- --json > backpay-summary.json
  ```

  It prints the production `feerates.max_cap` (the safety limit "Off" uses),
  the 0-cap offers, the extra amount per currency split into
  _withdrawable at once_ and _pending_, and the referral `zero_bonus` rows that
  turn owed under the fix, with how many of those the daily referral debt note already
  shows as owed today. Every output repeats that the fix is on main and that
  the script pays nothing.

  For a spot check of individual purchases, export the per-purchase list to a
  protected file. It holds partner conversion ids and the last 6 characters
  of member ids:

  ```sh
  (umask 077; npm run audit:max-cap-zero-backpay -- --list > backpay.csv)
  ```

## Close-out

Paste into #2877 the step 0 output (offer ids and counts, no member data) and
the worker log lines above. Paste the back-pay summary (not the CSV) into
#2844. Never paste the Mongo URI, a secret value, or the `--list` CSV.
