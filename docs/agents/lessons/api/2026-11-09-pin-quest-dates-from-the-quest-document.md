# Pin monthly quest score dates from the quest document itself

- Lesson: When re-pinning `CURRENT_QUEST_SCORE_SCOPE` and `CURRENT_QUEST_LEGACY_WINDOW_PREIMAGE`, copy the quest document's own `start_date` / `end_date` from production (runbook `knowledge/rewards/quest-month-rollover.md`). Months differ: November has no one-minute start inset; September did. A spec's deliberate "wrong" fixture must not equal the new real value (bump it a minute off if the window start now matches the preimage).
- Why: Reusing another month's inset or inventing dates makes the operator refuse the live quest. A rollback-checksum "wrong" start that equals the real preimage no longer fails, so the drift guard goes green while broken.
- Source: #5904
