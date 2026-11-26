# A predicate a later check repeats is pinned by what it keeps from running

- Lesson: When a later in-code check repeats a query predicate for every row the query returns, no answer can change when the predicate goes. Find what the predicate keeps from running before that check, and record a state in which that work fails or shows. In the quest award path the read's `end_date` keeps an ended quest from reaching `adoptQuestRevision`, which writes a freeze before any window check; an ended quest stored without `config_revision` can never be frozen, so reading it would fail the event.
- Why: On #6901 dropping the read's `end_date` and the in-code window check (M12) changed only step 11's commands and its quest freeze row, because the task-window check at :991 re-checks every task against an anchor the read already used. Step 11b, with such an ended quest, makes the same mutants throw.
- Source: #6901
