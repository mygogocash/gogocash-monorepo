# Post-release partner sync check (#2877)

After the release that ships the partner and claims work (#2833, #2834, #2850),
prove each job actually ran in production. The crons run on the **worker**
only; the API has `CRON_ENABLED=false`. None of these jobs writes a run log to
the database, so the check reads the rows they touch and the worker log.

Everything in this runbook is read-only except step 1b, which is the one
approved one-time data fix and needs its own `--confirm-target`.

## Before you start

- A **read-only** production Mongo user. Put the URI in your shell only, never
  in a ticket or chat: `read -rs MONGO_URI && export MONGO_URI`.
- The release time in UTC (the production promote). Call it `RELEASE`, for
  example `2026-09-29T00:00:00Z`.
- Access to the production worker service's logs on Railway.
- Run all commands from `apps/api`.

## 0. One command for the database evidence

```sh
npm run check:post-release-partner-syncs -- --since="$RELEASE"
npm run check:post-release-partner-syncs -- --since="$RELEASE" --json > post-release-check.json
```

Each section prints `PASS`, `FAIL` or `NOT_YET` with counts and error codes.
`NOT_YET` means the job has not run since `RELEASE` — re-run after its
scheduled time. The sections map to the steps below.

## 1. Claims one-time fix (#2833)

Claims marked "Submitted" but never sent to a partner go back to New.

a. Dry run (read-only). Record the printed `affected` list; it is the rollback
   set.

```sh
npm run migrate:missing-orders-unsent-to-new:dry
```

b. Apply — **needs a read-write user and the owner's go-ahead**. Use the exact
   `--confirm-target` value the dry run printed.

```sh
npm run migrate:missing-orders-unsent-to-new -- --apply --confirm-target=<hosts>/<db>
```

c. Verify: re-run step 0. **PASS** = `no Submitted-but-unsent claims remain`.
   A second apply finds nothing, so it is safe to repeat.

Rollback: set each id in the recorded `affected` list back to its
`previous_status`.

## 2. Daily 05:00 Bangkok multi-link refresh (#2834)

Runs at `0 0 5 * * *` Asia/Bangkok = **22:00 UTC the day before**. Step 0 prints
the first due time after `RELEASE`.

- **Worker log**, the first run after release. Expect one line:
  `Multi-link rate refresh: brands=<n> links=<n> succeeded=<n> failed=<n> ...`.
  As of 26 Sep 2026: 14 brand-country pairs, 21 links. A catalogue change can
  move these numbers; a very different number deserves a look.
  - `Multi-link rate refresh skipped: MULTI_LINK_RATE_REFRESH_ENABLED=false` —
    the flag is off on the worker.
  - No line at all — the worker is not running crons (check `CRON_ENABLED`
    on the **worker** service).
- **Database**, step 0 section `Daily multi-link refresh`:
  - PASS: every link refreshed since release.
  - FAIL: lists each failed link and its code. `provider_not_configured`
    means a partner key is missing on the worker;
    `provider_request_failed` is a partner outage or rate limit (Optimise is
    paced at one lookup a minute); `provider_no_confirmed_commercial_data`
    means the partner answered with no rates.
- Shopee TH KOL (Involve 5030) must **not** appear once it carries
  `cashback_allowed: false` (#2874); see `npm run audit:cashback-disallowed-offers`.

## 3. Monthly catalogue sync — 1 Oct 2026, 12:00 server time

`CronExpression.EVERY_1ST_DAY_OF_MONTH_AT_NOON` in `offer/tasksService.ts` has
no time zone, so it runs at 12:00 in the worker's zone: **12:00 UTC = 19:00
Bangkok** if the worker runs on UTC. First run since `OPTIMISE_CONTACT_ID` and
the AccessTrade keys were added to the worker.

- **Worker log** around that time, one line per partner:
  - `affiliate sync: optimise upserted <n>` / `affiliate sync: accesstrade upserted <n>` — ran.
  - `affiliate sync: <partner> failed` — read the stack below it. On 1 Sep,
    Optimise failed with `OPTIMISE_CONTACT_ID is not configured`.
  - `affiliate sync: <partner> skipped (disabled)` — the partner is switched
    off in the registry.
- **Database**, step 0 section `Monthly catalogue sync` with
  `--since=2026-10-01T11:00:00Z`:
  - `optimise`: it has never had an offer row. After a good run expect
    `rows > 0` (new rows arrive as `pending_review` for admin to approve).
  - `accesstrade`: one live row today, Lazada TH 520
    (`Lazada TH 520 present=true`); `synced_since` should be at least 1.

## 4. #2850 release checks (and #2844 back-pay)

Do these **before** promoting #2850 to production:

- **Back-pay count (#2844)**, read-only:

  ```sh
  npm run audit:max-cap-zero-backpay
  npm run audit:max-cap-zero-backpay -- --json > backpay-summary.json
  ```

  It prints the production `feerates.max_cap` (the safety limit "Off" uses),
  the 0-cap offers, the extra amount per currency split into *withdrawable
  now* and *pending*, and the referral `zero_bonus` rows that become owed. Get
  owner sign-off on the totals. For the two-customer spot check after release,
  export the per-purchase list to a protected file (it holds member ids):

  ```sh
  (umask 077; npm run audit:max-cap-zero-backpay -- --list > backpay.csv)
  ```

- **Category-integrity latch**: step 0 section `#2850 category integrity` must
  be PASS (`status=ready`).
- **R2 keys for logo saves** (not in the database): confirm the R2 variables
  the API expects are set on the production API service. Check names only,
  never print values.
- **`R2_TRUSTED_EXTRA_ORIGINS`**: must stay **unset** in production. Check it
  is absent from the service's variable list; do not read other values.

## Close-out

Paste into #2877 the step 0 output (it contains offer ids and counts, no member
data) and the worker log lines above. Never paste the Mongo URI, a secret
value, or the `--list` CSV.
