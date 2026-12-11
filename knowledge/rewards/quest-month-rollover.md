---
type: Runbook
title: Quest month-rollover
description: Pin CURRENT_QUEST_SCORE_SCOPE to the new month only after that quest exists, and never while the current window is still open.
tags: [audience:internal, rewards]
timestamp: 2026-09-08T00:00:00Z
---

# Quest month-rollover

`CURRENT_QUEST_SCORE_SCOPE` in
`apps/api/src/tasks/quest-conversion-score-operator.ts` is the **one** window
the provisional-score worker reconciles. Pinning the next month while the
current month is still live empties the live leaderboard. That is the Sep 2026
incident: the constant was still August (`b1769d13…`) after Sep scoring went
live, so `quest_user_score_projections` for Sep stayed 0. Fix was
[#2423](https://github.com/mygogocash/gogocash-monorepo/pull/2423). Playbook
source: [#2424](https://github.com/mygogocash/gogocash-monorepo/issues/2424)
(GGC-324). Oct prep ticket:
[#2510](https://github.com/mygogocash/gogocash-monorepo/issues/2510) (GGC-325).

## Decision B (founder lock)

1. **Points are month-on-month.** Once the new month's quest has
   `provisional_scoring` live, conversions score as they land
   (`tracked_pending_v1`). No wait for merchant approval or 7 days for the
   board.
2. **`after_days` / `delay_days=7`** is prize-payout freeze **after campaign
   end only**, never an in-month points delay.

## Do not pin early

Verified 2026-09-08 against production `GET /point/quests-live` and
`GET /point/get-quest-all`: the only open quest is Sep
`6007b9532f1833859a76be24` (ends `2026-09-30T16:59:00.000Z`). There is **no**
October quest document yet.

Do **not** change `CURRENT_QUEST_SCORE_SCOPE` to October until:

1. An Oct GGQ quest exists in production Mongo and you have its `_id`.
2. It is ~28 Sep (Manut routine 28–30 Sep 09:00 BKK), not weeks before the 1st.

Pinning October on 8 Sep would stop Sep reconcile the same way the August
constant stopped Sep.

## Checklist (before each 1st)

1. Create/open the new month's GGQ quest in admin. Copy `_id`.
   **Set this month's task brands before the 1st (there is no default set).**
   From the January 2027 GGQ (`TASK_BRANDS_ONLY_FROM`, 1 Jan 2027 00:00
   Bangkok) only the quest's own task brands pay extra points, once per brand
   per month. A quest with no task brands pays no extra points, the customer
   extra-point list is empty, and `seed-quest-tasks-from-offers` will not fill
   it from brands' own `extra_point`.
2. PR: pin `CURRENT_QUEST_SCORE_SCOPE` to that `quest_id` plus the Bangkok
   calendar month in UTC, and six-day `arrival_grace_end_at`. Update
   `CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE` to the quest document's own
   `start_date` / `end_date` (read them from production; the +1 / −1 minute
   inset is not a fixed rule). Spec
   `pins the … campaign to the full Bangkok calendar month and six-day grace`
   must move with it. Timing: merge the new pin only after the previous
   month's `arrival_grace_end_at` (the grace re-read in
   `QuestProvisionalScoreReconciliationService` reads only the pinned quest,
   so an early pin skips the previous month's grace re-read). Live scoring
   reads each quest's own `provisional_scoring`, so steps 4 and 5 still
   happen before the 1st.
3. Gate 2 merge, then promote `main` → `preview` → **`production`** (Railway
   tracks `production`).
4. Mongo: `reward_distribution_mode=after_days`, `delay_days=7`, then
   `configure:quest-scoring --apply` live.
5. Railway: `QUEST_PROVISIONAL_SCORE_MODE=live`, consumer on, allowlist =
   prior month + new month.
6. If conversions already landed before the pin: operate backfill and/or
   `updatedAt` bump + gap-scan rewind. Do **not** wait on reconcile
   (pending-only) or recent-only gap-scan — that left Sep at 0.
   When the quest is live but the operator refuses it (scope pin not moved,
   or quest dates off the +1/−1 minute inset, as in Oct 2026, #3490), use
   `apps/api/scripts/requeue-quest-score-conversions.ts`. It bumps only
   in-window purchases that have no score job yet and that the scorer can
   count, in paced batches, and refuses until the services are already
   scoring the quest. Prefer it to a hand-rewound gap-scan lease, which
   re-reads every month and can touch a quest whose prize is not yet paid.
   Production Mongo is reachable only from inside the service, and the image
   has no npm and read-only code, so run it there as one copied file:
   1. `railway ssh` into `gogocash-api`. Write the file to
      `/app/apps/api/.e2e/requeue-quest-score-conversions.ts` (the one
      writable folder under `apps/api`), and check it arrived whole with
      `wc -l` against the repo copy.
   2. Dry run: `cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs .e2e/requeue-quest-score-conversions.ts --quest=<id>`
   3. Read the report. The first line names the `target` it read (no
      password); check it is the production database. `targets` is what
      will move. `skipped_unscorable` (prize payouts, zero sales, no member,
      flagged) is never touched. `targets_non_thb` need a live FX quote, and
      a failed quote loses the purchase. `targets_referral_watch` drop out
      of the 06:00 digest and the admin owed list for three days.
      `targets_referral_marked` make the next morning's referral heartbeat
      say healthy whatever happens, so check the payout job directly that
      day. Note `jobs.by_status.completed` and `jobs.quarantined_by_code`
      for step 5. The last line prints the exact `--confirm-target`.
   4. Apply: the same line plus `--apply --confirm-target=<hosts>/<db>`,
      under `nohup` with its output in a file so the report survives a
      dropped session, for example
      `nohup node -r ./scripts/register-swc-runtime.cjs .e2e/requeue-quest-score-conversions.ts --quest=<id> --apply --confirm-target=<hosts>/<db> > .e2e/requeue.log 2>&1 &`
      then `tail -f .e2e/requeue.log`. It pauses 150s after every batch of
      200 (`--pause-seconds` 120 to 3600, `--batch-size` 1 to 500), and once
      more after the last. Finish more than an hour before the quest's
      `arrival_grace_end_at` (Oct 2026: `2026-11-06T17:00:00.000Z`). A
      re-run after an interruption is safe: it only picks rows with no job.
      The apply exits 1 unless it was ready, ran to the end and
      `after_run_check` is `clean`.
   5. Repeat the dry run. `targets` falling to 0 only proves the services
      saw the rows. Compare `jobs.by_status.completed` and
      `jobs.quarantined_by_code` with step 3: growth in any code other than
      `missing_user_attribution` is purchases lost for the month. Then
      `members_on_board` should rise.

   Refusals and stops, one line each:
   - `quest_not_found`, `quest_not_on_tracked_pending_scoring`,
     `invalid_scoring_window`: the quest is missing or its
     `provisional_scoring` would fail the worker's own config check. Fix
     checklist step 4 first.
   - `quest_scoring_not_live`: the state is `shadow` or `frozen`.
   - `arrival_grace_closing`: less than an hour of arrival grace is left.
   - `no_completed_score_jobs_yet`: the services have not scored a single
     purchase for this quest yet. Finish checklist step 5 and wait for live
     traffic.
   - `quest_quarantines_present`: jobs were quarantined for a quest-wide
     reason (`quest_not_policy_allowlisted`, `invalid_quest_score_window`,
     `quest_not_found`, `score_mode_off`). A bump cannot revive them. Decide
     the recovery first.
   - `gap_scan_not_running`: no 60-second gap-scan tick has run for ten
     minutes (the worker is down or the consumer is off). A scan that is
     busy draining a backlog is fine; `gap_scan_lag_seconds` shows how far
     its checkpoint trails.
   - `gap_scan_failing`: the latest gap-scan tick failed. Read the worker
     logs before bumping anything.
   - `stopped_early: new_quarantines` (apply only): the count of a
     quarantine code other than `missing_user_attribution` grew since the
     run began, whether from this run or from live traffic.
     `quarantines_added_during_run` names the code.
   - `stopped_early: bumped_rows_not_enqueued` (apply only): a bumped batch
     produced no score job after the pause, so the services are not
     admitting the quest. Check the allowlist and the quest's state.
   - `stopped_early: arrival_grace_closing` (apply only): the run reached
     the last hour of grace and stopped.
   - `after_run_check: new_quarantines` or `last_batch_not_enqueued`: the
     same two checks, one pause after the last batch.

   On a machine that has npm and can reach the database (local, staging),
   `npm run requeue:quest-score:dry -- --quest=<id>` and
   `npm run requeue:quest-score -- --quest=<id> --apply --confirm-target=<hosts>/<db>`
   do the same. Never add `--apply` to the `:dry` command: `--dry-run` wins.

7. Verify: jobs completed or ingest path proven, projections >0,
   `GET /point/quest-leaderboard/<quest_id>` rows >0.

## Prize payout on a provisional-score quest

Paying a rank prize (`distributeQuestRank`) checks the frozen board, so it
needs `QUEST_PROVISIONAL_SCORE_MODE=live`, the quest still on the allowlist and
its `provisional_scoring.state` at `frozen` on the day you pay. Keep a quest on
the allowlist until every one of its prizes is paid. Activating a later quest
requires an empty allowlist, so add the unpaid quest back before paying it.
Refusals, all 409 with nothing paid:

- `QUEST_PRIZE_ORDERS_NOT_CONFIRMED`: an order scored for the rank holder is
  not yet approved by the partner. Pay when it is. If the partner rejected it,
  that rank stays unpaid; the board is not re-ranked (founder decision).
- `QUEST_PRIZE_BOARD_NOT_FROZEN`: run the operator `freeze` first.
- `QUEST_PRIZE_BOARD_NOT_AUTHORITATIVE`: scoring is not live or the quest is
  not on the allowlist.
- `QUEST_PRIZE_CHECK_UNAVAILABLE`: the API was started without the check.
  Escalate; do not work around it.

## UTC window (Bangkok, no DST)

| Month                                                 | `window_start_at`          | `window_end_exclusive_at`  | `arrival_grace_end_at`     |
| ----------------------------------------------------- | -------------------------- | -------------------------- | -------------------------- |
| Sep 2026                                              | `2026-08-31T17:00:00.000Z` | `2026-09-30T17:00:00.000Z` | `2026-10-06T17:00:00.000Z` |
| Oct 2026                                              | `2026-09-30T17:00:00.000Z` | `2026-10-31T17:00:00.000Z` | `2026-11-06T17:00:00.000Z` |
| Nov 2026 (quest `5723351f3844748653028b40`)           | `2026-10-31T17:00:00.000Z` | `2026-11-30T17:00:00.000Z` | `2026-12-06T17:00:00.000Z` |
| Dec 2026 (live pin, quest `4c05737f103f4a8eac5a8b02`) | `2026-11-30T17:00:00.000Z` | `2026-12-31T17:00:00.000Z` | `2027-01-06T17:00:00.000Z` |

Legacy preimage is the quest document's own `start_date` / `end_date` as read
from production, not a fixed rule. Sep used +1 minute on start and −1 minute on
end exclusive; Nov 2026 starts exactly on the window start
(`2026-10-31T17:00:00.000Z`) and ends at `2026-11-30T16:59:00.000Z`; Dec 2026
starts at `2026-11-30T17:01:00.000Z` and ends at `2026-12-31T16:59:00.000Z`.
Read the new quest's dates before pinning.

The quest document's own `start_date` / `end_date` may use that inset (Sep
live end is `2026-09-30T16:59:00.000Z`). The **scope constant** uses the
full calendar bounds above. Activation must match the document preimage
exactly — see [current-quest-provisional-score-rollout.md](../../docs/current-quest-provisional-score-rollout.md).

## Related

[task-engine](./task-engine.md), [kill-switches](../delivery/kill-switches.md)
(`QUEST_PROVISIONAL_SCORE_*`).
