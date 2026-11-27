# A recorded gate has to pass the gates before it

- Lesson: Seed a gate so every earlier check accepts the row. A grace fixture whose window end is after the grace never reaches the grace check, and the recording stores the earlier error under the grace step's name.
- Why: Step 22 of the provisional-score recordings set grace to 2026-07-01 and left the window end at 2026-12-01. `assertQuestConfig` threw `invalid_quest_score_window` before the grace comparison, so dropping the grace return still replayed green.
- Source: #6905
