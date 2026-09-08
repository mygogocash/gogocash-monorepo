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
2. PR: pin `CURRENT_QUEST_SCORE_SCOPE` to that `quest_id` plus the Bangkok
   calendar month in UTC, and six-day `arrival_grace_end_at`. Update
   `CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE` to the +1 / −1 minute inset. Spec
   `pins the … campaign to the full Bangkok calendar month and six-day grace`
   must move with it.
3. Gate 2 merge, then promote `main` → `preview` → **`production`** (Railway
   tracks `production`).
4. Mongo: `reward_distribution_mode=after_days`, `delay_days=7`, then
   `configure:quest-scoring --apply` live.
5. Railway: `QUEST_PROVISIONAL_SCORE_MODE=live`, consumer on, allowlist =
   prior month + new month.
6. If conversions already landed before the pin: operate backfill and/or
   `updatedAt` bump + gap-scan rewind. Do **not** wait on reconcile
   (pending-only) or recent-only gap-scan — that left Sep at 0.
7. Verify: jobs completed or ingest path proven, projections >0,
   `GET /point/quest-leaderboard/<quest_id>` rows >0.

## UTC window (Bangkok, no DST)

| Month | `window_start_at` | `window_end_exclusive_at` | `arrival_grace_end_at` |
| --- | --- | --- | --- |
| Sep 2026 (live pin) | `2026-08-31T17:00:00.000Z` | `2026-09-30T17:00:00.000Z` | `2026-10-06T17:00:00.000Z` |
| Oct 2026 (after quest exists) | `2026-09-30T17:00:00.000Z` | `2026-10-31T17:00:00.000Z` | `2026-11-06T17:00:00.000Z` |

Legacy preimage is +1 minute on start, −1 minute on end exclusive.

The quest document's own `start_date` / `end_date` may use that inset (Sep
live end is `2026-09-30T16:59:00.000Z`). The **scope constant** uses the
full calendar bounds above. Activation must match the document preimage
exactly — see [current-quest-provisional-score-rollout.md](../../docs/current-quest-provisional-score-rollout.md).

## Related

[task-engine](./task-engine.md), [kill-switches](../delivery/kill-switches.md)
(`QUEST_PROVISIONAL_SCORE_*`).
