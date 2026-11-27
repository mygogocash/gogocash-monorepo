# Skip bin/quiet or set QUIET_LOG_DIR to a fresh folder under no-removal orders

- Lesson: Under a no-removal order, do not run `bin/quiet` (or set `QUIET_LOG_DIR` to a new empty folder in your scratchpad) instead of letting it run against the shared cache.
- Why: `bin/quiet` prunes logs older than 3 days from `~/.cache/gogocash-quiet` on every invocation, which violated the no-removal order during #6923, #6890, and #6910.
- Source: #6923, #6890, #6910 (`notes/lessons-inbox.md`, `notes/reviews/6890-4a1d7a8.md`, `notes/reviews/6910-24e5690.md`)
