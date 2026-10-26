# Purchases still owed their GGQ points (#3100)

Read this before setting `PURCHASE_PAYOUT_REPAIR=apply`, or when the 06:00 ops
report says approved purchases are still without their points.

## Summary

- The nightly purchase payout grants a member their GGQ points for an approved
  purchase, plus their inviter's referral bonus and the confirmation notice. When
  this runbook was written, production ran it in report mode
  (`PURCHASE_PAYOUT_REPAIR=dry`), which writes nothing.
- The 1,572 owed purchases counted between 30 Sep and 2 Oct 2026 are an upper
  bound. The count included GoGoCash payout rows, guest clicks and rows with no
  member.
- This change adds a read-only audit and two counts in the 06:00 report. It pays
  nothing, stamps nothing and writes nothing.
- Do not set `PURCHASE_PAYOUT_REPAIR=apply` until the inside refusals in the audit
  are 0, or the slice that makes `apply` safe has landed. See the apply warning
  below.

## What the nightly job does

- `TasksService.handleCron` in `apps/api/src/point/tasksService.ts` runs at
  midnight and is gated by `CRON_ENABLED`.
- The repair stamps a candidate purchase `ready` only when
  `planPurchasePayoutStamp` in `apps/api/src/point/purchase-payout-repair.ts`
  accepts it. In `dry` it only counts the purchases it would stamp ("would become
  payable"). In `apply` it writes the stamp.
- The award loop pays every purchase stamped `ready`, through
  `awardReconciledPurchaseConversion` in `apps/api/src/tasks/legacy-purchase-writer.ts`.
  It runs in every mode, so a purchase stamped `ready` by any route is paid that
  night.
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
| `no_conversion_identity` | The row has no provider conversion id, so the payout key cannot be built. Today such a row makes the repair's single try stop, and the rest of that repair pass is skipped. | A developer. |
| `stale_stamp` | The row is stamped `ready` under another payout key or version, so the writer refuses it. | A developer. |
| `guest` | A logged-out click (`user_id:guest`). There is no member to pay. The award scan's identity clause matches these rows, so a stamped one reaches the writer and is refused there. | A developer, before `apply`. |
| `no_member` | No member can be read from `user_id` or `aff_sub1`. | A developer. |
| `member_conflict` | `user_id` and `aff_sub1` name different members. The writer refuses it. | A developer. |
| `invalid_member` | The member id is not 24 hex characters, so the writer cannot build an ObjectId from it and would throw. | A developer. |
| `legacy_point_exists` | A `points` row for this purchase and member already exists. The retired job wrote it with no idempotency key, and the writer dedupes only on that key, so paying again would credit the purchase twice. | A developer, before `apply`. |
| `unsupported_currency` | The currency is neither THB nor USD. | A developer. |
| `invalid_amount` | The amount, frozen or from the sale, is not a whole number of points, 0 or more. | A developer. |

The counts are conservative. A `no_member` row without a `user_id:` prefix is never
selected by the nightly award scan, so it is not a payment risk today.

## The apply warning

Do not set `PURCHASE_PAYOUT_REPAIR=apply` while the audit reports refusals inside the
nightly window other than `paid`, `not_a_purchase` and `quarantined`. On today's code,
one refused row can stop the rest of that night's payouts.

The fix is a separate slice, and it must land before anyone sets `apply`. It makes
the repair skip refused rows and count them by reason, makes the award loop catch
each row on its own, and stops a USD row from being paid on a night the exchange
rate read gives no usable rate.

If the audit shows purchases stamped `ready` but still unpaid, the award loop is
failing. That count is paid even in report mode, so a figure above 0 on two days in a
row needs a developer.

## Approvals older than 90 days

The nightly job never reaches an approval older than 90 days, so those members are
still owed their points. A one-time catch-up for them is not built. It needs a
founder decision:

- Option A: credit them as normal purchases. This changes the closed monthly
  leaderboards that are computed live from purchase points.
- Option B: credit the balance only, so the closed leaderboards stay frozen. The
  legacy reward reconciliation then needs to learn the new row shape.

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
