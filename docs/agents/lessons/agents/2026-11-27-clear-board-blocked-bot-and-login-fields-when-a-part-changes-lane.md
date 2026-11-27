# Clear board blocked, bot, and login fields when a Part changes lane

- Lesson: When a migration Part changes lane, clear the board row's `blocked`, `bot`, and `login` fields in the same turn (citing the move) before writing any review or merge brief.
- Why: #7091's merge stopped at step 1 in `bin/row-hold` because a stale `blocked` field kept the prior lane reservation after the Part moved.
- Source: #7091 (`notes/lessons-inbox.md`)
