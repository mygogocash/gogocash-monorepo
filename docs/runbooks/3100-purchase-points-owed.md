# Purchases still owed their GGQ points (#3100)

Read this before setting `PURCHASE_PAYOUT_REPAIR=apply`, or when the 06:00 ops
report says approved purchases are still without their points.

## Summary

- The nightly purchase payout grants a member their GGQ points for an approved
  purchase, plus their inviter's referral bonus. It sends no cashback notice (#3100
  review round 1). When this runbook was written, production ran it in report mode
  (`PURCHASE_PAYOUT_REPAIR=dry`), which writes nothing.
- The 1,572 owed purchases counted between 30 Sep and 2 Oct 2026 are an upper
  bound. The count included GoGoCash payout rows, guest clicks and rows with no
  member.
- This change adds a read-only audit and two counts in the 06:00 report. It pays
  nothing, stamps nothing and writes nothing.
- Slice 2 made `apply` safe: the repair refuses and counts what the writer would
  refuse, the writer skips a purchase the retired job already paid and a USD
  purchase on a night with no usable rate, and one failing purchase no longer
  stops the others. Follow 'Before and after apply' below.
- Slice 3 makes the credit balance-only (founder, 2 and 30 Oct 2026: closed
  leaderboard months stay frozen; repaired points credit to balances only). The
  `apply` stamp marks each purchase `legacy_point_balance_only: true`, and the
  writer then credits `action: 'purchase_balance_only'` instead of `purchase`.
  The balance (`GET /point`) adds every credit whatever its action, so members
  are paid in full; no leaderboard month counts it, closed or open. In `dry`
  nothing is stamped, so nothing changes until `apply`.

## What the nightly job does

- `TasksService.handleCron` in `apps/api/src/point/tasksService.ts` runs at
  midnight and is gated by `CRON_ENABLED`.
- The repair runs `classifyOwedPurchase` in
  `apps/api/src/point/purchase-points-owed.ts` first (the writer's own refusals),
  then `planPurchasePayoutStamp` in `apps/api/src/point/purchase-payout-repair.ts`,
  then the ledger check, and only then stamps a candidate purchase `ready`. In
  `dry` it only counts the purchases it would stamp ("would become payable"). In
  `apply` it writes the stamp, with `legacy_point_balance_only: true` since
  slice 3.
- The award loop pays every purchase stamped `ready`, through
  `awardReconciledPurchaseConversion` in `apps/api/src/tasks/legacy-purchase-writer.ts`.
  It runs in every mode, so a purchase stamped `ready` by any route is paid that
  night. Since slice 3 a purchase carrying that mark is credited under
  `action: 'purchase_balance_only'`. Since slice 3b the hand-run legacy reward
  reconciliation (`apps/api/scripts/reconcile-legacy-quest-rewards.ts`) writes
  the mark with its own `ready` stamp too. Only a purchase stamped `ready` before
  slice 3b without the mark is credited as `purchase`, which counts in its
  purchase month on the legacy monthly leaderboard.
- The hand-run reconciliation's `--apply` confirms the dry run's evidence
  checksum, which covers the data only, not the code. A dry run from one
  build and an apply from another both pass it, so an apply from a build
  before slice 3b would still write `ready` stamps without the mark. Run
  `--dry-run` and `--apply` from the same deployed build, at or after
  `d86a7ec8d` (#3100 slice 3b). Before the apply, check that no
  `purchase-state:` operation in the dry-run report leaves a row `ready`
  without the mark: each one that sets
  `legacy_point_reconciliation_status: 'ready'` must either also set
  `legacy_point_balance_only: true` or target a row that already has it.
  An operation sets only the fields that change (`addPurchaseState`), so a
  row that already has the mark, such as one un-stamped in step 6 of 'Before
  and after apply' (the mark stays), gets an operation without it, and
  nothing in the report shows that mark. Take those ids from the archived
  dry-run JSON report, never by hand. This prints how many there are, then
  the list to paste:
  `jq -r '[.operations[] | select((.identity | startswith("purchase-state:")) and .set.legacy_point_reconciliation_status == "ready" and .set.legacy_point_balance_only != true) | .id] | (length | tostring), (map("ObjectId(\"" + . + "\")") | join(", "))' <dry-run-report.json>`
  Then, with a read-only user on the database the apply writes to (mongosh
  starts in `test`), count how many of those rows carry the mark:
  `db.conversions.countDocuments({ _id: { $in: [<the list jq printed>] }, legacy_point_balance_only: true })`
  The count must equal the number jq printed. A smaller count fails the
  check whatever the cause (a row without the mark, the wrong database, an
  id without `ObjectId()`, an id left out): stop, and do not apply. If jq
  prints 0, there is nothing to look up.
- Reach: once the repair is on (`dry` or `apply`), both the repair and the award
  scan look back `PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS` (90) days from approval. The
  approval date is `lifecycle_occurred_at`, or the purchase date for a row with no
  lifecycle date. A purchase approved before that window is never stamped or paid.

## Run the audit (read-only)

Use a read-only database user. The audit has no write path, and `--apply` is refused
before any connection opens.

```
MONGO_URI='<read-only uri>' npm run audit:purchase-points-owed -w gogocash-api -- --json
```

| Option | What it does |
| --- | --- |
| `--json` | Prints the summary as JSON. Counts only, no ids. |
| `--list` | Prints one CSV row per purchase: conversion id, and the last 6 characters of the member id. Write it under `umask 077`: `(umask 077; MONGO_URI='<read-only uri>' npm run audit:purchase-points-owed -w gogocash-api -- --list > owed.csv)`. Never paste it into a ticket or a chat. |
| `--thb-per-usd=<n>` | Prices USD purchases the way the nightly job does, in THB per USD. `<n>` must be above 0. Without it, USD purchases are counted and not priced. |

The summary has two parts.

- **Inside the nightly window:** owed purchases, payable purchases, distinct members,
  points due, USD purchases that need a rate, purchases stamped `ready` but still
  unpaid, the count the nightly log line would print as "would become payable", and
  refusals by reason.
- **Outside the nightly window:** the same counts, the approvals before the cutoff,
  after the run time, or with no readable approval date, and payable purchases by
  Bangkok purchase month.

## Refusal reasons

The audit gives each purchase the reason the nightly writer would refuse it. The
first reason that applies is the one shown.

| Reason | What it means | Who acts |
| --- | --- | --- |
| `paid` | Points were already added. | Nobody. |
| `not_a_purchase` | A GoGoCash payout row, a quest reward or a referral bonus, not a purchase. It is never paid as purchase points. | Nobody. It is excluded by design. |
| `quarantined` | A person quarantined the row in reconciliation. The nightly job never overrides that decision. | The person who quarantined it. |
| `no_conversion_identity` | The row has no provider conversion id, so the payout key cannot be built. The repair refuses and counts it. | A developer. |
| `stale_stamp` | The row is stamped `ready` under another payout key or version, so the writer refuses it. | A developer. |
| `guest` | A logged-out click (`user_id:guest`). There is no member to pay. The repair refuses and counts it, so it is never stamped. | A developer. |
| `no_member` | No member can be read from `user_id` or `aff_sub1`. | A developer. |
| `member_conflict` | `user_id` and `aff_sub1` name different members. The writer refuses it. | A developer. |
| `invalid_member` | The member id is not 24 hex characters, so the writer cannot build an ObjectId from it and would throw. | A developer. |
| `legacy_point_exists` | A `points` row for this purchase and member already exists. The retired job wrote it with no idempotency key, and the writer dedupes only on that key, so paying again would credit the purchase twice. | Nobody. The retired job, or a credit under another key, already paid it; the payout never pays it again. Each skip is logged with the conversion `_id`; a developer spot-checks a sample, because an id shared across networks could also block an owed payment. |
| `unsupported_currency` | The currency is neither THB nor USD. | A developer. |
| `invalid_amount` | The amount, frozen or from the sale, is not a whole number of points, 0 or more. | A developer. |
| `no_usd_rate` | The writer's guard, not the audit: a USD purchase with no frozen amount on a night when the exchange rate read gave no usable rate. The row stays `ready` and is paid on the next night with a rate. | Nobody, unless it repeats for days: then a developer checks the rate source. |

The counts are conservative. A `no_member` row without a `user_id:` prefix is never
selected by the nightly award scan, so it is not a payment risk today.

## Before and after apply

1. **Promote** this change to production. The founder approves each promote.
2. **Dry run.** With `PURCHASE_PAYOUT_REPAIR=dry` on `gogocash-worker`, read the
   next midnight log line `Purchase payout repair (dry): made payable=<n>
   skipped=...`. `<n>` should be close to the audit's inside "payable" count. The
   window moves one day each night, so purchases approved more than 90 days ago
   drop out. Also read `error=` in the repair line and `points=` in the award line
   (points on the purchases completed that night, including a replay of an earlier
   credit). `error=` above 0 needs a developer. Since slice 3 a second repair
   line, `Purchase payout repair (dry): payable points=<n> usd_unpriced=<u>
   (balance only)`, gives the points `apply` would credit to balances for those
   purchases: THB purchases and frozen amounts are summed; the `<u>` USD
   purchases are priced by the writer with that night's rate, so they are
   counted, not summed.
   Before apply, read the audit's inside "stamped ready but still unpaid" count
   (`inside.stamped_ready` in `--json`). It should be 0. If it is not, a developer
   checks those rows for `legacy_point_balance_only: true` first: a row stamped
   `ready` before slice 3b without the mark is credited as `purchase`.
3. **Apply.** The founder sets `PURCHASE_PAYOUT_REPAIR=apply`. At the next midnight
   the repair stamps the rows `ready`, and the award loop pays them. It logs
   `Purchase payout award: paid=<n> points=<n> skipped=<reasons> failed=<n>`.
4. **What paying does besides points.** Three effects, measured on 27 Oct 2026
   (counts only):
   - **Inviter bonuses:** they follow each friend's sign-up stamp
     (`referral_bonus_eligible`), not the live switch. Each one is withdrawable cash
     for the inviter, and `referral_bonus_paused=true` only defers it. On 27 Oct, 0
     owed in-window purchases qualified. Re-check on the dry night by counting owed
     purchases whose member is a referred friend with `referral_bonus_eligible: true`,
     approved on or after `inviter_bonus_started_at`. Also count referred friends with
     NO `referral_bonus_eligible` stamp. Their bonuses wait as `awaiting_stamp` and pay
     if a later backfill stamps them `true`.
   - **Notices:** this slice stops the payout from sending `cashback.confirmed`,
     because it showed points as withdrawable cash and would have sent about 2,552
     notices (up to 277 to one member). Members see the points in their history. A
     correct purchase notice is a follow-up.
   - **Leaderboards:** none change (founder, 2 and 30 Oct 2026). Since slice 3
     every purchase the repair stamps is credited under
     `action: 'purchase_balance_only'`. The balance adds it; the legacy monthly
     leaderboard leaves it out; the live quest scoring reads only `purchase`
     rows. Only quest months on live scoring are unaffected: the API runs
     `QUEST_PROVISIONAL_SCORE_MODE=live`, the quest's id is in
     `QUEST_PROVISIONAL_SCORE_QUEST_IDS`, and its `provisional_scoring.state`
     is `live` or `frozen` (see
     [the provisional-score rollout](../current-quest-provisional-score-rollout.md)),
     and their boards score purchases from the orders. With the mode at
     `shadow` or `off` (`off` is the rollback value), the legacy monthly
     leaderboard serves every quest month. A quest month served by
     the legacy monthly leaderboard shows none of these credits while `apply` is
     on: an open month there shows no purchase points for its new approvals, and
     its rank prizes read that same board. (task_v2 boards never counted purchase
     credits.) The member's own "Your points by month" chart places every credit
     on the day it is credited, so the backpay shows in the window of the apply
     night.
5. **Verify:** re-run the audit. The inside "payable" count should be near 0, and
   "stamped ready but still unpaid" should be 0. A `failed=` count above 0 needs a
   developer. Each failing purchase is named in the log by its conversion `_id`.
   Also read `points=` in the award line (points on the purchases completed that
   night, including a replay of an earlier credit) and `error=` in the repair line;
   `error=` above 0 needs a developer.
6. **Roll back.** Unsetting `PURCHASE_PAYOUT_REPAIR`, or setting it to `dry`, does NOT
   stop payment: the award loop pays every row already stamped `ready` in every
   mode. To stop mid-way, either:
   - set `CRON_ENABLED=false` on `gogocash-worker` (founder approval; it stops every
     legacy cron on the worker, including the nightly partner re-read); or
   - **Un-stamp the unpaid rows (founder approval).**
     1. FIRST set `PURCHASE_PAYOUT_REPAIR` to `dry`, or unset it. Otherwise the next
        midnight repair stamps the rows again and pays them in the same run.
     2. Then `$unset` the four stamp fields `legacy_point_reconciliation_status`,
        `legacy_point_reconciliation_version`, `legacy_point_payout_key` and
        `legacy_point_reconciled_at` on the rows that match
        `legacy_point_reconciliation_status: 'ready'`, `add_point: { $ne: true }` and
        `legacy_point_amount: { $exists: false }`.

     Leave `legacy_point_balance_only` in place: a row stamped again later, by any
     route, still pays balance-only.

     Rows that already have a frozen `legacy_point_amount` stay `ready` on purpose:
     the next run completes them without a second credit, because the payout key
     replays.

     While payouts are stopped, do not call `GET /point/save-points`. That route runs
     the same award loop and pays every row still stamped `ready` inside the job's
     window: 90 days from approval while `PURCHASE_PAYOUT_REPAIR` is `dry` or `apply`
     (the purchase date for rows with no approval date), or the last 10 days of
     purchases when it is unset or `CRON_ENABLED=false`.

   Credits already made stay; the ledger has no reversal for them.

   Do not revert slice 3 after `apply`: its leaderboard filter is what keeps
   balance-only credits off the months they were bought in.

## Approvals older than 90 days

The nightly job never reaches an approval older than 90 days, so those members are
still owed their points. A one-time catch-up for them is not built. It needs a
founder decision:

- Option A: credit them as normal purchases. This changes the closed monthly
  leaderboards that are computed live from purchase points.
- Option B: credit the balance only, so the closed leaderboards stay frozen. Slice
  3 built this credit for the nightly window (`legacy_point_balance_only` on the
  purchase, `action: 'purchase_balance_only'` on the credit), and the legacy reward
  reconciliation reads it as the purchase's points. A catch-up for approvals older
  than 90 days is still not built. Since slice 3b a hand-run reconciliation apply
  marks every purchase it stamps `ready`, older approvals included. No payer
  reaches those, so the mark pays nothing until a catch-up exists, and an
  Option A catch-up would have to ignore it.

The audit's purchase-month table gives the figures for that decision.

## The 06:00 report line

With `OPS_DAILY_REPORT_ENABLED=1`, the daily ops report adds three lines:

- **Approved purchases still without points (upper bound):** approved more than 2
  days ago and still without their points. Two days give the nightly job at least
  one full pass. The report does not read the points ledger, so this count may
  include purchases the retired job already paid. Run the audit for the exact list.
- **Of those, outside the nightly points job's reach:** approved more than 90 days
  ago, or with a future or unreadable approval date.
- **Nightly points job:** `Paying`,
  `Reporting only: stamps nothing, pays rows already stamped ready`, or
  `Off: stamps nothing, pays rows already stamped ready`, read from
  `PURCHASE_PAYOUT_REPAIR` and `CRON_ENABLED`.

The subject and the closing line count only the first count minus the second, so
purchases outside the nightly job's reach never say the job failed. The report shows
counts only, and it never changes data. When that difference is above 0, the email
asks for a developer. To stop the line, unset `OPS_DAILY_REPORT_ENABLED`. The switch
is listed in `../../knowledge/delivery/kill-switches.md`.
