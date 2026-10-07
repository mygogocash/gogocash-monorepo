# #3100 — Purchase GGQ points catch-up

Members are owed GGQ points for approved purchases the nightly job only
**reports**. The repair stamps payable rows inside a 90-day approval window;
approvals older than that age out of the report forever. This runbook pays the
backlog (points only) without touching the referral bonus.

## Root cause

1. `PURCHASE_PAYOUT_REPAIR` on `gogocash-worker` has been in report-only mode
   (`dry` / unset-as-dry), so the midnight job logs N owed purchases and writes
   nothing.
2. The repair window is 90 days from approval
   (`PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS`). Older approvals never become payable
   through the nightly path.
3. Points (GGQ) and the referral cash bonus were coupled in the award wiring;
   catch-up and the nightly award must be able to credit points while referral
   stays off (#3101).

## Owner rules

- Points = GGQ on the member points balance (closed leaderboard months stay
  frozen).
- Referral bonus = real money; switch it **off** before catch-up apply (#3101).
- Pay only partner-**approved** purchases. Never in advance.
- Dry-run first. Apply only after the team reviews the list.

## Prerequisites

1. Merge the catch-up PR and promote when CI is green (founder).
2. Confirm `REFERRAL_BONUS_ENABLED` is **not** `true` on the worker/API that
   will run apply (#3101).
3. Read-only Mongo URI for dry-run; apply needs a write URI and founder Gate 2.
4. Optional: take a mongodump before apply.

## Dry-run (default — writes nothing)

From `apps/api`:

```bash
MONGO_URI='…' npm run catchup:purchase-ggq-points
# or
MONGO_URI='…' npm run catchup:purchase-ggq-points:dry
```

Admin (superadmin, read-only):

```http
GET /point/catchup-purchase-ggq
```

The report lists each owed row: member, conversion id, shop, approval date,
points due, whether it is older than the 90-day repair window, and whether it
still needs a `ready` stamp. `owed` is the actionable count; 1,572 in the
issue is an upper bound before member / synthetic filters.

## Apply (founder/ops only — never from an agent)

```bash
MONGO_URI='…' npm run catchup:purchase-ggq-points:apply -- \
  --confirm-target=<hosts>/<db>
```

`<hosts>/<db>` must match the sanitized Mongo target printed by the dry-run
start line. Apply stamps `ready` where needed, then credits GGQ points through
the same writer as the nightly job — **without** a referral hook. Re-running
is safe: already-paid rows are skipped.

## After apply — keep the nightly path healthy

1. Set `PURCHASE_PAYOUT_REPAIR=apply` on `gogocash-worker` so new approvals
   inside the 90-day window stamp and pay without another catch-up.
2. Confirm the next midnight log shows `made payable=0` (or near-zero) and
   members' GGQ balances moved for the listed rows.
3. Leave `REFERRAL_BONUS_ENABLED` off until #3101 says otherwise.
4. When backlog grows again, the dry repair warning is the signal; wire it into
   the ops-alert email plan when that lands.

## Related code

- `apps/api/src/point/purchase-ggq-catchup.ts` — filter, plan, run
- `apps/api/src/point/purchase-payout-repair.ts` — nightly 90-day stamp
- `apps/api/src/point/tasksService.ts` — nightly award + `catchupPurchaseGgqPoints`
- `apps/api/scripts/catchup-purchase-ggq-points.ts` — CLI

## Related issues

- #3100 (this backlog)
- #3101 (referral bonus toggle — separate payout)
- #3093 / #3095 (approved orders stuck Pending — different pipeline)
- #3273 (parent epic)
