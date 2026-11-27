# Fail closed when a gate input command fails or returns empty

- Lesson: Read a gate script's input into a variable first and stop on command failure or an empty answer before filtering, never `cmd 2>/dev/null | grep ... || true`.
- Why: In `merge-run.sh`, piping a suppressed command into `grep ... || true` made a failed input read look like "nothing to stop" and fail open during #7055's merge session.
- Source: #7055 (`notes/lessons-inbox.md`)
